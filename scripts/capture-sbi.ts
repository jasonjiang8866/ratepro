import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RetrievalError } from '../src/lib/sync';
import { readCandidate, writeCandidate } from './capture-candidate';

// A single anonymous read. The CLI has no URL, file, time or submission options.
export async function captureSbi(repo = process.cwd(), fetcher: typeof fetch = fetch) {
  const root = join(await realpath(repo), 'review-output');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await realpath(root)) !== root) throw Error('Review root cannot be a symlink');
  const path = join(repo, 'public/data/rates.json');
  const base = await readFile(path, 'utf8');
  const candidate = await readCandidate('sbi', base, fetcher);
  if ((await readFile(path, 'utf8')) !== base) throw Error('Base changed during capture');
  if ((await realpath(root)) !== root) throw Error('Review root changed during capture');
  const out = await mkdtemp(join(root, 'sbi-'));
  try {
    await writeCandidate(out, candidate);
    return out;
  } catch (error) {
    await rm(out, { recursive: true, force: true });
    throw error;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw Error('capture:sbi takes no arguments');
  try {
    const out = await captureSbi();
    console.log('Private SBI candidate ready for manual review in ' + out + '. No publication.');
  } catch (error) {
    const status =
      error instanceof RetrievalError && error.httpStatus ? ' HTTP ' + error.httpStatus : '';
    console.error('SBI capture rejected.' + status + ' No publication. See docs/REVIEW.md.');
    process.exitCode = 1;
  }
}
