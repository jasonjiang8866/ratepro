import { spawnSync } from 'node:child_process';
import { createDecipheriv, generateKeyPairSync, privateDecrypt, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { sourceFor } from '../src/lib/schema';
import { MAX_BYTES } from '../src/lib/data';
import { MAYBANK_ACCEPT_LANGUAGE } from '../scripts/maybank-transport';

const workerPath = '../collectors/sg/runpod/worker.mjs';
const {
  capture,
  frames,
}: {
  capture: (fetcher: typeof fetch, target?: string) => Promise<{ entries: unknown[] }>;
  frames: (envelope: unknown, env: NodeJS.ProcessEnv) => string[];
} = await import(workerPath);
const ids = ['sbi', 'maybank', 'dbs-hdb', 'dbs-green'] as const;
const urls = ids.map((id) => sourceFor(id).url);
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  RATEPRO_RECIPIENT: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  RATEPRO_RUN: 'ratepro-sg-cpu-12345',
  RATEPRO_TARGET: 'all',
  RATEPRO_SHA: 'a'.repeat(40),
  RATEPRO_WORKER: 'b'.repeat(64),
};

function unpack(lines: string[], config = env) {
  const body = lines.map((line, index) => {
    const prefix = ['RP1', index, lines.length, ''].join(':');
    expect(line.startsWith(prefix)).toBe(true);
    const chunk = line.slice(prefix.length);
    expect(chunk).toMatch(/^[A-Za-z0-9+/]{1,3000}={0,2}$/);
    if (index + 1 < lines.length) expect(chunk.length).toBe(3000);
    return chunk;
  });
  const data = Buffer.from(body.join(''), 'base64');
  const key = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, data.subarray(0, 256));
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(256, 268));
  decipher.setAAD(
    Buffer.from(
      ['ratepro-v1', config.RATEPRO_RUN, config.RATEPRO_SHA, config.RATEPRO_WORKER].join('|'),
    ),
  );
  decipher.setAuthTag(data.subarray(268, 284));
  const compressed = Buffer.concat([decipher.update(data.subarray(284)), decipher.final()]);
  return JSON.parse(gunzipSync(compressed).toString('utf8'));
}

function response(url: string, body: BodyInit, status = 200, extra = {}) {
  const res = new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...extra },
  });
  return Object.defineProperty(res, 'url', { value: url });
}

describe('isolated RunPod CPU worker', () => {
  it('reads each pinned page exactly once with no inbound requests', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const payload = Buffer.from('<html>synthetic ✓</html>');
    const envelope = await capture(async (url, init) => {
      calls.push([String(url), init]);
      return response(String(url), payload);
    });
    expect(envelope).toEqual({
      entries: ids.map((source) => ({
        source,
        observedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
        documentBase64: payload.toString('base64'),
      })),
    });
    expect(calls.map(([url]) => url)).toEqual(urls);
    for (const [url, init] of calls) {
      expect(init).toEqual({
        method: 'GET',
        credentials: 'omit',
        cache: 'no-cache',
        redirect: 'error',
        signal: expect.any(AbortSignal),
        headers: {
          accept: 'text/html',
          ...(url === urls[1] ? { 'accept-language': MAYBANK_ACCEPT_LANGUAGE } : {}),
        },
      });
    }
  });

  it('limits a single-source request to one fixed URL and rejects unknown scopes before fetch', async () => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      calls.push(String(url));
      return response(String(url), 'denied', 403);
    };
    for (const source of ['maybank', 'sbi'] as const)
      expect(await capture(fetcher, source)).toEqual({
        entries: [{ source, reason: 'http', httpStatus: 403 }],
      });
    await expect(capture(fetcher, 'dbs-green')).rejects.toThrow('Invalid target');
    await expect(capture(fetcher, 'https://example.invalid')).rejects.toThrow('Invalid target');
    expect(calls).toEqual([urls[1], urls[0]]);
  });

  it('redacts unsuccessful responses and network exceptions without retrying any of them', async () => {
    let attempts = 0;
    const result = await capture(async (input) => {
      attempts++;
      const url = String(input);
      if (url === urls[0]) return response(url, 'sensitive sample', 403);
      if (url === urls[1]) throw new DOMException('sensitive sample', 'TimeoutError');
      if (url === urls[2]) throw new Error('sensitive sample');
      return response(url, 'sensitive sample', 200, { 'content-type': 'application/json' });
    });
    expect(result).toEqual({
      entries: [
        { source: 'sbi', reason: 'http', httpStatus: 403 },
        { source: 'maybank', reason: 'timeout' },
        { source: 'dbs-hdb', reason: 'network' },
        { source: 'dbs-green', reason: 'response' },
      ],
    });
    expect(attempts).toBe(4);
  });

  it('rejects oversized declared and streamed HTML, URL changes and empty bodies', async () => {
    const result = await capture(async (input) => {
      const url = String(input);
      if (url === urls[0]) return response(url, 'short', 200, { 'content-length': MAX_BYTES + 1 });
      if (url === urls[1]) {
        return response(
          url,
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(MAX_BYTES));
              controller.enqueue(new Uint8Array(1));
              controller.close();
            },
          }),
        );
      }
      if (url === urls[2]) return response(url + '/unexpected', 'redirected');
      return response(url, '');
    });
    expect(result).toEqual({
      entries: ids.map((source) => ({ source, reason: 'response' })),
    });
  });

  it('encrypts a multi-line result and binds it to one run, revision and worker', () => {
    const envelope = { entries: [{ documentBase64: randomBytes(8000).toString('base64') }] };
    const lines = frames(envelope, env);
    expect(lines.length).toBeGreaterThan(1);
    expect(unpack(lines)).toEqual(envelope);
    expect(lines).not.toEqual(frames(envelope, env));
    for (const change of [
      { RATEPRO_RUN: env.RATEPRO_RUN + '1' },
      { RATEPRO_SHA: 'c'.repeat(40) },
      { RATEPRO_WORKER: 'c'.repeat(64) },
    ]) {
      expect(() => unpack(lines, { ...env, ...change })).toThrow();
    }
    const damaged = [...lines];
    damaged[1] = damaged[1].replace(
      /(:\d+:\d+:)(.)/,
      (_, prefix, c) => prefix + (c === 'A' ? 'B' : 'A'),
    );
    expect(() => unpack(damaged)).toThrow();
  });

  it('rejects invalid settings and oversized inputs before sealing', () => {
    for (const change of [
      { RATEPRO_RECIPIENT: '' },
      { RATEPRO_RECIPIENT: env.RATEPRO_RECIPIENT + 'ignored' },
      { RATEPRO_RUN: 'foreign-project' },
      { RATEPRO_SHA: 'not a revision' },
      { RATEPRO_WORKER: 'a'.repeat(63) },
    ]) {
      expect(() => frames({ entries: [] }, { ...env, ...change })).toThrow();
    }
    expect(() => frames({ entries: ['x'.repeat(10_670_000)] }, env)).toThrow('Oversized');
  });

  it('runs once on startup and emits only ciphertext or fixed status codes', () => {
    const path = fileURLToPath(new URL('../collectors/sg/runpod/worker.mjs', import.meta.url));
    const script = `
      import { pathToFileURL } from 'node:url';
      let requests = 0;
      globalThis.fetch = async () => { requests++; throw Error('private synthetic marker'); };
      await import(pathToFileURL(process.argv[1]).href);
      if (requests !== Number(process.env.EXPECTED)) process.exitCode = 1;
    `;
    for (const valid of [false, true]) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], {
        env: {
          ...env,
          RATEPRO_RECIPIENT: valid ? env.RATEPRO_RECIPIENT : 'wrong',
          EXPECTED: valid ? '4' : '0',
        },
        timeout: 3000,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      const lines = result.stdout.trim().split('\n');
      if (!valid) {
        expect(lines).toEqual(['RP1-ERROR']);
        continue;
      }
      expect(lines.shift()).toBe('RP1-START');
      expect(lines.pop()).toBe('RP1-DONE');
      expect(unpack(lines)).toEqual({
        entries: ids.map((source) => ({ source, reason: 'network' })),
      });
    }
  });
});
