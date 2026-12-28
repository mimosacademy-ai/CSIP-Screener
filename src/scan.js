import { CONFIG, INTERVALS, NETWORK } from './config.js';
import { createClient, normalizeKlines, ApiError } from './pionex.js';
import { evaluate, emptyResult } from './signal.js';
import { isCrypto } from './universe.js';

const SUFFIX = '_USDT_PERP';
const MAX_CACHE_ENTRIES = 100;

const numberOrNull = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

export function createScanner({ client = createClient(), cfg = CONFIG, clock = Date.now } = {}) {
  const cache = new Map();

  async function scanSymbol(symbol, volume24h) {
    if (!isCrypto(symbol.slice(0, -SUFFIX.length))) {
      return { result: { symbol, volume24h, ...emptyResult('Bukan kripto; di luar skop saringan.') }, skipped: true };
    }
    try {
      const entries = await Promise.all(Object.entries(INTERVALS).map(async ([key, { api, ms }]) => (
        { key, ms, ...await client.klines(symbol, api) })));
      // Satu titik masa untuk ketiga-tiga timeframe: masa ambilan paling awal. Candle yang masih
      // terbuka semasa diambil tidak boleh dianggap tutup walaupun imbasan merentasi sempadan.
      const asOf = Math.min(...entries.map((e) => e.asOf)) - NETWORK.settleMs;
      const { m15, h1, h4 } = Object.fromEntries(entries.map((e) => [e.key, normalizeKlines(e.rows, e.ms, asOf)]));
      const { ms } = INTERVALS.m15;
      const stale = m15.length && m15.at(-1).time + ms < Math.floor(clock() / ms) * ms - ms;
      const result = stale ? emptyResult('Data M15 lapuk (pasaran mungkin tidak aktif).') : evaluate(m15, h1, h4, cfg);
      return { result: { symbol, volume24h, ...result }, unreachable: false };
    } catch (error) {
      console.error(`[scan] ${symbol}: ${error.message}`);
      return {
        result: { symbol, volume24h, ...emptyResult('Gagal mendapatkan data daripada Pionex.') },
        unreachable: !(error instanceof ApiError),
      };
    }
  }

  async function run(requested) {
    let tickers = [];
    try {
      tickers = await client.tickers();
    } catch (error) {
      if (!requested) throw error; // tanpa tickers tiada universe
      console.error(`[scan] tickers: ${error.message}`);
    }
    const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
    const symbols = requested
      ? requested.map((base) => base + SUFFIX)
      : tickers
        .filter((t) => typeof t.symbol === 'string' && t.symbol.endsWith(SUFFIX)
          && isCrypto(t.symbol.slice(0, -SUFFIX.length)) && numberOrNull(t.amount) !== null)
        .sort((a, b) => Number(b.amount) - Number(a.amount))
        .slice(0, cfg.universeSize)
        .map((t) => t.symbol);
    if (!symbols.length) throw new Error('Tiada simbol daripada Pionex');

    const scanned = await Promise.all(symbols.map((s) => scanSymbol(s, numberOrNull(bySymbol.get(s)?.amount))));
    const attempted = scanned.filter((s) => !s.skipped);
    if (attempted.length && attempted.every((s) => s.unreachable)) throw new Error('Semua permintaan ke Pionex gagal');
    return {
      generatedAt: new Date(clock()).toISOString(),
      source: 'pionex',
      config: cfg,
      results: scanned.map((s) => s.result),
    };
  }

  /** `requested`: senarai aset asas (cth. ['BTC']) atau null. Hasil dicache; kegagalan tidak dicache. */
  return function scan(requested) {
    const key = requested ? requested.join(',') : '*';
    const now = clock();
    for (const [k, entry] of cache) if (entry.expires <= now) cache.delete(k);
    const hit = cache.get(key);
    if (hit) return hit.promise;

    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    const entry = { expires: Infinity }; // permintaan serentak berkongsi kerja yang sama
    entry.promise = run(requested).then(
      (value) => {
        entry.expires = clock() + NETWORK.cacheMs;
        return value;
      },
      (error) => {
        cache.delete(key);
        throw error;
      },
    );
    cache.set(key, entry);
    return entry.promise;
  };
}
