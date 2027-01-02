// Standalone, dependency-free Node worker. The controller passes only the
// digest of a one-use grant. The RunPod key and GitHub token stay off the Pod.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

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

export function createWorker(digest, fetcher = fetch) {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))
    throw Error('Invalid grant configuration');
  const expected = Buffer.from(digest, 'hex');
  let used = false;
  const server = createServer({ headersTimeout: 8000, requestTimeout: 10000 }, (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (!used && req.method === 'GET' && req.url === '/health') return send(200, { ready: true });

    const values = req.headersDistinct.authorization;
    const token = values?.length === 1 && /^Bearer ([a-f0-9]{64})$/.exec(values[0])?.[1];
    if (
      used ||
      req.method !== 'POST' ||
      req.url !== '/capture' ||
      req.headers['transfer-encoding'] ||
      (req.headers['content-length'] ?? '0') !== '0' ||
      !token ||
      !timingSafeEqual(expected, createHash('sha256').update(token).digest())
    )
      return send(404, {});

    // Burn before yielding. A client disconnect, timeout or concurrent request
    // must never cause a second attempt. Keep the process alive until deletion.
    used = true;
    Promise.all(sources.map((source) => read(source, fetcher))).then(
      (entries) => send(200, { entries }),
      () => send(500, {}),
    );
  });
  server.setTimeout(45_000);
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  createWorker(process.env.RATEPRO_GRANT_SHA256).listen(8080, '0.0.0.0');
