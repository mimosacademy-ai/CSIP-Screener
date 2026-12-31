/**
 * Pionex perpetual-futures market data (public endpoints only, no API key).
 *
 *   BTCUSDT (canonical)  <->  BTC_USDT_PERP (Pionex)
 *
 * The klines endpoint returns at most 500 bars, newest first, including the bar
 * still in progress, and rejects an `endTime` older than its retention window
 * (about 10,000 bars per interval). That rejection means "no older data", so
 * paging stops there instead of failing the whole request.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { finite, levels, readBook, spreadPct, type MarketFlow } from "./flow";
import { createFundingPagination } from "./fundingPagination";
import { fetchJson } from "./http";
import { type Candle, type FundingRatePoint, type InstrumentInfo, type MarketProvider, type Ticker, providerError, validateCandles } from "./types";

const HOST = process.env.PIONEX_API_HOST ?? "https://api.pionex.com";
const PAGE = 500;
const RATE = 9; // the public limit is 10 requests per second per IP
const INTERVAL: Record<Timeframe, string> = { "5m": "5M", "15m": "15M", "1h": "60M", "4h": "4H", "1d": "1D" };

type Envelope<T> = { result: boolean; data?: T; code?: string; message?: string };
type RawSymbol = { symbol: string; baseCurrency: string; quoteCurrency: string; quotePrecision: number; quoteStep?: string; status: string };
type RawTicker = { symbol: string; time: number; open: string; close: string; high: string; low: string; volume: string; amount: string };
type RawKline = { time: number; open: string; close: string; high: string; low: string; volume: string };

export function toPionexSymbol(symbol: string): string {
  return symbol.endsWith("_PERP") ? symbol : `${symbol.replace(/USDT$/, "")}_USDT_PERP`;
}

export function fromPionexSymbol(symbol: string): string | null {
  const m = /^(.+)_USDT_PERP$/.exec(symbol);
  return m ? `${m[1]}USDT` : null;
}

async function call<T>(path: string, query: Record<string, string | number | undefined>): Promise<Envelope<T>> {
  return fetchJson<Envelope<T>>({ host: HOST, path, query, rateLimitPerSecond: RATE });
}

async function listInstruments(): Promise<InstrumentInfo[]> {
  const res = await call<{ symbols: RawSymbol[] }>("/api/v1/common/symbols", { type: "PERP" });
  if (!res.result || !res.data) throw providerError(`Pionex symbols: ${res.code} ${res.message}`);
  return res.data.symbols.flatMap((s) => {
    const symbol = fromPionexSymbol(s.symbol);
    if (!symbol) return [];
    const step = Number(s.quoteStep);
    return [
      {
        symbol,
        providerSymbol: s.symbol,
        baseCoin: symbol.replace(/USDT$/, ""),
        quoteCoin: "USDT",
        tickSize: step > 0 ? step : 10 ** -s.quotePrecision,
        pricePrecision: s.quotePrecision,
        status: s.status === "TRADING" ? "Trading" : s.status,
        provider: "PIONEX",
      },
    ];
  });
}

async function listTickers(): Promise<Ticker[]> {
  const res = await call<{ tickers: RawTicker[] }>("/api/v1/market/tickers", { type: "PERP" });
  if (!res.result || !res.data) throw providerError(`Pionex tickers: ${res.code} ${res.message}`);
  return res.data.tickers.flatMap((t) => {
    const symbol = fromPionexSymbol(t.symbol);
    if (!symbol) return [];
    const open = Number(t.open);
    const last = Number(t.close);
    return [
      {
        symbol,
        lastPrice: last,
        volume24h: Number(t.volume),
        turnover24h: Number(t.amount),
        priceChangePct24h: open > 0 ? ((last - open) / open) * 100 : 0,
        high24h: Number(t.high),
        low24h: Number(t.low),
        ts: t.time,
      },
    ];
  });
}

async function getKlines(args: { symbol: string; tf: Timeframe; startMs?: number; endMs?: number; limit: number }): Promise<Candle[]> {
  const step = TF_MS[args.tf];
  const bars = new Map<number, Candle>();
  let endTime = args.endMs;
  while (bars.size < args.limit) {
    const want = Math.min(PAGE, args.limit - bars.size);
    const res = await call<{ klines: RawKline[] }>("/api/v1/market/klines", {
      symbol: toPionexSymbol(args.symbol),
      interval: INTERVAL[args.tf],
      limit: want,
      endTime,
    });
    if (!res.result) {
      if (res.code === "MARKET_INVALID_TIME") break; // past the retention window
      throw providerError(`Pionex klines ${args.symbol} ${args.tf}: ${res.code} ${res.message}`);
    }
    const rows = res.data?.klines ?? [];
    const before = bars.size;
    let oldest = Infinity;
    for (const k of rows) {
      oldest = Math.min(oldest, k.time);
      const close = Number(k.close);
      const volume = Number(k.volume);
      bars.set(k.time, {
        openTimeMs: k.time,
        closeTimeMs: k.time + step - 1,
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close,
        volume,
        turnover: volume * close,
      });
    }
    if (rows.length < want || bars.size === before) break;
    if (args.startMs !== undefined && oldest <= args.startMs) break;
    endTime = oldest - 1;
  }
  const sorted = [...bars.values()]
    .filter((c) => args.startMs === undefined || c.openTimeMs >= args.startMs)
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  return validateCandles(sorted.slice(-args.limit), args.tf);
}

async function getFundingRate(symbol: string): Promise<number | null> {
  const res = await call<{ rates: Array<{ fundingRate: string }> }>("/api/v1/market/fundingRates", { symbol: toPionexSymbol(symbol), limit: 1 });
  const rate = Number(res.data?.rates[0]?.fundingRate ?? NaN);
  return Number.isFinite(rate) ? rate : null;
}

/** Pionex pages backwards with endTime; startMs is applied locally. */
async function getFundingHistory(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]> {
  const wanted = Math.max(1, Math.floor(args.limit ?? 500));
  const originalStart = args.startMs;
  const originalEnd = args.endMs ?? Date.now();
  let endTime = originalEnd;
  const pagination = createFundingPagination(wanted);
  const pageLimit = 500;
  const maxPages = Math.min(200, Math.max(20, Math.ceil(wanted / pageLimit) * 4 + 10));
  for (let page = 0; page < maxPages; page++) {
    const res = await call<{ rates: Array<{ fundingRate: string; fundingTime: number }> }>("/api/v1/market/fundingRates", {
      symbol: toPionexSymbol(args.symbol), endTime, limit: pageLimit,
    });
    if (!res.result) throw providerError(`Pionex funding history: ${res.code} ${res.message}`);
    const raw = res.data?.rates ?? [];
    if (!raw.length) break;
    const times = raw.flatMap((row) => Number.isFinite(Number(row.fundingTime)) ? [Number(row.fundingTime)] : []);
    if (!times.length) break;
    const rows = raw.flatMap((row) => {
      const rate = Number(row.fundingRate);
      const fundingTimeMs = Number(row.fundingTime);
      return Number.isFinite(rate) && Number.isFinite(fundingTimeMs) &&
        (originalStart === undefined || fundingTimeMs >= originalStart) && fundingTimeMs <= originalEnd
        ? [{ fundingTimeMs, rate }] : [];
    }).sort((a, b) => b.fundingTimeMs - a.fundingTimeMs);
    pagination.add(rows, page);
    if (pagination.stop(page, raw.length, pageLimit)) break;
    const oldest = Math.min(...times);
    if (oldest >= endTime || (originalStart !== undefined && oldest <= originalStart)) break;
    endTime = oldest - 1;
  }
  return pagination.rows();
}

type RawBook = { bids: Array<[string, string]>; asks: Array<[string, string]>; updateTime?: number };

async function listSpreads(): Promise<Map<string, number>> {
  const res = await call<{ tickers: Array<{ symbol: string; bidPrice: string; askPrice: string }> }>("/api/v1/market/bookTickers", { type: "PERP" });
  if (!res.result || !res.data) throw providerError(`Pionex book tickers: ${res.code} ${res.message}`);
  return new Map(
    res.data.tickers.flatMap((t): Array<[string, number]> => {
      const symbol = fromPionexSymbol(t.symbol);
      const spread = spreadPct(Number(t.bidPrice), Number(t.askPrice));
      return symbol && spread !== null ? [[symbol, spread]] : [];
    }),
  );
}

/** Pionex publishes no open interest, so that field stays empty. */
async function getFlow(symbol: string): Promise<MarketFlow> {
  const [book, funding] = await Promise.all([
    call<RawBook>("/api/v1/market/depth", { symbol: toPionexSymbol(symbol), limit: 100 }),
    getFundingRate(symbol).catch(() => null),
  ]);
  if (!book.result || !book.data) throw providerError(`Pionex depth ${symbol}: ${book.code} ${book.message}`);
  return {
    exchange: "PIONEX", instrument: "USDT_PERPETUAL", symbol, ...readBook(levels(book.data.bids), levels(book.data.asks)),
    fundingRate: funding, turnover24h: null, openInterestUsd: null, exchangeTimeMs: finite(book.data.updateTime), receivedAtMs: Date.now(),
  };
}

export async function probePionex(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch(`${HOST}/api/v1/market/klines?symbol=BTC_USDT_PERP&interval=1D&limit=1`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    return res.ok ? { ok: true } : { ok: false, reason: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

export const pionexProvider: MarketProvider = {
  id: "PIONEX",
  label: "Pionex Perpetual Futures",
  exchange: "PIONEX",
  reachable: true,
  listInstruments,
  listTickers,
  getKlines,
  getFundingRate,
  getFundingHistory,
  listSpreads,
  getFlow,
};
