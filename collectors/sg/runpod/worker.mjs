// One outbound capture. Only the runner has the private decryption key.
import { createCipheriv, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const sources = [
  ['sbi', 'https://sg.statebank/en/home-loans'],
  ['maybank', 'https://www.maybank2u.com.sg/en/rates/rates-sora.page'],
  ['dbs-hdb', 'https://www.dbs.com.sg/personal/loans/home-loans/hdb-loan'],
  ['dbs-green', 'https://www.dbs.com.sg/personal/loans/home-loans/dbs-green-home-loan'],
];
const maxBytes = 2_000_000;

async function read([source, url], fetcher) {
  const signal = AbortSignal.timeout(source === 'maybank' ? 30_000 : 12_000);
  const invalid = { source, reason: 'response' };
  try {
    const headers = { accept: 'text/html' };
    // Same public locale as the existing Maybank transport.
    if (source === 'maybank') headers['accept-language'] = 'en-SG,en;q=0.9';
    const res = await fetcher(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-cache',
      signal,
      headers,
    });
    try {
      if (res.redirected || res.url !== url) return invalid;
      if (res.status !== 200) return { source, reason: 'http', httpStatus: res.status };
      const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const length = res.headers.get('content-length');
      if (!res.body || type !== 'text/html') return invalid;
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return invalid;
      const bytes = Buffer.alloc(maxBytes);
      let size = 0;
      for await (const chunk of res.body) {
        if (size + chunk.length > maxBytes) return invalid;
        bytes.set(chunk, size);
        size += chunk.length;
      }
      if (!size) return invalid;
      return {
        source,
        observedAt: new Date().toISOString(),
        documentBase64: bytes.toString('base64', 0, size),
      };
    } finally {
      await res.body?.cancel().catch(() => {});
    }
  } catch (error) {
    const timeout = signal.aborted || error?.name === 'TimeoutError';
    return { source, reason: timeout ? 'timeout' : 'network' };
  }
}

export async function capture(fetcher = fetch, target = 'all') {
  if (!['maybank', 'sbi', 'all'].includes(target)) throw Error('Invalid target');
  const selected = target === 'all' ? sources : sources.filter(([id]) => id === target);
  return { entries: await Promise.all(selected.map((source) => read(source, fetcher))) };
}

const spki = { type: 'spki', format: 'der' };

function settings(env) {
  const {
    RATEPRO_RUN: run,
    RATEPRO_SHA: sha,
    RATEPRO_WORKER: worker,
    RATEPRO_RECIPIENT: key,
  } = env;
  if (
    !/^ratepro-sg-cpu-[0-9]+$/.test(run) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !/^[a-f0-9]{64}$/.test(worker) ||
    typeof key !== 'string' ||
    key.length > 1024
  )
    throw Error('Invalid run configuration');
  return {
    recipient: publicRecipient(key),
    aad: Buffer.from(['ratepro-v1', run, sha, worker].join('|')),
  };
}

function publicRecipient(key) {
  const recipient = createPublicKey({ ...spki, key: Buffer.from(key, 'base64') });
  if (
    recipient.asymmetricKeyType !== 'rsa' ||
    recipient.asymmetricKeyDetails.modulusLength !== 2048 ||
    recipient.asymmetricKeyDetails.publicExponent !== 65537n ||
    recipient.export(spki).toString('base64') !== key
  )
    throw Error('Invalid recipient');
  return recipient;
}

function seal(envelope, { recipient, aad }) {
  const data = Buffer.from(JSON.stringify(envelope));
  if (data.length > 10_670_000) throw Error('Oversized envelope');
  const key = randomBytes(32);
  const iv = randomBytes(12);
  try {
    const wrapped = publicEncrypt({ key: recipient, oaepHash: 'sha256' }, key);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(gzipSync(data)), cipher.final()]);
    // A single authenticated message, split only for the container log transport.
    return Buffer.concat([wrapped, iv, cipher.getAuthTag(), ciphertext]);
  } finally {
    key.fill(0);
  }
}

// Called only by the credential-free verifier on the runner after validation.
// The reviewer's public key never goes to the Pod.
export function sealReview(envelope, key, aad) {
  return seal(envelope, { recipient: publicRecipient(key), aad });
}

export function frames(envelope, env) {
  const encoded = seal(envelope, settings(env)).toString('base64');
  const total = Math.ceil(encoded.length / 3000);
  if (total > 4000) throw Error('Too many frames');
  return Array.from({ length: total }, (_, index) =>
    ['RP1', index, total, encoded.slice(index * 3000, (index + 1) * 3000)].join(':'),
  );
}

function writeLine(line) {
  return new Promise((resolve, reject) =>
    process.stdout.write(line + '\n', (error) => (error ? reject(error) : resolve())),
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  // The write callback handles stream errors without printing exception details.
  process.stdout.on('error', () => {});
  try {
    settings(process.env);
    const target = process.env.RATEPRO_TARGET;
    if (!target) throw Error('Missing target');
    await writeLine('RP1-START');
    const lines = frames(await capture(fetch, target), process.env);
    for (const line of lines) {
      await writeLine(line);
      await delay(8);
    }
    await writeLine('RP1-DONE');
  } catch {
    await writeLine('RP1-ERROR').catch(() => {});
  }
  // The launcher's watchdog keeps the Pod alive while the runner receives the frames.
}
