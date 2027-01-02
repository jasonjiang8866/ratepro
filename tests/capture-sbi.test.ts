import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureSbi } from '../scripts/capture-sbi';
import { stageReview } from '../scripts/review-file';
import { sha256 } from '../scripts/cpf-browser';
import { MAX_BYTES } from '../src/lib/data';

const html = await readFile(new URL('fixtures/sbi.html', import.meta.url), 'utf8');
const base = await readFile(new URL('fixtures/feed.json', import.meta.url), 'utf8');
const reply = (body = html, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=UTF-8' } });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ratepro-sbi-'));
  await mkdir(join(dir, 'public/data'), { recursive: true });
  await writeFile(join(dir, 'public/data/rates.json'), base);
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});
it('captures exactly one anonymous read at completion and stages only after review', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
  const observedAt = '2027-01-02T00:00:04.000Z';
  const fetcher = vi.fn(async () => {
    vi.setSystemTime(new Date(observedAt));
    return reply();
  });
  const out = await captureSbi(dir, fetcher);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith('https://sg.statebank/en/home-loans', {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-cache',
    signal: expect.any(AbortSignal),
  });
  expect(await readdir(out)).toEqual(['candidate.json', 'official.html', 'review.md']);
  expect((await stat(out)).mode & 0o077).toBe(0);
  const document = await readFile(join(out, 'official.html'));
  expect(document.toString()).toBe(html);
  const candidateText = await readFile(join(out, 'candidate.json'), 'utf8');
  const approvedSha256 = sha256(candidateText);
  expect(await readFile(join(out, 'review.md'), 'utf8')).toContain(approvedSha256);
  const staged = await stageReview({
    base,
    document,
    candidateText,
    approvedSha256,
    now: observedAt,
    reviewer: 'synthetic',
  });
  const offers = staged.feed.offers.filter((o) => o.sourceId === 'sbi');
  expect(offers).toHaveLength(3);
  expect(offers.every((o) => o.observedAt === observedAt && o.method === 'reviewed')).toBe(true);
  expect(await readFile(join(dir, 'public/data/rates.json'), 'utf8')).toBe(base);
  expect(await captureSbi(dir, async () => reply())).not.toBe(out);
});
it('never retries or saves denied, redirected, partial, oversized or private replies', async () => {
  for (const response of [
    reply('denied', 403),
    reply('busy', 503),
    reply('', 302),
    Object.defineProperty(reply(), 'redirected', { value: true }),
    Object.defineProperty(reply(), 'url', { value: 'https://example.invalid/' }),
    reply(html, 206),
    new Response(html),
    reply('x'.repeat(MAX_BYTES + 1)),
    reply('challenge'),
    reply(html + '<p>test@example.invalid</p>'),
  ]) {
    const fetcher = vi.fn(async () => response);
    await expect(captureSbi(dir, fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  const timeout = vi.fn(async () => {
    throw new DOMException('timeout', 'TimeoutError');
  });
  await expect(captureSbi(dir, timeout)).rejects.toThrow('timed out');
  expect(timeout).toHaveBeenCalledTimes(1);
  expect(await readdir(join(dir, 'review-output'))).toEqual([]);
});
it('rejects changed bases and refuses a symlinked review root', async () => {
  await expect(
    captureSbi(dir, async () => {
      await writeFile(join(dir, 'public/data/rates.json'), base + '\n');
      return reply();
    }),
  ).rejects.toThrow('Base changed');
  const root = join(dir, 'review-output');
  await rm(root, { recursive: true });
  await symlink(join(dir, 'public'), root, 'dir');
  const fetcher = vi.fn(async () => reply());
  await expect(captureSbi(dir, fetcher)).rejects.toThrow('symlink');
  expect(fetcher).not.toHaveBeenCalled();
});
