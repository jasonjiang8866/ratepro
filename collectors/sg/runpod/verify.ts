import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { prepareReview } from '../../../scripts/review-file';
import { MAX_BYTES } from '../../../src/lib/data';
import { FeedSchema } from '../../../src/lib/schema';

// The worker is untrusted. Reject extra fields, repeated sites and arbitrary
// failure text. Only re-parsed counts and locally computed digests can leave.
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
const envelope = z.strictObject({ entries: z.tuple([entry, entry, entry, entry]) });
const stamp = z.iso.datetime().transform((s) => Date.parse(s));

async function loadEnvelope(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (
      !stats.isFile() ||
      stats.uid !== process.getuid?.() ||
      stats.nlink !== 1 ||
      (stats.mode & 0o7777) !== 0o600 ||
      stats.size < 1 ||
      stats.size > maxEnvelope
    )
      throw Error('Invalid private input');
    // Bound the actual read even if the file grows after stat.
    const bytes = Buffer.alloc(stats.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== stats.size) throw Error('Unstable input');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
    return envelope.parse(JSON.parse(text));
  } finally {
    await file.close();
  }
}

export async function verifyCapture(path: string, started: string, finished: string, base: string) {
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

  const payload = await loadEnvelope(path);
  const entries = [];
  let validated = 0;
  for (const [index, item] of payload.entries.entries()) {
    const source = sources[index];
    if (item.source !== source) throw Error('Unexpected source');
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
    if (at < start - 10_000 || at > end + 10_000 || at > Date.parse(now))
      throw Error('Invalid observation time');
    const document = Buffer.from(item.documentBase64, 'base64');
    if (
      !document.length ||
      document.length > MAX_BYTES ||
      document.toString('base64') !== item.documentBase64
    )
      throw Error('Invalid document encoding');
    try {
      // Reuse the full group, freshness, source and evidence guards. SBI and
      // Maybank also pass through the existing private-page tripwires.
      const candidate = await prepareReview({
        source,
        format: 'html',
        document,
        observedAt: item.observedAt,
        base,
        now,
      });
      entries.push({
        source,
        status: 'validated',
        products: candidate.offers.length,
        sha256: candidate.documentSha256,
      });
      validated++;
    } catch {
      entries.push({ source, status: 'failed', reason: 'evidence-rejected' });
    }
  }
  return {
    status: validated === sources.length ? 'ready' : validated ? 'partial' : 'failed',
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
    const report = await verifyCapture(process.argv[2], process.argv[3], process.argv[4], base);
    console.log(JSON.stringify(report));
  } catch {
    // Do not leak parser messages, rejected values, filenames or the response.
    console.log(JSON.stringify({ status: 'failed', entries: [] }));
    process.exitCode = 1;
  }
}
