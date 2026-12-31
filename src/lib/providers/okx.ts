/**
 * OKX V5 USDT-margined perpetual swaps (public endpoints only).
 *
 *   BTCUSDT (canonical)  <->  BTC-USDT-SWAP (OKX)
 *
 * Sizes in the order book are counted in contracts, not in coins.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { type ContractMarket, marketOf } from "@/lib/markets";
import { finite, type MarketFlow, readBook, spreadPct } from "./flow";
import { fetchJson } from "./http";
import { decimalsIn, type KlineArgs, readBack } from "./paging";
import { createFundingPagination } from "./fundingPagination";
import { type Candle, type FundingRatePoint, type InstrumentInfo, type MarketProvider, providerError, type Ticker } from "./types";

const HOST = process.env.OKX_API_HOST ?? "https://www.okx.com";
// Daily bars open at midnight in UTC+8 unless the UTC ones are asked for.
const BAR: Record<Timeframe, string> = { "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc" };
/** The newest 1,440 bars come from one address, older ones from another with smaller pages. */
const RECENT_BARS = 1400;

type Envelope<T> = { code: string; msg?: string; data: T[] };
type RawInstrument = { instId: string; settleCcy: string; ctVal: string; ctMult?: string; tickSz: string; state: string; listTime?: string; instCategory?: string };
type RawTicker = { instId: string; last: string; open24h: string; high24h: string; low24h: string; volCcy24h: string; bidPx?: string; askPx?: string; ts: string };

export const toOkxInstId = (symbol: string) => `${symbol.replace(/USDT$/, "")}-USDT-SWAP`;
export function fromOkxInstId(instId: string): string | null {
  const m = /^([^-]+)-USDT-SWAP$/.exec(instId);
  return m ? `${m[1]}USDT` : null;
}

async function call<T>(path: string, query: Record<string, string | number | undefined>, opts: { retries?: number; timeoutMs?: number } = {}): Promise<T[]> {
  const res = await fetchJson<Envelope<T>>({ host: HOST, path, query, rateLimitPerSecond: 8, ...opts });
  if (res.code !== "0") throw providerError(`OKX ${path}: ${res.code} ${res.msg ?? ""}`);
  return res.data;
}

/** A category this does not know is never taken for a coin. */
function market(symbol: string, category: string | undefined): ContractMarket {
  if (!category || category === "1") return marketOf(symbol);
  return category === "3" ? "stock" : category === "4" ? "commodity" : "other";
}

const contractSize = new Map<string, number>();

async function listInstruments(): Promise<InstrumentInfo[]> {
  const rows = await call<RawInstrument>("/api/v5/public/instruments", { instType: "SWAP" });
  return rows.flatMap((it) => {
    const symbol = fromOkxInstId(it.instId);
    if (!symbol || it.settleCcy !== "USDT" || it.state !== "live") return [];
    contractSize.set(symbol, Number(it.ctVal) * (Number(it.ctMult) || 1));
    return [{
      symbol, providerSymbol: it.instId, baseCoin: symbol.replace(/USDT$/, ""), quoteCoin: "USDT", tickSize: Number(it.tickSz), pricePrecision: decimalsIn(it.tickSz),
      status: "Trading", listedAt: finite(it.listTime), market: market(symbol, it.instCategory), provider: "OKX",
    }];
  });
}

/** Prices and spreads come in one answer. Asked for together, it is downloaded once. */
let asking: Promise<RawTicker[]> | null = null;
const allTickers = () => (asking ??= call<RawTicker>("/api/v5/market/tickers", { instType: "SWAP" }).finally(() => (asking = null)));

async function listTickers(): Promise<Ticker[]> {
  return (await allTickers()).flatMap((t) => {
    const symbol = fromOkxInstId(t.instId);
    if (!symbol) return [];
    const [last, open, volume] = [Number(t.last), Number(t.open24h), Number(t.volCcy24h)];
    return [{
      symbol, lastPrice: last, volume24h: volume, turnover24h: last * volume || 0, priceChangePct24h: open > 0 ? ((last - open) / open) * 100 : 0,
      high24h: Number(t.high24h), low24h: Number(t.low24h), ts: Number(t.ts) || Date.now(),
    }];
  });
}

async function listSpreads(): Promise<Map<string, number>> {
  return new Map(
    (await allTickers()).flatMap((t): Array<[string, number]> => {
      const symbol = fromOkxInstId(t.instId);
      const spread = spreadPct(Number(t.bidPx), Number(t.askPx));
      return symbol && spread !== null ? [[symbol, spread]] : [];
    }),
  );
}

/** [open time, open, high, low, close, contracts, coins, USDT, closed] */
const candle = (r: string[], step: number): Candle => {
  const openTimeMs = Number(r[0]);
  return { openTimeMs, closeTimeMs: openTimeMs + step - 1, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[6]), turnover: Number(r[7]) };
};

async function getKlines(args: KlineArgs): Promise<Candle[]> {
  const step = TF_MS[args.tf];
  const recent = (end: number | undefined) => end === undefined || (Date.now() - end) / step < RECENT_BARS - 300;
  return readBack(
    args,
    (end) => (recent(end) ? 300 : 100),
    async (end, limit) => {
      // `after` returns what is older than the given time.
      const rows = await call<string[]>(recent(end) ? "/api/v5/market/candles" : "/api/v5/market/history-candles", { instId: toOkxInstId(args.symbol), bar: BAR[args.tf], limit, after: end === undefined ? undefined : end + 1 });
      return rows.map((r) => candle(r, step));
    },
  );
}

async function getFundingRate(symbol: string): Promise<number | null> {
  const row = (await call<{
    fundingRate?: string;
    realizedRate?: string;
    settFundingRate?: string;
    settState?: string;
  }>("/api/v5/public/funding-rate", { instId: toOkxInstId(symbol) }))[0];
  // `fundingRate` is the current/predicted rate. Only an explicitly realized
  // or settled value is suitable for historical/paper cost accounting.
  return finite(row?.settState === "settled" ? row.settFundingRate ?? row.realizedRate : row?.realizedRate);
}

type RawFundingHistory = { fundingTime: string; realizedRate?: string };

/**
 * OKX returns newest-first history and `after` is an exclusive older-than
 * cursor. `realizedRate`, not the predicted `fundingRate`, is the settled cost.
 */
async function getFundingHistory(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]> {
  const wanted = Math.max(1, Math.floor(args.limit ?? 1000));
  const startMs = args.startMs;
  const endMs = args.endMs ?? Date.now();
  const pagination = createFundingPagination(wanted);
  const pageLimit = 400;
  const maxPages = Math.min(200, Math.max(20, Math.ceil(wanted / pageLimit) * 4 + 10));
  // OKX's after parameter excludes the requested timestamp. +1 includes an
  // settlement exactly at endMs; subsequent pages use the oldest time itself.
  let after = Math.floor(endMs) + 1;
  for (let page = 0; page < maxPages; page++) {
    const raw = await call<RawFundingHistory>("/api/v5/public/funding-rate-history", {
      instId: toOkxInstId(args.symbol), after, limit: pageLimit,
    });
    if (!raw.length) break;
    const times = raw.flatMap((row) => Number.isFinite(Number(row.fundingTime)) ? [Number(row.fundingTime)] : []);
    if (!times.length) break;
    const valid: FundingRatePoint[] = [];
    for (const row of raw) {
      const fundingTimeMs = Number(row.fundingTime);
      const rate = Number(row.realizedRate);
      if (!Number.isFinite(fundingTimeMs) || !Number.isFinite(rate)) continue;
      if ((startMs !== undefined && fundingTimeMs < startMs) || fundingTimeMs > endMs) continue;
      valid.push({ fundingTimeMs, rate });
    }
    pagination.add(valid, page);
    // A full page can end at the requested distinct-row limit. Keep reading
    // until the boundary is passed so a conflicting duplicate is not lost.
    if (pagination.stop(page, raw.length, pageLimit)) break;
    const oldest = Math.min(...times);
    if ((startMs !== undefined && oldest <= startMs) || oldest >= after) break;
    after = oldest;
  }
  return pagination.rows();
}

async function getFlow(symbol: string): Promise<MarketFlow> {
  const instId = toOkxInstId(symbol);
  if (!contractSize.has(symbol)) await listInstruments();
  const size = contractSize.get(symbol);
  if (!size) throw providerError(`OKX does not list ${symbol}`);
  const [books, tickers, funding, interest] = await Promise.all([
    call<{ bids: string[][]; asks: string[][]; ts: string }>("/api/v5/market/books", { instId, sz: 400 }),
    call<RawTicker>("/api/v5/market/ticker", { instId }),
    getFundingRate(symbol).catch(() => null),
    call<{ oiUsd?: string }>("/api/v5/public/open-interest", { instType: "SWAP", instId }).catch(() => []),
  ]);
  const side = (rows: string[][] | undefined) => (rows ?? []).map(([p, q]): [number, number] => [Number(p), Number(q) * size]).filter(([p, q]) => p > 0 && q > 0);
  const t = tickers[0];
  return {
    exchange: "OKX", instrument: "USDT_PERPETUAL", symbol, ...readBook(side(books[0]?.bids), side(books[0]?.asks)),
    fundingRate: funding, turnover24h: t ? finite(Number(t.last) * Number(t.volCcy24h)) : null, openInterestUsd: finite(interest[0]?.oiUsd),
    exchangeTimeMs: finite(books[0]?.ts), receivedAtMs: Date.now(),
  };
}

/** Asks for market data itself, so a block on it is noticed. */
export async function probeOkx(): Promise<void> {
  if (!(await call("/api/v5/market/candles", { instId: "BTC-USDT-SWAP", bar: "15m", limit: 1 }, { retries: 0, timeoutMs: 8000 })).length) throw providerError("no candles");
}

export const okxProvider: MarketProvider = {
  id: "OKX", label: "OKX V5 (USDT linear perpetual swaps)", exchange: "OKX", reachable: true,
  listInstruments, listTickers, getKlines, getFundingRate, getFundingHistory, listSpreads, getFlow,
};
