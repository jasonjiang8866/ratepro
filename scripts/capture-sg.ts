import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { FeedSchema, singaporeDay } from '../src/lib/schema';
import { fetchBytes, RetrievalError } from '../src/lib/sync';
import { sha256 } from './cpf-browser';
import { REPO } from './maybank-job';
import { readCandidate, writeCandidate } from './capture-candidate';

const sources = ['sbi', 'maybank'] as const;
const head = z.object({ object: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }) });
const snapshot = z.object({
  encoding: z.literal('base64'),
  content: z
    .string()
    .transform((text) => text.replace(/\r?\n/g, ''))
    .pipe(z.base64()),
});

// Only exact, known validation errors receive a more specific public code.
// Never forward thrown text, rejected fields, URL values or an HTML excerpt.
function rejectionCode(error: unknown) {
  if (error instanceof z.ZodError) return 'parse';
  if (!(error instanceof Error)) return 'evidence-rejected';
  switch (error.message) {
    case 'Invalid URL':
    case 'Official page URL does not match the selected source':
      return 'source-url';
    case 'Possible private or restricted content; obtain a clean public source':
      return 'private-or-restricted';
    case 'Observation cannot be in the future':
    case 'Evidence is older than seven days; obtain a new observation':
    case 'Observation must be newer than the retained source':
    case 'Published period has expired before review':
    case 'Source document date regressed; retained previous observation':
      return 'not-current';
    case 'Product IDs changed; requires a separate parser/schema review':
    case 'Incomplete or inconsistent supported product group':
      return 'product-group';
    case 'SBI package scope or headings changed':
    case 'SBI minimum loan missing or ambiguous':
    case 'SBI table missing, duplicated or changed':
    case 'SBI SORA tenor or formula changed':
    case 'SBI fixed minimum loan changed':
    case 'SBI fixed rate missing':
    case 'Expected rate table changed; retained previous data':
    case 'Expected one unambiguous package table':
    case 'Unrecognised SORA formula; retained previous data':
    case 'Lock-in period changed':
    case 'Rate schedule changed':
    case 'SORA tenor or refresh period changed':
    case 'Maybank eligibility text changed':
    case 'Maybank minimum loan conditions missing or ambiguous':
    case 'Fixed rate missing or replaced by a formula':
    case 'Maybank BUC conversion terms changed':
      return 'parse';
    default:
      return 'evidence-rejected';
  }
}

async function github(path: string, fetcher: typeof fetch) {
  const bytes = await fetchBytes('https://api.github.com/repos/' + REPO + path, fetcher);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

// Deliberately credential-free. Pin the data to public main, never the timer
// host's checkout, which may contain older data or unreviewed working copies.
export async function captureSg(repo = process.cwd(), fetcher: typeof fetch = fetch) {
  const root = join(await realpath(repo), 'review-output');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await realpath(root)) !== root) throw Error('Invalid review root');
  const startedAt = new Date().toISOString();
  const day = 'sg-' + singaporeDay(Date.parse(startedAt));
  const dir = join(root, day);
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return { day, status: 'already-attempted' as const, entries: [] };
  }

  const main = async () => head.parse(await github('/git/ref/heads/main', fetcher)).object.sha;
  const baseCommit = await main();
  const file = snapshot.parse(
    await github('/contents/public/data/rates.json?ref=' + baseCommit, fetcher),
  );
  const bytes = Buffer.from(file.content, 'base64');
  const base = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!bytes.equals(Buffer.from(base))) throw Error('Invalid main snapshot encoding');
  const previous = FeedSchema.parse(JSON.parse(base));
  if (Date.parse(previous.generatedAt) > Date.now()) throw Error('Future snapshot');

  const reads = await Promise.allSettled(
    sources.map((source) => readCandidate(source, base, fetcher)),
  );
  const stable = (await main()) === baseCommit;
  if ((await realpath(dir)) !== dir) throw Error('Invalid output directory');
  const entries = [];
  for (const [i, result] of reads.entries()) {
    const source = sources[i];
    if (result.status === 'rejected') {
      const failure = result.reason instanceof RetrievalError ? result.reason : undefined;
      entries.push({
        source,
        status: 'failed',
        reason: failure?.kind ?? rejectionCode(result.reason),
        httpStatus: failure?.httpStatus,
      });
      continue;
    }
    if (!stable) {
      entries.push({ source, status: 'discarded', reason: 'base-changed' });
      continue;
    }
    const out = join(dir, source);
    await mkdir(out, { mode: 0o700 });
    await writeCandidate(out, result.value);
    const { candidate, text } = result.value;
    entries.push({
      source,
      status: 'pending-review',
      observedAt: candidate.observedAt,
      products: candidate.offers.length,
      documentSha256: candidate.documentSha256,
      candidateSha256: sha256(text),
    });
  }
  const ready = entries.filter((entry) => entry.status === 'pending-review').length;
  const status = !stable
    ? 'base-changed'
    : ready === sources.length
      ? 'ready'
      : ready
        ? 'partial'
        : 'failed';
  const receipt = {
    day,
    status,
    startedAt,
    finishedAt: new Date().toISOString(),
    baseCommit,
    baseSha256: sha256(base),
    entries,
  };
  // A missing run.json means this run is incomplete. Its date remains
  // reserved even after termination, so a restart cannot reissue requests.
  const temp = join(dir, '.run.tmp');
  await writeFile(temp, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(temp, join(dir, 'run.json'));
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error('Unexpected arguments');
    const receipt = await captureSg();
    console.log(JSON.stringify(receipt));
    if (receipt.status !== 'ready') process.exitCode = receipt.status === 'partial' ? 2 : 1;
  } catch {
    // Never print a transport error, raw page, path or rejected value.
    console.error(JSON.stringify({ status: 'aborted' }));
    process.exitCode = 1;
  }
}
