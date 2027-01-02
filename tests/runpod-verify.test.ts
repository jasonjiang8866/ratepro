import { createHash } from 'node:crypto';
import { chmod, link, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifyCapture } from '../collectors/sg/runpod/verify';
import { MAX_BYTES } from '../src/lib/data';

const sources = ['sbi', 'maybank', 'dbs-hdb', 'dbs-green'];
const fixture = (name: string) => readFile(new URL('fixtures/' + name, import.meta.url), 'utf8');
const base = await fixture('feed.json');
const html = await Promise.all(sources.map((s) => fixture(s + '.html')));
const start = '2027-01-03T00:00:00Z';
const observedAt = '2027-01-03T00:00:15.200Z';
const end = '2027-01-03T00:00:30.800Z';
const page = (i: number, text = html[i]) => ({
  source: sources[i],
  observedAt,
  documentBase64: Buffer.from(text).toString('base64'),
});
const entries = sources.map((_, i) => page(i));
let dir: string, path: string;
const write = (rows: unknown[]) =>
  writeFile(path, JSON.stringify({ entries: rows }), { mode: 0o600 });
const verify = () => verifyCapture(path, start, end, base);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-03T00:01:00Z'));
  dir = await mkdtemp(join(tmpdir(), 'runpod-verify-'));
  path = join(dir, 'response');
  await write(entries);
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

it('checks all four original HTML documents and projects only counts and local hashes', async () => {
  vi.stubGlobal('fetch', () => {
    throw Error('Unexpected network request');
  });
  try {
    expect(await verify()).toEqual({
      status: 'ready',
      entries: sources.map((source, i) => ({
        source,
        status: 'validated',
        products: [3, 6, 1, 1][i],
        sha256: createHash('sha256').update(html[i]).digest('hex'),
      })),
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('preserves denials and emits no private text or hashes of rejected pages', async () => {
  await write([
    page(0, html[0] + '<p>synthetic@example.invalid</p>'),
    { source: 'maybank', reason: 'http', httpStatus: 403 },
    { source: 'dbs-hdb', reason: 'timeout' },
    page(3, '<p>not a loan table</p>'),
  ]);
  expect(await verify()).toEqual({
    status: 'failed',
    entries: [
      { source: 'sbi', status: 'failed', reason: 'private-or-restricted', detail: 'contact-or-id' },
      { source: 'maybank', status: 'failed', reason: 'http', httpStatus: 403 },
      { source: 'dbs-hdb', status: 'failed', reason: 'timeout' },
      { source: 'dbs-green', status: 'failed', reason: 'evidence-rejected' },
    ],
  });
});

it('reports partial success when the retained group is newer or the page is restricted', async () => {
  const feed = JSON.parse(base);
  feed.offers.find((o: { sourceId: string }) => o.sourceId === 'dbs-hdb').observedAt = observedAt;
  await write([page(0), page(1, html[1] + '<p>Access denied</p>'), page(2), page(3)]);
  expect(await verifyCapture(path, start, end, JSON.stringify(feed))).toMatchObject({
    status: 'partial',
    entries: [
      { products: 3 },
      { reason: 'private-or-restricted' },
      { reason: 'not-current' },
      { products: 1 },
    ],
  });
});

it('rejects malformed, duplicated, oversized, or untrusted response fields', async () => {
  for (const first of [
    page(1),
    { ...page(0), hash: 'invented' },
    { ...page(0), documentBase64: 'Zh==' },
    { ...page(0), documentBase64: '!?!?' },
    page(0, 'a'.repeat(MAX_BYTES + 1)),
    { source: 'sbi', reason: 'http', httpStatus: 200 },
    { source: 'sbi', reason: 'network', httpStatus: 404 },
    { source: 'sbi', reason: 'synthetic@example.invalid' },
    { ...page(0), observedAt: '2027-01-02T23:00:00.000Z' },
    { ...page(0), observedAt: '2027-01-03T00:00:45.000Z' },
  ]) {
    await write([first, ...entries.slice(1)]);
    await expect(verify()).rejects.toThrow();
  }
  await write(entries.slice(0, 3));
  await expect(verify()).rejects.toThrow();
});

it('requires a private, single-link bounded regular file', async () => {
  await chmod(path, 0o644);
  await expect(verify()).rejects.toThrow();
  await chmod(path, 0o600);
  const alias = join(dir, 'alias');
  await symlink(path, alias);
  await expect(verifyCapture(alias, start, end, base)).rejects.toThrow();
  await link(path, join(dir, 'hardlink'));
  await expect(verify()).rejects.toThrow();
  await rm(join(dir, 'hardlink'));
  await truncate(path, 10_670_001);
  await expect(verify()).rejects.toThrow();
});

it('rejects reversed, future, stale or overlong request windows and future feed snapshots', async () => {
  for (const [a, b] of [
    [end, start],
    [start, '2027-01-03T00:01:05Z'],
    ['2027-01-02T23:57:00Z', end],
    ['2027-01-02T23:01:00Z', '2027-01-02T23:01:10Z'],
  ])
    await expect(verifyCapture(path, a, b, base)).rejects.toThrow('Invalid capture window');
  await expect(
    verifyCapture(path, start, end, JSON.stringify({ ...JSON.parse(base), generatedAt: end })),
  ).rejects.toThrow('Invalid capture window');
});

it('reports only fixed SBI rule names, never the rejected values or markup', async () => {
  const cases = [
    [
      html[0] + '<input type="password" value="synthetic-token">',
      'private-or-restricted',
      'private-fields',
    ],
    [html[0] + '<p>synthetic@example.invalid</p>', 'private-or-restricted', 'contact-or-id'],
    ['<p>Verify you are human</p>', 'private-or-restricted', 'restricted-page'],
    ['<link rel="canonical" href="https://example.invalid/private">', 'source-url'],
    ['<p>unrecognized page</p>', 'parse', 'headings'],
    [html[0].replace('Minimum loan amount', 'Missing'), 'parse', 'minimum'],
    [html[0].replace('3M Compounded SORA Package', 'Missing'), 'parse', 'table'],
    [html[0].replace('3M Comp SORA + 0.50%', 'value'), 'parse', 'sora-formula'],
    [html[0].replace('Minimum SGD', 'Missing'), 'parse', 'fixed-minimum'],
    [html[0].replaceAll('2.25% Fixed', 'Missing'), 'parse', 'fixed-rate'],
  ];
  for (const [body, reason, detail] of cases) {
    await write([page(0, body)]);
    expect(await verifyCapture(path, start, end, base, { target: 'sbi' })).toEqual({
      status: 'failed',
      entries: [{ source: 'sbi', status: 'failed', reason, ...(detail ? { detail } : {}) }],
    });
  }
  await write([{ source: 'sbi', reason: 'http', httpStatus: 403 }]);
  expect(await verifyCapture(path, start, end, base, { target: 'sbi' })).toEqual({
    status: 'failed',
    entries: [{ source: 'sbi', status: 'failed', reason: 'http', httpStatus: 403 }],
  });
});

it('rejects extra or substituted pages and ignores any unsolicited diagnostic field', async () => {
  for (const rows of [entries, [page(1)], [{ ...page(0), detail: 'synthetic' }]]) {
    await write(rows);
    await expect(verifyCapture(path, start, end, base, { target: 'sbi' })).rejects.toThrow();
  }
  await write([page(0)]);
  expect(await verifyCapture(path, start, end, base, { target: 'sbi' })).toMatchObject({
    status: 'ready',
    entries: [{ source: 'sbi', products: 3 }],
  });
});
