import { NETWORK } from './config.js';

/** Ralat yang dipulangkan oleh API (contohnya simbol tidak wujud), berbeza daripada kegagalan rangkaian. */
export class ApiError extends Error {}

const num = (v) => ((typeof v === 'string' && v.trim() !== '') || typeof v === 'number' ? Number(v) : NaN);

/** Susun menaik, tukar ke nombor, buang candle belum tutup atau tidak sah (jurang dikesan kemudian). */
export function normalizeKlines(rows, ms, now) {
  return rows
    .map((r) => ({
      time: num(r?.time),
      open: num(r?.open),
      high: num(r?.high),
      low: num(r?.low),
      close: num(r?.close),
      volume: num(r?.volume),
    }))
    .filter((c) =>
      Object.values(c).every(Number.isFinite) &&
      c.low > 0 && c.volume >= 0 &&
      c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close) &&
      c.time + ms <= now)
    .sort((a, b) => a.time - b.time);
}

export function createClient({
  fetchFn = fetch,
  concurrency = NETWORK.concurrency,
  timeoutMs = NETWORK.timeoutMs,
  minIntervalMs = NETWORK.minIntervalMs,
  clock = Date.now,
  limit = NETWORK.klineLimit,
  pages = NETWORK.historyPages,
} = {}) {
  const history = new Map(); // baris mentah bagi setiap simbol dan interval, menaik
  let active = 0;
  let nextStart = 0;
  const queue = [];

  async function limited(task) {
    if (active >= concurrency) await new Promise((resolve) => queue.push(resolve));
    else active++;
    try {
      const now = Date.now();
      const wait = Math.max(0, nextStart - now);
      nextStart = now + wait + minIntervalMs;
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      return await task();
    } finally {
      // slot diserahkan terus kepada penunggu seterusnya
      if (queue.length) queue.shift()();
      else active--;
    }
  }

  const get = (path, params) => limited(async () => {
    const url = `${NETWORK.baseUrl}/${path}?${new URLSearchParams(params)}`;
    const requestedAt = clock();
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Pionex HTTP ${res.status}`);
    const body = await res.json();
    if (!body?.result) throw new ApiError(`Pionex: ${body?.code ?? 'ralat tidak diketahui'}`);
    // masa pelayan Pionex; jika tiada, masa permintaan (sentiasa lebih awal daripada data)
    const asOf = Number.isFinite(body.timestamp) ? body.timestamp : requestedAt;
    return { data: body.data, asOf };
  });

  async function page(symbol, interval, endTime) {
    const params = { symbol, interval, limit };
    if (endTime !== undefined) params.endTime = endTime;
    const { data, asOf } = await get('klines', params);
    if (!Array.isArray(data?.klines)) throw new Error('Format klines Pionex tidak dijangka');
    return { rows: data.klines.toSorted((a, b) => a.time - b.time), asOf };
  }

  return {
    async tickers() {
      const { data } = await get('tickers', { type: 'PERP' });
      if (!Array.isArray(data?.tickers)) throw new Error('Format tickers Pionex tidak dijangka');
      return data.tickers;
    },
    /**
     * `{ rows, asOf }`: sehingga `limit * pages` candle menaik, dan masa halaman terkini diambil.
     * Hanya candle yang tutup pada atau sebelum `asOf` adalah muktamad. Sejarah dicache, jadi imbasan seterusnya mengambil halaman terkini sahaja.
     */
    async klines(symbol, interval) {
      const key = `${symbol}|${interval}`;
      const { rows: latest, asOf } = await page(symbol, interval);
      let older = history.get(key) ?? [];
      const connected = older.length && latest.length && older.at(-1).time >= latest[0].time;
      if (!connected) {
        older = [];
        let first = latest;
        for (let i = 1; i < pages && first.length === limit; i++) {
          ({ rows: first } = await page(symbol, interval, first[0].time - 1));
          older = [...first, ...older];
        }
      }
      // halaman terkini mengatasi salinan lama, termasuk candle yang belum tutup semasa disimpan
      const rows = latest.length ? [...older.filter((r) => r.time < latest[0].time), ...latest].slice(-limit * pages) : [];
      history.delete(key);
      history.set(key, rows);
      if (history.size > NETWORK.maxHistoryEntries) history.delete(history.keys().next().value);
      return { rows, asOf };
    },
  };
}
