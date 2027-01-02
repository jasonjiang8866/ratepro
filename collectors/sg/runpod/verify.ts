import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { prepareReview } from '../../../scripts/review-file';
import { rejectionDiagnostic } from '../../../scripts/review-rejection';
import { boundedInput } from './input';
import { sbiDiagnostics } from './sbi-diagnostics';
import { sealCandidate, type ReviewTarget } from './review';
import { MAX_BYTES } from '../../../src/lib/data';
import { FeedSchema } from '../../../src/lib/schema';

// The worker is untrusted. Reject extra fields, repeated sites and arbitrary
// failure text. Only validated Maybank evidence can enter a sealed review file.
const maxEnvelope = 10_670_000;
const sources = ['sbi', 'maybank', 'dbs-hdb', 'dbs-green'] as const;
const source = z.enum(sources);
const entry = z.union([
  z.strictObject({
    source,
    observedAt: z.iso.datetime({ precision: 3 }),
    documentBase64: z
      .string()
      .min(4)
      .max(4 * Math.ceil(MAX_BYTES / 3)),
  }),
  z.strictObject({
    source,
    reason: z.literal('http'),
    httpStatus: z
      .number()
      .int()
      .min(100)
      .max(599)
      .refine((n) => n !== 200),
  }),
  z.strictObject({ source, reason: z.enum(['response', 'network', 'timeout']) }),
]);
const envelope = z.strictObject({ entries: z.array(entry).min(1).max(sources.length) });
const stamp = z.iso.datetime().transform((s) => Date.parse(s));

type Scope = { target: 'sbi' | 'all' } | ReviewTarget;

function scope(env: NodeJS.ProcessEnv): Scope {
  const target = env.TARGET;
  if ((target === 'sbi' || target === 'all') && !env.REVIEW_PUBLIC_KEY) return { target };
  if (target === 'maybank' && env.REVIEW_PUBLIC_KEY && env.GITHUB_RUN_ID && env.GITHUB_SHA)
    return {
      target,
      recipient: env.REVIEW_PUBLIC_KEY,
      run: env.GITHUB_RUN_ID,
      revision: env.GITHUB_SHA,
    };
  throw Error('Invalid verification scope');
}

export async function verifyCapture(
  path: string,
  started: string,
  finished: string,
  base: string,
  options: Scope = { target: 'all' },
) {
  const start = stamp.parse(started);
  const end = stamp.parse(finished);
  const now = new Date().toISOString();
  const feed = FeedSchema.parse(JSON.parse(base));
  if (
    end < start ||
    end - start > 120_000 ||
    end > Date.parse(now) ||
    Date.parse(now) - end > 900_000 ||
    Date.parse(feed.generatedAt) > start
  )
    throw Error('Invalid capture window');

  const bytes = await boundedInput(path, maxEnvelope);
  const payload = envelope.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
  const requested = options.target === 'all' ? sources : [options.target];
  if (
    payload.entries.length !== requested.length ||
    payload.entries.some((item, i) => item.source !== requested[i])
  )
    throw Error('Unexpected source');
  let review;
  const entries = [];
  let validated = 0;
  for (const item of payload.entries) {
    const source = item.source;
    if ('reason' in item) {
      entries.push({
        source,
        status: 'failed',
        reason: item.reason,
        ...(item.reason === 'http' ? { httpStatus: item.httpStatus } : {}),
      });
      continue;
    }
    const at = Date.parse(item.observedAt);
    if (
      at < start - 10_000 ||
      at > end + 10_000 ||
      at > Date.parse(now) ||
      (source === 'maybank' && at <= Date.parse(feed.generatedAt))
    )
      throw Error('Invalid observation time');
    const document = Buffer.from(item.documentBase64, 'base64');
    if (
      !document.length ||
      document.length > MAX_BYTES ||
      document.toString('base64') !== item.documentBase64
    )
      throw Error('Invalid document encoding');
    let candidate;
    try {
      // Reuse the full group, freshness, source and evidence guards. SBI and
      // Maybank also pass through the existing private-page tripwires.
      candidate = await prepareReview({
        source,
        format: 'html',
        document,
        observedAt: item.observedAt,
        base,
        now,
      });
    } catch (error) {
      const failure = rejectionDiagnostic(source, error);
      entries.push({
        source,
        status: 'failed',
        ...failure,
        ...sbiDiagnostics(source, document, failure),
      });
      continue;
    }
    // A sealing failure must fail the whole handoff, never report "ready".
    if (options.target === 'maybank')
      review = await sealCandidate(dirname(path), options, candidate, item.documentBase64);
    entries.push({
      source,
      status: 'validated',
      products: candidate.offers.length,
      sha256: candidate.documentSha256,
      ...sbiDiagnostics(source, document, 'validated'),
    });
    validated++;
  }
  return {
    status: validated === requested.length ? 'ready' : validated ? 'partial' : 'failed',
    ...(review ? { review } : {}),
    entries,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 5) throw Error('Expected input file and request bounds');
    const base = await readFile(
      new URL('../../../public/data/rates.json', import.meta.url),
      'utf8',
    );
    const report = await verifyCapture(
      process.argv[2],
      process.argv[3],
      process.argv[4],
      base,
      scope(process.env),
    );
    console.log(JSON.stringify(report));
  } catch {
    // Do not leak parser messages, rejected values, filenames or the response.
    console.log(JSON.stringify({ status: 'failed', entries: [] }));
    process.exitCode = 1;
  }
}
