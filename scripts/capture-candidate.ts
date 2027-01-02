import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FeedSchema, sourceFor } from '../src/lib/schema';
import { fetchBytes, RetrievalError } from '../src/lib/sync';
import { sha256 } from './cpf-browser';
import { prepareReview, reviewMarkdown } from './review-file';
import { maybankFetch } from './maybank-transport';

export async function readCandidate(
  source: 'sbi' | 'maybank',
  base: string,
  fetcher: typeof fetch,
) {
  const request = source === 'maybank' ? maybankFetch(fetcher) : fetcher;
  const url = sourceFor(source).url;
  const document = await fetchBytes(
    url,
    async (input, init) => {
      const response = await request(input, init);
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (
        response.redirected ||
        (response.url && response.url !== url) ||
        (response.ok && (response.status !== 200 || type !== 'text/html'))
      ) {
        await response.body?.cancel().catch(() => {});
        throw new RetrievalError('Expected original public HTML (HTTP 200)', 'response');
      }
      return response;
    },
    source === 'maybank' ? 30000 : 12000,
  );
  const observedAt = new Date().toISOString();
  const candidate = await prepareReview({
    source,
    format: 'html',
    document,
    observedAt,
    now: observedAt,
    base,
  });
  const text = JSON.stringify(candidate, null, 2) + '\n';
  const report = reviewMarkdown(candidate, FeedSchema.parse(JSON.parse(base)), sha256(text));

  return { candidate, document, text, report };
}

export async function writeCandidate(
  out: string,
  { document, text, report }: Awaited<ReturnType<typeof readCandidate>>,
) {
  const options = { flag: 'wx', mode: 0o600 };
  await writeFile(join(out, 'official.html'), document, options);
  await writeFile(join(out, 'candidate.json'), text, options);
  await writeFile(join(out, 'review.md'), report, options);
}
