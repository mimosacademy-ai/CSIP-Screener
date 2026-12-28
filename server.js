import http from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScanner } from './src/scan.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
const MAX_SYMBOLS = 20;
const SYMBOL_PATTERN = /^[A-Z0-9]{1,20}$/;
const TEXT = 'text/plain; charset=utf-8';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function parseSymbols(params) {
  const all = params.getAll('symbols');
  if (!all.length) return { symbols: null };
  const list = all[0].split(',');
  if (all.length > 1 || list.length > MAX_SYMBOLS || !list.every((s) => SYMBOL_PATTERN.test(s))) {
    return { error: `Parameter symbols tidak sah (maksimum ${MAX_SYMBOLS}, huruf besar dan nombor sahaja).` };
  }
  return { symbols: [...new Set(list)] };
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Content-Security-Policy': "default-src 'self'",
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

const sendJson = (res, status, value) =>
  send(res, status, TYPES['.json'], JSON.stringify(value), { 'Cache-Control': 'no-store' });

async function serveStatic(res, publicDir, rawPath) {
  const notFound = () => send(res, 404, TEXT, 'Tidak dijumpai');
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return send(res, 400, TEXT, 'Permintaan tidak sah');
  }
  // tolak '..', fail tersembunyi, backslash dan NUL
  if (/[\0\\]/.test(decoded) || decoded.split('/').some((part) => part.startsWith('.'))) return notFound();
  if (decoded.endsWith('/')) decoded += 'index.html';
  try {
    const root = await realpath(publicDir);
    const file = await realpath(path.join(root, decoded)); // juga menyelesaikan symlink
    if (!file.startsWith(root + path.sep)) return notFound();
    const body = await readFile(file);
    return send(res, 200, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body);
  } catch {
    return notFound();
  }
}

export function createServer({ publicDir = PUBLIC_DIR, scan = createScanner() } = {}) {
  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, TEXT, 'Kaedah tidak dibenarkan', { Allow: 'GET, HEAD' });
    }
    // laluan mentah: jangan biarkan parser URL menormalkan '..' sebelum disemak
    const [rawPath, ...query] = req.url.split('?');
    if (rawPath !== '/api/scan') return serveStatic(res, publicDir, rawPath);

    const { symbols, error } = parseSymbols(new URLSearchParams(query.join('?')));
    if (error) return sendJson(res, 400, { error });
    try {
      return sendJson(res, 200, await scan(symbols));
    } catch (err) {
      console.error(`[api] ${err.message}`);
      return sendJson(res, 502, { error: 'Gagal mendapatkan data daripada Pionex. Cuba lagi.' });
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(`[server] ${err.message}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'Ralat pelayan' });
      else res.end();
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  createServer().listen(port, host, () => console.log(`CSIP-Screener: http://${host}:${port}`));
}
