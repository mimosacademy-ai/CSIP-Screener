import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, parseSymbols } from '../server.js';
import { normalizeKlines, createClient } from '../src/pionex.js';
import { createScanner } from '../src/scan.js';
import { isCrypto } from '../src/universe.js';
import { NETWORK } from '../src/config.js';
import { ema } from '../src/indicators.js';
import { DUR, T0, walk, series } from './helpers.js';

test('validasi symbols', () => {
  const p = (q) => parseSymbols(new URLSearchParams(q));
  assert.deepEqual(p(''), { symbols: null });
  assert.deepEqual(p('symbols=BTC,SOL,BTC'), { symbols: ['BTC', 'SOL'] });
  for (const bad of ['symbols=', 'symbols=btc', 'symbols=BTC,', 'symbols=BTC_USDT', 'symbols=../x',
    `symbols=${'A'.repeat(21)}`, `symbols=${Array.from({ length: 21 }, (_, i) => `S${i}`)}`, 'symbols=BTC&symbols=ETH']) {
    assert.ok(p(bad).error, bad);
  }
});

const raw = (i, over = {}) => ({ time: T0 + i * DUR.m15, open: '10', high: '11', low: '9', close: '10', volume: '0', ...over });

test('normalisasi: susun menaik, buang candle belum tutup dan nilai tidak sah', () => {
  const now = T0 + 3 * DUR.m15 + 1;
  const rows = [raw(3), raw(2), raw(1), raw(0)];
  assert.deepEqual(normalizeKlines(rows, DUR.m15, now).map((c) => c.time), [0, 1, 2].map((i) => T0 + i * DUR.m15));
  for (const bad of [{ close: 'abc' }, { close: '' }, { close: null }, { high: 'Infinity' }, { high: '8' }, { low: '0' }]) {
    assert.equal(normalizeKlines([raw(0, bad)], DUR.m15, now).length, 0, JSON.stringify(bad));
  }
});

test('had serentak 5', async () => {
  let active = 0;
  let peak = 0;
  const fetchFn = async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return { ok: true, status: 200, json: async () => ({ result: true, data: { tickers: [] } }) };
  };
  const client = createClient({ fetchFn, minIntervalMs: 0 });
  await Promise.all(Array.from({ length: 20 }, () => client.tickers()));
  assert.equal(peak, 5);
});

const data = series(walk(3, 4800));
const NOW = data.m15.at(-1).time + DUR.m15 + 1000;
const bySize = { '15M': data.m15, '60M': data.h1, '4H': data.h4 };

function fakeClient({ fail = () => false } = {}) {
  let calls = 0;
  return {
    get calls() { return calls; },
    tickers: async () => [
      { symbol: 'LOW_USDT_PERP', close: '1', amount: '1' },
      { symbol: 'BTC_USDT_PERP', close: '5', amount: '9' },
      { symbol: 'NVDAX_USDT_PERP', close: '5', amount: '999' },
      { symbol: 'BTC_USDC_PERP', close: '5', amount: '99' },
    ],
    klines: async (symbol, interval) => {
      calls++;
      if (fail(symbol)) throw new Error('rangkaian');
      return { rows: bySize[interval], asOf: NOW + 5000 };
    },
  };
}

test('scan: universe ikut volum, kegagalan satu simbol, cache 30s', async () => {
  let now = NOW;
  const client = fakeClient({ fail: (s) => s.startsWith('LOW') });
  const scan = createScanner({ client, clock: () => now });
  const out = await scan(null);
  assert.deepEqual(out.results.map((r) => r.symbol), ['BTC_USDT_PERP', 'LOW_USDT_PERP']);
  assert.notEqual(out.results[0].status, 'NO_DATA');
  assert.equal(out.results[0].volume24h, 9);
  assert.equal(out.results[1].status, 'NO_DATA');
  assert.equal(out.results[1].plan, null);
  const n = client.calls;
  now += 29_000;
  await scan(null);
  assert.equal(client.calls, n);
  now += 2_000;
  await scan(null);
  assert.ok(client.calls > n);
});

test('scan: data lapuk menjadi NO_DATA', async () => {
  const scan = createScanner({ client: fakeClient(), clock: () => NOW + 3 * DUR.m15 });
  assert.equal((await scan(['BTC'])).results[0].status, 'NO_DATA');
});

test('semua simbol gagal dihubungi: scan ditolak', async () => {
  const scan = createScanner({ client: fakeClient({ fail: () => true }), clock: () => NOW });
  await assert.rejects(scan(['BTC', 'ETH']));
  await assert.rejects(scan(['BTC', 'NVDAX'])); // simbol yang dilangkau tidak menyembunyikan kegagalan
});

async function withServer(opts, fn) {
  const server = createServer(opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const get = (p, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: server.address().port, path: p, method }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject).end();
  });
  try { await fn(get); } finally { server.close(); }
}

test('pelayan: statik, header, path traversal, ralat API', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'csip-'));
  const publicDir = path.join(root, 'public');
  await mkdir(publicDir);
  await writeFile(path.join(publicDir, 'index.html'), '<p>ok</p>');
  await writeFile(path.join(publicDir, '.env'), 'RAHSIA');
  await writeFile(path.join(root, 'secret.txt'), 'RAHSIA');
  await symlink(path.join(root, 'secret.txt'), path.join(publicDir, 'link.txt'));
  const scan = async (s) => { if (s) return { results: [] }; throw new Error('detail dalaman'); };
  try {
    await withServer({ publicDir, scan }, async (get) => {
      const ok = await get('/');
      assert.equal(ok.status, 200);
      assert.equal(ok.body, '<p>ok</p>');
      assert.equal(ok.headers['content-security-policy'], "default-src 'self'");
      assert.equal(ok.headers['x-content-type-options'], 'nosniff');
      for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%2fsecret.txt',
        '/..%5csecret.txt', '/link.txt', '/.env', '/%00', '/%zz', '//etc/passwd']) {
        const r = await get(p);
        assert.ok(r.status >= 400 && r.status < 500, `${p} -> ${r.status}`);
        assert.ok(!r.body.includes('RAHSIA') && !r.body.includes('root:'), p);
      }
      assert.equal((await get('/', 'POST')).status, 405);
      assert.equal((await get('/api/scan?symbols=btc')).status, 400);
      assert.equal((await get('/api/scan?symbols=BTC')).status, 200);
      const bad = await get('/api/scan');
      assert.equal(bad.status, 502);
      assert.ok(JSON.parse(bad.body).error && !bad.body.includes('detail dalaman'));
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('klines: sejarah berhalaman, cache, candle terbuka diganti, jurang dimuat semula', async () => {
  let end = 9; // indeks candle terkini
  let version = 'a';
  const requests = [];
  const fetchFn = async (url) => {
    const q = new URL(url).searchParams;
    requests.push(q.get('endTime'));
    const last = q.has('endTime') ? Math.floor((Number(q.get('endTime')) - T0) / DUR.m15) : end;
    const klines = [];
    for (let i = last; i > last - Number(q.get('limit')) && i >= 0; i--) klines.push(raw(i, { close: i === end ? version : 'x' }));
    return { ok: true, status: 200, json: async () => ({ result: true, data: { klines }, timestamp: 777 }) };
  };
  const client = createClient({ fetchFn, minIntervalMs: 0, limit: 4, pages: 2 });
  const index = (rows) => rows.map((r) => (r.time - T0) / DUR.m15);
  assert.deepEqual(index((await client.klines('S', '15M')).rows), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(requests, [null, String(T0 + 6 * DUR.m15 - 1)]);

  end = 10;
  version = 'b';
  const { rows: next, asOf } = await client.klines('S', '15M');
  assert.equal(asOf, 777);
  assert.deepEqual(index(next), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(next.slice(-2).map((r) => r.close), ['x', 'b']);
  assert.equal(requests.length, 3);

  end = 14; // halaman terkini 11..14 bersebelahan dengan cache tetapi tidak bertindih
  assert.deepEqual(index((await client.klines('S', '15M')).rows), [7, 8, 9, 10, 11, 12, 13, 14]);
  assert.equal(requests.length, 5);

  end = 30;
  assert.deepEqual(index((await client.klines('S', '15M')).rows), [23, 24, 25, 26, 27, 28, 29, 30]);
  assert.equal(requests.length, 7);
});

test('EMA 200 stabil apabila tetingkap 1000 candle bergerak', () => {
  const closes = walk(11, 1500).map((c) => c.close);
  const wide = ema(closes, 200).at(-1);
  const windowed = ema(closes.slice(-NETWORK.klineLimit * NETWORK.historyPages), 200).at(-1);
  assert.ok(Math.abs(windowed / wide - 1) < 1e-4);
});

test('anti-repainting: imbasan merentasi sempadan tidak menerima candle terbuka', async () => {
  const close = data.m15.at(-1).time + DUR.m15; // juga penutup H1 dan H4
  const lastClosed = data.m15.at(-2).time + DUR.m15;
  const scanWith = (asOf) => createScanner({
    client: { ...fakeClient(), klines: async (s, i) => ({ rows: bySize[i], asOf: asOf[i] }) },
    clock: () => close + 20_000, // muat turun selesai selepas sempadan
  })(['BTC']);
  const before = (await scanWith({ '15M': close - 5000, '60M': close - 5000, '4H': close - 5000 })).results[0];
  assert.equal(Date.parse(before.candleCloseTime), lastClosed);
  // M15 diambil selepas sempadan, H1/H4 sebelum: titik masa paling awal diguna untuk semua
  const mixed = (await scanWith({ '15M': close + 2000, '60M': close - 50, '4H': close - 50 })).results[0];
  assert.deepEqual(mixed, before);
  // dalam tempoh settleMs candle belum dianggap muktamad
  const settling = (await scanWith({ '15M': close + 1999, '60M': close + 1999, '4H': close + 1999 })).results[0];
  assert.deepEqual(settling, before);
  const after = (await scanWith({ '15M': close + 2000, '60M': close + 2000, '4H': close + 2000 })).results[0];
  assert.equal(Date.parse(after.candleCloseTime), close);
});

test('kripto sahaja: saham, ETF, komoditi dan pra-IPO dikecualikan', async () => {
  for (const c of ['BTC', 'AVAX', 'TRX', 'SPX', 'ZEC']) assert.ok(isCrypto(c), c);
  for (const c of ['NVDAX', 'SPYX', 'SPCX', 'BARUX', 'PAXG', 'XAUT', 'XAU', 'WTI', 'OPENAI', 'SMSN']) assert.ok(!isCrypto(c), c);
  const client = fakeClient();
  const [r] = (await createScanner({ client, clock: () => NOW })(['NVDAX'])).results;
  assert.equal(r.status, 'NO_DATA');
  assert.match(r.reason, /Bukan kripto/);
  assert.equal(client.calls, 0);
});
