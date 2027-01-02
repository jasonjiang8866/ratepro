import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keygen, openReview } from '../collectors/sg/runpod/review';
import { verifyCapture } from '../collectors/sg/runpod/verify';
import { sha256 } from '../scripts/cpf-browser';
import { prepareReview, stageReview } from '../scripts/review-file';
import { rejectionDiagnostic } from '../scripts/review-rejection';

const fixture = (name: string) => readFile(new URL('fixtures/' + name, import.meta.url), 'utf8');
const html = await fixture('maybank.html');
const document = Buffer.from(html);
const original = await fixture('feed.json');
const start = '2027-01-03T00:00:00Z';
const observedAt = '2027-01-03T00:00:15.200Z';
const end = '2027-01-03T00:00:30.800Z';
const now = '2027-01-03T00:01:00.000Z';
const context = { run: '12345', revision: 'a'.repeat(40) };
const old = await prepareReview({
  source: 'maybank',
  format: 'html',
  document,
  base: original,
  observedAt: '2027-01-01T01:00:00Z',
  now,
});
const attemptedAt = '2027-01-02T23:00:00Z';
const failed = {
  sourceId: 'maybank',
  status: 'error',
  attempts: 2,
  failureKind: 'timeout',
  message: 'synthetic',
  attemptedAt,
  successAt: old.observedAt,
};
const feed = JSON.parse(original);
const base = JSON.stringify({
  ...feed,
  generatedAt: attemptedAt,
  sources: [...feed.sources, failed],
  offers: [...feed.offers, ...old.offers],
});
const entry = { source: 'maybank', observedAt, documentBase64: document.toString('base64') };
let dir: string, input: string, sealed: string;
const write = (entries: unknown[]) =>
  writeFile(input, JSON.stringify({ entries }), { mode: 0o600 });
const verify = (recipient: string) =>
  verifyCapture(input, start, end, base, { target: 'maybank', recipient, ...context });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  dir = await mkdtemp(join(tmpdir(), 'maybank-sealed-'));
  input = join(dir, 'input');
  sealed = join(dir, 'maybank.rp1');
  await write([entry]);
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

it('hands off six offers for offline human review without publishing or marking the failed primary healthy', async () => {
  const { keyFile, review_public_key } = await keygen(dir);
  const result = await verify(review_public_key);
  const bytes = await readFile(sealed);
  expect(result).toEqual({
    status: 'ready',
    entries: [{ source: 'maybank', status: 'validated', products: 6, sha256: sha256(document) }],
    review: {
      status: 'pending-review',
      ...context,
      observedAt,
      baseSha256: sha256(base),
      sha256: sha256(bytes),
    },
  });
  expect(bytes.includes(Buffer.from('maybank'))).toBe(false);
  expect(bytes.includes(document)).toBe(false);
  expect(await readdir(dir)).toEqual(['input', 'maybank.rp1', 'review-output']);
  for (const path of [keyFile, sealed]) expect((await stat(path)).mode & 0o777).toBe(0o600);
  await expect(verify(review_public_key)).rejects.toThrow();
  const { out, status } = await openReview(
    dir,
    keyFile,
    sealed,
    result.review!.sha256,
    context,
    base,
  );
  expect(status).toBe('pending-review');
  expect((await stat(out)).mode & 0o777).toBe(0o700);
  expect(await readdir(out)).toEqual(['candidate.json', 'official.html', 'review.md']);
  for (const name of await readdir(out))
    expect((await stat(join(out, name))).mode & 0o777).toBe(0o600);
  expect(await readFile(join(out, 'official.html'))).toEqual(document);
  const candidateText = await readFile(join(out, 'candidate.json'), 'utf8');
  expect(await readFile(join(out, 'review.md'), 'utf8')).toContain(sha256(candidateText));
  const candidate = JSON.parse(candidateText);
  expect(candidate.observedAt).toEqual(observedAt);
  expect(candidate.offers).toHaveLength(6);
  // Simulated explicit approval happens separately from opening the bundle.
  const approve = {
    document,
    base,
    now,
    candidateText,
    reviewer: 'offline-fixture',
    approvedSha256: sha256(candidateText),
  };
  await expect(stageReview({ ...approve, approvedSha256: result.review!.sha256 })).rejects.toThrow(
    'approval hash',
  );
  const staged = await stageReview(approve);
  expect(staged.feed.sources).toEqual([...feed.sources, failed]);
  expect(staged.feed.offers).toEqual([...feed.offers, ...candidate.offers]);
});

it('binds the trusted digest, run, checkout, reviewer key, snapshot, freshness and GCM tag before writing anything', async () => {
  const { keyFile, review_public_key } = await keygen(dir);
  const other = await keygen(dir);
  const hash = (await verify(review_public_key)).review!.sha256;
  const reject = (key = keyFile, digest = hash, run = context, snapshot = base) =>
    expect(openReview(dir, key, sealed, digest, run, snapshot)).rejects.toThrow();
  await reject(other.keyFile);
  await reject(keyFile, 'b'.repeat(64));
  await reject(keyFile, hash, { ...context, run: '12346' });
  await reject(keyFile, hash, { ...context, revision: 'b'.repeat(40) });
  await reject(keyFile, hash, context, base + ' ');
  await chmod(keyFile, 0o644);
  await reject();
  await chmod(keyFile, 0o600);
  await symlink(keyFile, join(dir, 'key-alias'));
  await reject(join(dir, 'key-alias'));
  vi.setSystemTime(new Date('2027-01-11T00:00:00Z'));
  await reject();
  vi.setSystemTime(new Date(now));
  const altered = await readFile(sealed);
  altered[altered.length - 1] ^= 1;
  await writeFile(sealed, altered);
  await reject();
  await reject(keyFile, sha256(altered));
  expect(
    (await readdir(join(dir, 'review-output'))).every((name) => name.startsWith('maybank-key-')),
  ).toBe(true);
});

it('never packages a denied, private, partial, wrong-source or unsealable capture', async () => {
  const { review_public_key: key } = await keygen(dir);
  for (const row of [
    { source: 'maybank', reason: 'http', httpStatus: 429 },
    {
      ...entry,
      documentBase64: Buffer.from(html + '<p>synthetic@example.invalid</p>').toString('base64'),
    },
    { ...entry, documentBase64: Buffer.from('<p>partial</p>').toString('base64') },
  ]) {
    await write([row]);
    const report = await verify(key);
    expect(report.status).toBe('failed');
    expect(report.review).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain('synthetic');
  }
  for (const rows of [[entry, entry], [{ ...entry, source: 'sbi' }]]) {
    await write(rows);
    await expect(verify(key)).rejects.toThrow('Unexpected source');
  }
  // The transport permits a small clock skew, but fallback evidence must
  // postdate the failed primary even within that tolerance.
  await write([{ ...entry, observedAt: '2027-01-02T23:59:59.000Z' }]);
  await expect(
    verifyCapture(input, start, end, JSON.stringify({ ...JSON.parse(base), generatedAt: start }), {
      target: 'maybank',
      recipient: key,
      ...context,
    }),
  ).rejects.toThrow('Invalid observation time');
  await write([entry]);
  await expect(verify('invalid')).rejects.toThrow();
  expect(await readdir(dir)).not.toContain('maybank.rp1');
});

it('rejects a symlinked staging root and never forwards unexpected parser error text', async () => {
  await symlink(dir, join(dir, 'review-output'));
  await expect(keygen(dir)).rejects.toThrow('Invalid review directory');
  expect(rejectionDiagnostic('sbi', new Error('synthetic marker'))).toEqual({
    reason: 'evidence-rejected',
  });
});
