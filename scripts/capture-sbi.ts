import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FeedSchema, sourceFor } from '../src/lib/schema';
import { fetchBytes, RetrievalError } from '../src/lib/sync';
import { sha256 } from './cpf-browser';
import { prepareReview, reviewMarkdown } from './review-file';

// A single anonymous read. The CLI has no URL, file, time or submission options.
export async function captureSbi(repo = process.cwd(), fetcher: typeof fetch = fetch) {
  const root = join(await realpath(repo), 'review-output');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await realpath(root)) !== root) throw Error('Review root cannot be a symlink');
  const path = join(repo, 'public/data/rates.json');
  const base = await readFile(path, 'utf8');
  const url = sourceFor('sbi').url;
  const document = await fetchBytes(
    url,
    async (input, init) => {
      const response = await fetcher(input, init);
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (
        response.redirected ||
        (response.url && response.url !== url) ||
        (response.ok && (response.status !== 200 || type !== 'text/html'))
      ) {
        await response.body?.cancel().catch(() => {});
        throw new RetrievalError('Expected original SBI HTML (HTTP 200)', 'response');
      }
      return response;
    },
    12000,
  );
  const observedAt = new Date().toISOString();
  const candidate = await prepareReview({
    source: 'sbi',
    format: 'html',
    document,
    observedAt,
    now: observedAt,
    base,
  });
  const text = JSON.stringify(candidate, null, 2) + '\n';
  const report = reviewMarkdown(candidate, FeedSchema.parse(JSON.parse(base)), sha256(text));
  if ((await readFile(path, 'utf8')) !== base) throw Error('Base changed during capture');
  if ((await realpath(root)) !== root) throw Error('Review root changed during capture');
  const out = await mkdtemp(join(root, 'sbi-'));
  try {
    const options = { flag: 'wx', mode: 0o600 };
    await writeFile(join(out, 'official.html'), document, options);
    await writeFile(join(out, 'candidate.json'), text, options);
    await writeFile(join(out, 'review.md'), report, options);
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
