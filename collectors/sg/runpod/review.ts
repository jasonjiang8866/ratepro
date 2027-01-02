import { execFileSync } from 'node:child_process';
import { createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { writeCandidate } from '../../../scripts/capture-candidate';
import { sha256 } from '../../../scripts/cpf-browser';
import { prepareReview, reviewMarkdown, type ReviewCandidate } from '../../../scripts/review-file';
import { MAX_BYTES } from '../../../src/lib/data';
import { FeedSchema } from '../../../src/lib/schema';
import { boundedInput } from './input';

type Context = { revision: string; run: string };
export type ReviewTarget = Context & { target: 'maybank'; recipient: string };
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const evidence = z.strictObject({
  version: z.literal(1),
  source: z.literal('maybank'),
  baseSha256: hash,
  documentSha256: hash,
  observedAt: z.iso.datetime({ precision: 3 }),
  documentBase64: z
    .string()
    .min(4)
    .max(4 * Math.ceil(MAX_BYTES / 3))
    .pipe(z.base64()),
});

function context({ revision, run }: Context) {
  if (!/^[a-f0-9]{40}$/.test(revision) || !/^[1-9][0-9]{0,19}$/.test(run))
    throw Error('Invalid review context');
  return Buffer.from(['ratepro-maybank-review-v1', revision, run].join('|'));
}

// The Pod return key is discarded with the controller. Use a separate key
// supplied by the reviewer, after the runner has validated all six products.
export async function sealCandidate(
  out: string,
  target: ReviewTarget,
  candidate: ReviewCandidate,
  documentBase64: string,
) {
  const { source, baseSha256, documentSha256, observedAt } = candidate;
  const message = evidence.parse({
    version: 1,
    source,
    baseSha256,
    documentSha256,
    observedAt,
    documentBase64,
  });
  if (
    candidate.offers.length !== 6 ||
    sha256(Buffer.from(documentBase64, 'base64')) !== documentSha256
  )
    throw Error('Invalid Maybank evidence');
  const worker = './worker.mjs';
  const { sealReview }: { sealReview: (body: unknown, recipient: string, aad: Buffer) => Buffer } =
    await import(worker);
  const sealed = sealReview(message, target.recipient, context(target));
  await writeFile(join(out, 'maybank.rp1'), sealed, { mode: 0o600, flag: 'wx' });
  return {
    status: 'pending-review',
    run: target.run,
    revision: target.revision,
    observedAt,
    baseSha256,
    sha256: sha256(sealed),
  };
}

async function privateDirectory(root: string, prefix: string) {
  const path = join(await realpath(root), 'review-output');
  await mkdir(path, { recursive: true, mode: 0o700 });
  if ((await realpath(path)) !== path) throw Error('Invalid review directory');
  return mkdtemp(join(path, prefix));
}

export async function keygen(root: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyFile = join(await privateDirectory(root, 'maybank-key-'), 'reviewer.pem');
  await writeFile(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
    flag: 'wx',
  });
  return {
    keyFile,
    review_public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

function decrypt(data: Buffer, privateKey: Buffer, aad: Buffer) {
  // Same framing as worker.mjs. Authenticate before bounded decompression.
  const key = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, data.subarray(0, 256));
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(256, 268));
    cipher.setAAD(aad);
    cipher.setAuthTag(data.subarray(268, 284));
    const compressed = Buffer.concat([cipher.update(data.subarray(284)), cipher.final()]);
    const bytes = gunzipSync(compressed, { maxOutputLength: 3_000_000 });
    return evidence.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } finally {
    key.fill(0);
  }
}

export async function openReview(
  root: string,
  keyFile: string,
  file: string,
  expected: string,
  run: Context,
  base: string,
) {
  // Anyone can encrypt to a public key. Pin the digest printed independently
  // by the reviewed Actions run before reading the reviewer's private key.
  const data = await boundedInput(file, 3_000_000, false);
  if (data.length <= 284 || sha256(data) !== hash.parse(expected))
    throw Error('Review digest mismatch');
  const item = decrypt(data, await boundedInput(keyFile, 4096), context(run));
  const document = Buffer.from(item.documentBase64, 'base64');
  if (
    sha256(base) !== item.baseSha256 ||
    sha256(document) !== item.documentSha256 ||
    document.toString('base64') !== item.documentBase64
  )
    throw Error('Snapshot or evidence changed');
  const candidate = await prepareReview({
    source: item.source,
    format: 'html',
    document,
    observedAt: item.observedAt,
    now: new Date().toISOString(),
    base,
  });
  const text = JSON.stringify(candidate, null, 2) + '\n';
  const report = reviewMarkdown(candidate, FeedSchema.parse(JSON.parse(base)), sha256(text));
  const out = await privateDirectory(root, 'maybank-review-');
  await writeCandidate(out, { candidate, document, text, report });
  return { status: 'pending-review', out };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    // Never generate a key or unpack an evidence file under public/ or dist/.
    if ((await realpath('.')) !== (await realpath(new URL('../../../', import.meta.url))))
      throw Error('Run from the repository root');
    const [command, ...args] = process.argv.slice(2);
    if (command === 'keygen' && args.length === 0) {
      console.log(JSON.stringify(await keygen('.')));
    } else if (command === 'open' && args.length === 4) {
      const [keyFile, file, digest, run] = args;
      execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const base = await readFile('public/data/rates.json', 'utf8');
      console.log(
        JSON.stringify(await openReview('.', keyFile, file, digest, { revision, run }, base)),
      );
    } else throw Error('Invalid arguments');
  } catch {
    console.error(
      'Maybank review blocked. Check the reviewed checkout, run, SHA-256, file permissions, key and evidence age.',
    );
    process.exitCode = 1;
  }
}
