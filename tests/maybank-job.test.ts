import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import {
  prepareMaybankJob,
  submitMaybankJob,
  githubApi,
  networkErrorCode,
  OPEN_DATA_PREFIXES,
  REPO,
  type Api,
} from '../scripts/maybank-job';
import { generateOpenDataBundle } from '../scripts/build-open-data';
import { validateMaybankCandidate } from '../scripts/maybank-diagnostics';
import { digest } from '../scripts/capture-maybank';
import { sourceFor } from '../src/lib/schema';
import type { requestMaybank } from '../scripts/maybank-transport';

const HEAD = 'a'.repeat(40),
  TREE = 'b'.repeat(40),
  COMMIT = 'c'.repeat(40);
const body = readFileSync(new URL('fixtures/maybank.html', import.meta.url));
const fixture = JSON.parse(readFileSync(new URL('fixtures/feed.json', import.meta.url), 'utf8'));
const base = Buffer.from(
  JSON.stringify({
    ...fixture,
    offers: [...fixture.offers, ...validateMaybankCandidate(body, 200, '2026-11-01T00:00:00Z', 1)],
  }),
);
const openDataFixture = (name: string) =>
  readFileSync(new URL(`fixtures/open-data/${name}`, import.meta.url));
const baseFiles: Record<string, Buffer> = {
  'public/data/rates.json': base,
  'public/data/benchmarks/v1/SG/sora.json': openDataFixture('sg-sora.json'),
  'public/data/rates-jp.json': openDataFixture('rates-jp.json'),
  'public/data/analytics/v1/SG/index.json': openDataFixture('sg-analytics.json'),
  'public/data/analytics/v1/JP/index.json': openDataFixture('jp-analytics.json'),
};
function capture(): Awaited<ReturnType<typeof requestMaybank>> {
  const at = new Date().toISOString();
  return {
    body,
    report: {
      url: sourceFor('maybank').url,
      mode: 'default',
      arguments: ['--http1.1'],
      startedAt: at,
      finishedAt: at,
      platform: 'linux',
      architecture: 'x64',
      exitCode: 0,
      timing: {
        time_namelookup: 0.01,
        time_connect: 0.02,
        time_appconnect: 0.03,
        time_starttransfer: 0.04,
        time_total: 0.05,
        size_download: body.length,
        http_code: 200,
        lastMilestone: 'first response byte received',
      },
      bytes: body.length,
      sha256: digest(body),
      outcome: 'validated',
      offers: validateMaybankCandidate(body, 200, at),
      parseError: undefined,
      policy: 'test fixture',
    },
  };
}
function harness() {
  const api = vi.fn<Api>(async (method, path) => {
    if (method === 'GET' && path.startsWith('/pulls?')) return [];
    if (path === '/git/ref/heads/main') return { object: { sha: HEAD } };
    if (method === 'GET' && path.startsWith('/git/commits/')) return { tree: { sha: TREE } };
    if (path.startsWith('/contents/')) {
      const match = /^\/contents\/(.+)\?ref=([a-f0-9]{40})$/.exec(path);
      const content = match && match[2] === HEAD ? baseFiles[match[1]] : undefined;
      if (!content) throw Error('Unexpected contents path');
      return { encoding: 'base64', content: content.toString('base64') };
    }
    if (path === '/git/trees') return { sha: TREE };
    if (path === '/git/commits') return { sha: COMMIT };
    if (path === '/git/refs') return {};
    if (path === '/pulls') return { number: 25 };
    throw Error('Unexpected API call');
  });
  const read = vi.fn(async () => capture());
  return { api, read };
}
it('prepares from immutable main, saves original bytes, and performs no writes in dry run', async () => {
  const { api, read } = harness();
  const result = await prepareMaybankJob(api, read);
  expect(result.kind).toBe('prepared');
  if (result.kind !== 'prepared') throw Error('Expected candidate');
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  expect(api).toHaveBeenCalledWith('GET', `/contents/public/data/rates.json?ref=${HEAD}`);
  const paths = result.files.map((f) => f.path);
  expect(paths.slice(0, 3)).toEqual([
    'public/data/rates.json',
    expect.stringMatching(/^docs\/captures\/maybank\/\d{8}T\d{9}Z\/evidence\.json$/),
    expect.stringMatching(/^docs\/captures\/maybank\/\d{8}T\d{9}Z\/official\.html$/),
  ]);
  expect(result.files[2].content).toBe(body.toString('utf8'));
  expect(JSON.parse(result.files[0].content).sources).toEqual(fixture.sources);
  expect(result.evidence.changes.filter((c) => c.before === null).map((c) => c.after.id)).toEqual([
    'maybank-sora-1m-buc',
    'maybank-sora-3m-buc',
  ]);
  expect(result.evidence.baseCommit).toBe(HEAD);
});
it('regenerates derived open-data exports from the candidate snapshot at the same base commit', async () => {
  const { api, read } = harness();
  const result = await prepareMaybankJob(api, read);
  if (result.kind !== 'prepared') throw Error('Expected candidate');
  for (const path of Object.keys(baseFiles))
    expect(api).toHaveBeenCalledWith('GET', `/contents/${path}?ref=${HEAD}`);
  const derived = result.files.slice(3);
  expect(derived.length).toBeGreaterThan(0);
  expect(derived.every((f) => OPEN_DATA_PREFIXES.some((p) => f.path.startsWith(p)))).toBe(true);
  expect(derived.every((f) => f.mode === '100644' && f.type === 'blob')).toBe(true);
  const expected = generateOpenDataBundle({
    sgFeed: JSON.parse(result.files[0].content),
    sgSora: JSON.parse(baseFiles['public/data/benchmarks/v1/SG/sora.json'].toString('utf8')),
    jpFeed: JSON.parse(baseFiles['public/data/rates-jp.json'].toString('utf8')),
    sgAnalytics: JSON.parse(baseFiles['public/data/analytics/v1/SG/index.json'].toString('utf8')),
    jpAnalytics: JSON.parse(baseFiles['public/data/analytics/v1/JP/index.json'].toString('utf8')),
  });
  expect(
    Object.fromEntries(derived.map((f) => [f.path.slice('public/'.length), f.content])),
  ).toEqual(expected.files);
  const manifest = JSON.parse(
    derived.find((f) => f.path === 'public/data/open/v1/manifest.json')!.content,
  );
  expect(manifest.generatedAt).toBe(JSON.parse(result.files[0].content).generatedAt);
  expect(derived.some((f) => f.path === 'public/llms.txt')).toBe(true);
});
it('fails before contacting Maybank when a base open-data input is invalid', async () => {
  const { api, read } = harness();
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (method, path, data) => {
    if (path.startsWith('/contents/public/data/rates-jp.json'))
      return { encoding: 'none', content: '' };
    return original(method, path, data);
  });
  await expect(prepareMaybankJob(api, read)).rejects.toThrow(
    'Invalid base file: public/data/rates-jp.json',
  );
  expect(read).not.toHaveBeenCalled();
});
it('skips a pending same-repository data PR before contacting Maybank', async () => {
  const { api, read } = harness();
  api.mockResolvedValueOnce([
    { number: 42, head: { ref: 'data/maybank-old', repo: { full_name: REPO } } },
  ]);
  expect(await prepareMaybankJob(api, read)).toEqual({ kind: 'pending', number: 42 });
  expect(read).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(1);
});
it('does not let a similarly named fork PR suppress a fresh capture', async () => {
  const { api, read } = harness();
  api.mockResolvedValueOnce([
    { number: 42, head: { ref: 'data/maybank-old', repo: { full_name: 'someone/ratepro' } } },
  ]);
  expect((await prepareMaybankJob(api, read)).kind).toBe('prepared');
  expect(read).toHaveBeenCalledTimes(1);
});
it('fails without writes when collection fails or main changes during capture', async () => {
  const { api, read } = harness();
  const failed = capture();
  failed.report.exitCode = 28;
  failed.report.outcome = 'failed';
  failed.report.timing = undefined;
  failed.body = undefined;
  read.mockResolvedValueOnce(failed);
  await expect(prepareMaybankJob(api, read)).rejects.toThrow(
    'Maybank capture failed: curl 28, HTTP unknown',
  );
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  read.mockImplementationOnce(async () => {
    api.mockResolvedValueOnce({ object: { sha: COMMIT } });
    return capture();
  });
  await expect(prepareMaybankJob(api, read)).rejects.toThrow('Main changed');
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
});
it('creates only a data branch and draft PR, never updates main or merges', async () => {
  const { api, read } = harness();
  const plan = await prepareMaybankJob(api, read);
  if (plan.kind !== 'prepared') throw Error('Expected candidate');
  const beforeWrites = vi.fn(async () => {});
  expect(await submitMaybankJob(api, plan, beforeWrites)).toMatchObject({
    number: 25,
    commitSha: COMMIT,
  });
  expect(beforeWrites).toHaveBeenCalledTimes(1);
  expect(api.mock.calls.filter(([method]) => method === 'POST').map(([, path]) => path)).toEqual([
    '/git/trees',
    '/git/commits',
    '/git/refs',
    '/pulls',
  ]);
  expect(api).toHaveBeenCalledWith('POST', '/git/refs', {
    ref: `refs/heads/${plan.branch}`,
    sha: COMMIT,
  });
  expect(api).toHaveBeenCalledWith(
    'POST',
    '/pulls',
    expect.objectContaining({ head: plan.branch, base: 'main', draft: true }),
  );
});
it('blocks a stale or changed-base plan before beginning publication', async () => {
  const { api, read } = harness();
  const plan = await prepareMaybankJob(api, read);
  if (plan.kind !== 'prepared') throw Error('Expected candidate');
  const beforeWrites = vi.fn(async () => {});
  api.mockResolvedValueOnce({ object: { sha: COMMIT } });
  await expect(submitMaybankJob(api, plan, beforeWrites)).rejects.toThrow('Main changed');
  plan.observedAt = '2026-01-01T00:00:00Z';
  await expect(submitMaybankJob(api, plan, beforeWrites)).rejects.toThrow('stale');
  expect(beforeWrites).not.toHaveBeenCalled();
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
});
it('does not retry a failed PR creation or attempt other writes afterward', async () => {
  const { api, read } = harness();
  const plan = await prepareMaybankJob(api, read);
  if (plan.kind !== 'prepared') throw Error('Expected candidate');
  const original = api.getMockImplementation()!;
  api.mockImplementation(async (method, path, data) => {
    if (path === '/pulls') throw Error('ambiguous network failure');
    return original(method, path, data);
  });
  await expect(submitMaybankJob(api, plan)).rejects.toThrow('ambiguous');
  expect(api.mock.calls.filter(([, path]) => path === '/pulls')).toHaveLength(1);
});
it('keeps credentials on the fixed API origin, rejects redirects and sanitizes errors', async () => {
  const secret = 'TEST_TOKEN_DO_NOT_LOG';
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('private failure text', { status: 403 }));
  await expect(githubApi(secret, fetcher)('POST', '/git/trees', {})).rejects.toThrow('HTTP 403');
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe(`https://api.github.com/repos/${REPO}/git/trees`);
  expect(init).toMatchObject({ redirect: 'error', headers: { Authorization: `Bearer ${secret}` } });
  await expect(githubApi(secret, fetcher)('GET', '/https://example.com')).rejects.toThrow(
    'Invalid API path',
  );
  await expect(githubApi(undefined, fetcher)('POST', '/pulls', {})).rejects.toThrow('token');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('reports only a sanitized network error code when a GitHub request does not complete', async () => {
  const secret = 'TEST_TOKEN_DO_NOT_LOG';
  const dns = Object.assign(new Error(`getaddrinfo ENOTFOUND api.github.com ${secret}`), {
    code: 'ENOTFOUND',
  });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('fetch failed', { cause: dns }))
    .mockRejectedValueOnce(new TypeError(`fetch failed ${secret}`, { cause: new Error(secret) }))
    .mockRejectedValueOnce(
      Object.assign(new Error(secret), { code: `Bearer ${secret}`, cause: { code: 'x y' } }),
    );
  const api = githubApi(secret, fetcher);
  await expect(api('GET', '/pulls')).rejects.toThrow(
    'GitHub GET request did not complete (ENOTFOUND); no automatic retry',
  );
  await expect(api('GET', '/pulls')).rejects.toThrow('(TypeError)');
  const last = await api('GET', '/pulls').catch((e: Error) => e.message);
  expect(last).toBe('GitHub GET request did not complete (unknown); no automatic retry');
  expect(last).not.toContain(secret);
  expect(networkErrorCode(new DOMException('timed out', 'TimeoutError'))).toBe('TimeoutError');
  expect(networkErrorCode({ code: 'UND_ERR_CONNECT_TIMEOUT' })).toBe('UND_ERR_CONNECT_TIMEOUT');
  const loop: { cause?: unknown } = {};
  loop.cause = loop;
  expect(networkErrorCode(loop)).toBe('unknown');
});

it('journals successful submission and retains ambiguous state to block a blind retry', async () => {
  const { mkdtemp, readFile, readdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runMaybankJob } = await import('../scripts/maybank-job');
  const out = await mkdtemp(join(tmpdir(), 'maybank-job-'));
  vi.stubEnv('GH_TOKEN', 'isolated-test-token');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { api, read } = harness();
    await runMaybankJob(true, { api, capture: read, out });
    await expect(readFile(join(out, 'publishing.json'))).rejects.toThrow();
    const bundles = await readdir(out);
    expect(
      JSON.parse(await readFile(join(out, bundles[0], 'submission.json'), 'utf8')),
    ).toMatchObject({ number: 25 });
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (method, path, data) => {
      if (path === '/pulls') throw Error('Ambiguous publication');
      return original(method, path, data);
    });
    await expect(runMaybankJob(true, { api, capture: read, out })).rejects.toThrow('Ambiguous');
    expect(JSON.parse(await readFile(join(out, 'publishing.json'), 'utf8'))).toMatchObject({
      phase: 'publishing',
      baseSha: HEAD,
    });
    const calls = api.mock.calls.length;
    await expect(runMaybankJob(true, { api, capture: read, out })).rejects.toThrow(
      'active or interrupted',
    );
    expect(api).toHaveBeenCalledTimes(calls);
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    await rm(out, { recursive: true, force: true });
  }
});
it('releases submission state when failure happens before any GitHub write', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runMaybankJob } = await import('../scripts/maybank-job');
  const out = await mkdtemp(join(tmpdir(), 'maybank-job-'));
  vi.stubEnv('GH_TOKEN', 'isolated-test-token');
  try {
    const { api, read } = harness();
    read.mockRejectedValueOnce(Error('Source unavailable'));
    await expect(runMaybankJob(true, { api, capture: read, out })).rejects.toThrow(
      'Source unavailable',
    );
    await expect(readFile(join(out, 'publishing.json'))).rejects.toThrow();
    expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await rm(out, { recursive: true, force: true });
  }
});
it('blocks overlapping invocations before a second capture or API request', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runMaybankJob } = await import('../scripts/maybank-job');
  const out = await mkdtemp(join(tmpdir(), 'maybank-job-'));
  vi.stubEnv('GH_TOKEN', 'isolated-test-token');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { api, read } = harness();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.mockImplementationOnce(async () => {
      entered();
      await wait;
      return [{ number: 42, head: { ref: 'data/maybank-pending', repo: { full_name: REPO } } }];
    });
    const first = runMaybankJob(true, { api, capture: read, out });
    await started;
    await expect(runMaybankJob(true, { api, capture: read, out })).rejects.toThrow(
      'active or interrupted',
    );
    release();
    await first;
    expect(api).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    await expect(readFile(join(out, 'publishing.json'))).rejects.toThrow();
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    await rm(out, { recursive: true, force: true });
  }
});
it('rejects a body that would change bytes when archived as a UTF-8 Git file', async () => {
  const { api, read } = harness();
  const input = capture();
  input.body = Buffer.concat([Buffer.from([255]), body]);
  input.report.sha256 = digest(input.body);
  input.report.bytes = input.body.length;
  read.mockResolvedValueOnce(input);
  await expect(prepareMaybankJob(api, read)).rejects.toThrow('lossless UTF-8');
  expect(api.mock.calls.every(([method]) => method === 'GET')).toBe(true);
});
