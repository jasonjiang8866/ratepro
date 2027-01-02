import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { sourceFor } from '../src/lib/schema';
import { MAX_BYTES } from '../src/lib/data';
import { MAYBANK_ACCEPT_LANGUAGE } from '../scripts/maybank-transport';

const workerPath = '../collectors/sg/runpod/worker.mjs';
const { createWorker }: { createWorker: (digest: string, fetcher: typeof fetch) => Server } =
  await import(workerPath);
const token = 'a1'.repeat(32);
const digest = createHash('sha256').update(token).digest('hex');
const capture = { method: 'POST', headers: { authorization: 'Bearer ' + token } };
const ids = ['sbi', 'maybank', 'dbs-hdb', 'dbs-green'] as const;
const urls = ids.map((id) => sourceFor(id).url);

function response(url: string, body: BodyInit, status = 200, extra = {}) {
  const res = new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...extra },
  });
  return Object.defineProperty(res, 'url', { value: url });
}

async function serve(fetcher: typeof fetch, run: (base: string) => Promise<void>) {
  const server = createWorker(digest, fetcher).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Loopback unavailable');
    await run('http://127.0.0.1:' + address.port);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

describe('isolated RunPod CPU worker', () => {
  it('requires a configured digest and a single empty authenticated POST', async () => {
    let requests = 0;
    const upstream = async () => {
      requests++;
      throw Error('Unreachable');
    };
    for (const invalid of ['', 'not hex', 'a'.repeat(63)]) {
      expect(() => createWorker(invalid, upstream)).toThrow('Invalid grant configuration');
    }
    await serve(upstream, async (base) => {
      const ready = await fetch(base + '/health');
      expect(ready.headers.get('cache-control')).toEqual('no-store');
      expect(await ready.json()).toEqual({ ready: true });
      for (const bad of [
        { method: 'POST' },
        { method: 'GET', headers: capture.headers },
        { method: 'POST', headers: { authorization: 'Bearer ' + '00'.repeat(32) } },
        { ...capture, body: 'not an input channel' },
      ]) {
        const denied = await fetch(base + '/capture', bad);
        expect(denied.status).toBe(404);
        expect(await denied.json()).toEqual({});
      }
      expect((await fetch(base + '/capture?url=other', capture)).status).toBe(404);
      expect(requests).toBe(0);
    });
  });

  it('reads each pinned page exactly once, including overlapping and replayed requests', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const payload = Buffer.from('<html>synthetic ✓</html>');
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const first = new Promise<void>((resolve) => (started = resolve));
    await serve(
      async (url, init) => {
        calls.push([String(url), init]);
        started();
        await blocked;
        return response(String(url), payload);
      },
      async (base) => {
        const get = () => fetch(base + '/capture', capture);
        const pending = get();
        await first;
        try {
          expect((await get()).status).toEqual(404);
        } finally {
          release();
        }
        const result = await pending;
        expect(result.status).toBe(200);
        expect(result.headers.get('cache-control')).toBe('no-store');
        expect(await result.json()).toEqual({
          entries: ids.map((source) => ({
            source,
            observedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
            documentBase64: payload.toString('base64'),
          })),
        });
        expect((await get()).status).toBe(404);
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
      },
    );
  });

  it('redacts unsuccessful responses and network exceptions without retrying any of them', async () => {
    let attempts = 0;
    await serve(
      async (input) => {
        attempts++;
        const url = String(input);
        if (url === urls[0]) return response(url, 'sensitive sample', 403);
        if (url === urls[1]) throw new DOMException('sensitive sample', 'TimeoutError');
        if (url === urls[2]) throw new Error('sensitive sample');
        return response(url, 'sensitive sample', 200, { 'content-type': 'application/json' });
      },
      async (base) => {
        const result = await fetch(base + '/capture', capture);
        expect(await result.json()).toEqual({
          entries: [
            { source: 'sbi', reason: 'http', httpStatus: 403 },
            { source: 'maybank', reason: 'timeout' },
            { source: 'dbs-hdb', reason: 'network' },
            { source: 'dbs-green', reason: 'response' },
          ],
        });
        expect((await fetch(base + '/capture', capture)).status).toBe(404);
        expect(attempts).toBe(4);
      },
    );
  });

  it('rejects oversized declared and streamed HTML, URL changes and empty bodies', async () => {
    await serve(
      async (input) => {
        const url = String(input);
        if (url === urls[0])
          return response(url, 'short', 200, { 'content-length': MAX_BYTES + 1 });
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
      },
      async (base) => {
        const result = await fetch(base + '/capture', capture);
        expect(await result.json()).toEqual({
          entries: ids.map((source) => ({ source, reason: 'response' })),
        });
      },
    );
  });
});
