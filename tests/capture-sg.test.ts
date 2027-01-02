import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseSbi } from '../src/lib/parsers';
import { nodePage } from '../scripts/collect';
import { sourceFor } from '../src/lib/schema';
import { captureSg } from '../scripts/capture-sg';
import { sha256 } from '../scripts/cpf-browser';
import { stageReview } from '../scripts/review-file';

const fixture = (name: string) => readFile(new URL('fixtures/' + name, import.meta.url), 'utf8');
const base = await fixture('feed.json');
const pages = { sbi: await fixture('sbi.html'), maybank: await fixture('maybank.html') };
const commit = 'a'.repeat(40);
const api = 'https://api.github.com/repos/jasonjiang8866/ratepro';
const at = '2027-01-01T16:01:00.000Z';
const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });
type Options = {
  head?: string;
  base?: string;
  sbi?: () => Response;
  maybank?: () => Response;
};
function mocked(options: Options = {}) {
  let first = true;
  return vi.fn<typeof fetch>(async (url) => {
    if (url === api + '/git/ref/heads/main') {
      const sha = first ? commit : (options.head ?? commit);
      first = false;
      return Response.json({ object: { sha } });
    }
    if (url === api + '/contents/public/data/rates.json?ref=' + commit)
      return Response.json({
        encoding: 'base64',
        content: Buffer.from(options.base ?? base).toString('base64'),
      });
    for (const source of ['sbi', 'maybank'] as const)
      if (url === sourceFor(source).url) return options[source]?.() ?? html(pages[source]);
    throw Error('Unknown URL');
  });
}

let repo: string;
let dir: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at));
  repo = await mkdtemp(join(tmpdir(), 'ratepro-daily-'));
  dir = join(repo, 'review-output', 'sg-2027-01-02');
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(repo, { recursive: true, force: true });
});

it('pins the remote snapshot, prepares private review packages and never writes a feed', async () => {
  await mkdir(join(repo, 'public/data'), { recursive: true });
  const local = join(repo, 'public/data/rates.json');
  await writeFile(local, 'untouched');
  const request = mocked();
  const receipt = await captureSg(repo, request);
  expect(receipt).toMatchObject({
    day: 'sg-2027-01-02',
    status: 'ready',
    baseCommit: commit,
    baseSha256: sha256(base),
    entries: [
      { source: 'sbi', products: 3, status: 'pending-review', observedAt: at },
      { source: 'maybank', products: 6, status: 'pending-review', observedAt: at },
    ],
  });
  expect(JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'))).toEqual(receipt);
  expect((await stat(dir)).mode & 0o077).toBe(0);
  expect(await readFile(local, 'utf8')).toBe('untouched');
  expect(request).toHaveBeenCalledTimes(5);
  for (const [url, init] of request.mock.calls) {
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
    expect(init?.method ?? 'GET').toBe('GET');
    const headers = new Headers(init?.headers);
    expect([...headers.keys()]).toEqual(
      url === sourceFor('maybank').url ? ['accept-language'] : [],
    );
    if (url === sourceFor('maybank').url)
      expect(headers.get('accept-language')).toBe('en-SG,en;q=0.9');
  }
  for (const source of ['sbi', 'maybank'] as const) {
    const path = join(dir, source);
    const document = await readFile(join(path, 'official.html'));
    expect(document.toString()).toBe(pages[source]);
    expect((await stat(join(path, 'official.html'))).mode & 0o077).toBe(0);
    const candidateText = await readFile(join(path, 'candidate.json'), 'utf8');
    const approvedSha256 = sha256(candidateText);
    expect(receipt.entries).toContainEqual(
      expect.objectContaining({
        source,
        documentSha256: sha256(document),
        candidateSha256: approvedSha256,
      }),
    );
    const report = await readFile(join(path, 'review.md'), 'utf8');
    expect(report).toContain(approvedSha256);
    expect(report).toContain('Before:');
    expect(report).toContain('After:');
    const review = { document, candidateText, approvedSha256, base, reviewer: 'fixture', now: at };
    expect((await stageReview(review)).feed.sources).toEqual(JSON.parse(base).sources);
    await expect(stageReview({ ...review, base: base + '\n' })).rejects.toThrow(
      'Base snapshot changed',
    );
  }
});

it.each(['maybank', 'sbi'] as const)(
  'retains the other source when %s times out',
  async (source) => {
    const network = mocked({
      [source]: () => {
        throw new DOMException('synthetic', 'TimeoutError');
      },
    });
    const result = await captureSg(repo, network);
    expect(result.status).toBe('partial');
    expect(result.entries).toContainEqual(
      expect.objectContaining({ source, status: 'failed', reason: 'timeout' }),
    );
    expect(network).toHaveBeenCalledTimes(5);
    expect(await readdir(dir)).toEqual(
      [source === 'maybank' ? 'sbi' : 'maybank', 'run.json'].sort(),
    );
  },
);

it('stores no denied or private body and emits no error excerpts', async () => {
  const result = await captureSg(
    repo,
    mocked({
      maybank: () => html(pages.maybank + '<p>synthetic@example.invalid</p>'),
      sbi: () => new Response('secret', { status: 403 }),
    }),
  );
  expect(result).toMatchObject({
    status: 'failed',
    entries: [{ reason: 'http', httpStatus: 403 }, { reason: 'private-or-restricted' }],
  });
  expect(await readdir(dir)).toEqual(['run.json']);
  expect(await readFile(join(dir, 'run.json'), 'utf8')).not.toMatch(
    /secret|synthetic|example.invalid/,
  );
});

it('distinguishes conflicting page metadata from a missing rate table without leaking either', async () => {
  const result = await captureSg(
    repo,
    mocked({
      sbi: () => html('<link rel="canonical" href="https://example.invalid/secret">' + pages.sbi),
      maybank: () => html('<p>synthetic unexpected markup</p>'),
    }),
  );
  expect(result.entries).toMatchObject([{ reason: 'source-url' }, { reason: 'parse' }]);
  expect(await readdir(dir)).toEqual(['run.json']);
  expect(await readFile(join(dir, 'run.json'), 'utf8')).not.toMatch(
    /secret|synthetic|example.invalid/,
  );
});

it.each(['not-current', 'product-group'])(
  'distinguishes %s on matching bank markup',
  async (reason) => {
    const offers = parseSbi(nodePage(pages.sbi), at, 'collector');
    if (reason === 'product-group') offers.pop();
    const previous = JSON.stringify({ version: 1, generatedAt: at, sources: [], offers });
    const result = await captureSg(repo, mocked({ base: previous }));
    expect(result.entries[0]).toMatchObject({ source: 'sbi', status: 'failed', reason });
    expect(await readdir(dir)).toEqual(['maybank', 'run.json']);
  },
);

it('withholds the captures when main moves', async () => {
  const result = await captureSg(repo, mocked({ head: 'b'.repeat(40) }));
  expect(result.status).toBe('base-changed');
  expect(await readdir(dir)).toEqual(['run.json']);
});

it('excludes concurrent and repeated attempts, even if a run ended before its receipt', async () => {
  const network = mocked();
  const results = await Promise.all([captureSg(repo, network), captureSg(repo, network)]);
  expect(results.map((r) => r.status).sort()).toEqual(['already-attempted', 'ready']);
  expect((await captureSg(repo, network)).status).toBe('already-attempted');
  expect(network).toHaveBeenCalledTimes(5);
  vi.setSystemTime(new Date('2027-01-02T16:00:00Z'));
  const invalid = mocked({ base: 'invalid' });
  await expect(captureSg(repo, invalid)).rejects.toThrow();
  expect(invalid).toHaveBeenCalledTimes(2);
  expect((await captureSg(repo, network)).status).toBe('already-attempted');
  expect(network).toHaveBeenCalledTimes(5);
  expect(await readdir(join(repo, 'review-output', 'sg-2027-01-03'))).toEqual([]);
});

it('refuses a symlinked root before any network request', async () => {
  await symlink(repo, join(repo, 'review-output'), 'dir');
  const network = mocked();
  await expect(captureSg(repo, network)).rejects.toThrow('Invalid review root');
  expect(network).not.toHaveBeenCalled();
});
