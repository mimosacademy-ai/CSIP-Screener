/**
 * Bitget V2 USDT-margined perpetual futures (public endpoints only). Pairs have the same names as here.
 * Docs: https://www.bitget.com/api-doc/classic/contract/market
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { marketOf } from "@/lib/markets";
import { finite, type MarketFlow, readBook, spreadPct } from "./flow";
import { fetchJson } from "./http";
import { type KlineArgs, readBack } from "./paging";
import { createFundingPagination } from "./fundingPagination";
import { type Candle, type FundingRatePoint, type InstrumentInfo, type MarketProvider, providerError, type Ticker } from "./types";

const HOST = process.env.BITGET_API_HOST ?? "https://api.bitget.com";
const PRODUCT = "USDT-FUTURES";
const GRANULARITY: Record<Timeframe, string> = { "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc" };
/** One question may cover 90 days at most. */
const RANGE_MS = 90 * 86_400_000;

type RawContract = { symbol: string; baseCoin: string; quoteCoin: string; symbolType: string; symbolStatus: string; pricePlace: string; priceEndStep: string; launchTime?: string; openTime?: string; isRwa?: string };
type RawTicker = { symbol: string; lastPr: string; askPr: string; bidPr: string; high24h: string; low24h: string; ts: string; change24h: string; baseVolume: string; quoteVolume: string; fundingRate: string; holdingAmount: string };

async function call<T>(name: string, query: Record<string, string | number | undefined> = {}, opts: { retries?: number; timeoutMs?: number } = {}): Promise<T> {
  const res = await fetchJson<{ code: string; msg: string; data: T }>({ host: HOST, path: `/api/v2/mix/market/${name}`, query: { productType: PRODUCT, ...query }, rateLimitPerSecond: 10, ...opts });
  if (res.code !== "00000") throw providerError(`Bitget ${name}: ${res.code} ${res.msg}`);
  return res.data;
}

async function listInstruments(): Promise<InstrumentInfo[]> {
  return (await call<RawContract[]>("contracts"))
    .filter((c) => c.quoteCoin === "USDT" && c.symbolType === "perpetual" && c.symbolStatus === "normal")
    .map((c) => {
      const places = Number(c.pricePlace) || 0;
      const market = marketOf(c.symbol);
      return {
        symbol: c.symbol, providerSymbol: c.symbol, baseCoin: c.baseCoin, quoteCoin: "USDT", tickSize: (Number(c.priceEndStep) || 1) / 10 ** places, pricePrecision: places, status: "Trading",
        listedAt: finite(c.launchTime) ?? finite(c.openTime),
        // Bitget marks what follows shares or goods, without saying which. It is never taken for a coin.
        market: c.isRwa === "YES" && market === "crypto" ? "other" : market,
        provider: "BITGET",
      };
    });
}

/** Prices and spreads come in one answer. Asked for together, it is downloaded once. */
let asking: Promise<RawTicker[]> | null = null;
const allTickers = () => (asking ??= call<RawTicker[]>("tickers").finally(() => (asking = null)));

async function listTickers(): Promise<Ticker[]> {
  return (await allTickers()).map((t) => ({
    symbol: t.symbol, lastPrice: Number(t.lastPr), volume24h: Number(t.baseVolume), turnover24h: Number(t.quoteVolume), priceChangePct24h: Number(t.change24h) * 100,
    high24h: Number(t.high24h), low24h: Number(t.low24h), ts: Number(t.ts) || Date.now(),
  }));
}

async function listSpreads(): Promise<Map<string, number>> {
  return new Map(
    (await allTickers()).flatMap((t): Array<[string, number]> => {
      const spread = spreadPct(Number(t.bidPr), Number(t.askPr));
      return spread === null ? [] : [[t.symbol, spread]];
    }),
  );
}

/** [open time, open, high, low, close, coins, USDT] */
const candle = (r: string[], step: number): Candle => {
  const openTimeMs = Number(r[0]);
  return { openTimeMs, closeTimeMs: openTimeMs + step - 1, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]), turnover: Number(r[6]) };
};

async function getKlines(args: KlineArgs): Promise<Candle[]> {
  const step = TF_MS[args.tf];
  return readBack(
    args,
    (end) => Math.min(end === undefined ? 1000 : 200, Math.floor(RANGE_MS / step)),
    async (end, limit) => {
      const query = { symbol: args.symbol, granularity: GRANULARITY[args.tf], limit };
      // The end is rounded down to a bar, and that bar is left out.
      const rows = end === undefined ? await call<string[][]>("candles", query) : await call<string[][]>("history-candles", { ...query, endTime: (Math.floor(end / step) + 1) * step });
      return rows.map((r) => candle(r, step));
    },
  );
}

const ticker = async (symbol: string) => (await call<RawTicker[]>("ticker", { symbol }))[0];

type RawFundingHistory = { symbol?: string; fundingTime: string; fundingRate: string };

/** Bitget's numbered pages run newest-first; time bounds are applied locally. */
async function getFundingHistory(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]> {
  const wanted = Math.max(1, Math.floor(args.limit ?? 1000));
  const startMs = args.startMs;
  const endMs = args.endMs ?? Date.now();
  const pagination = createFundingPagination(wanted);
  const pageSize = 100;
  const maxPages = Math.min(200, Math.max(20, Math.ceil(wanted / pageSize) * 4 + 10));
  for (let page = 0; page < maxPages; page++) {
    const raw = await call<RawFundingHistory[]>("history-fund-rate", {
      symbol: args.symbol, pageSize, pageNo: page + 1,
    });
    if (!raw.length) break;
    const times = raw.flatMap((row) => Number.isFinite(Number(row.fundingTime)) ? [Number(row.fundingTime)] : []);
    if (!times.length) break;
    const valid: FundingRatePoint[] = [];
    for (const row of raw) {
      const fundingTimeMs = Number(row.fundingTime);
      const rate = Number(row.fundingRate);
      if (!Number.isFinite(fundingTimeMs) || !Number.isFinite(rate)) continue;
      if ((startMs !== undefined && fundingTimeMs < startMs) || fundingTimeMs > endMs) continue;
      if (row.symbol && row.symbol !== args.symbol) continue;
      valid.push({ fundingTimeMs, rate });
    }
    pagination.add(valid, page);
    if (pagination.stop(page, raw.length, pageSize)) break;
    const oldest = Math.min(...times);
    if (startMs !== undefined && oldest <= startMs) break;
  }
  return pagination.rows();
}

async function getFlow(symbol: string): Promise<MarketFlow> {
  const [book, t] = await Promise.all([call<{ asks: Array<[number, number]>; bids: Array<[number, number]>; ts: string }>("merge-depth", { symbol, limit: "max" }), ticker(symbol)]);
  const side = (rows: Array<[number, number]> | undefined) => (rows ?? []).map(([p, q]): [number, number] => [Number(p), Number(q)]).filter(([p, q]) => p > 0 && q > 0);
  return {
    exchange: "BITGET", instrument: "USDT_PERPETUAL", symbol, ...readBook(side(book.bids), side(book.asks)),
    fundingRate: finite(t?.fundingRate), turnover24h: finite(t?.quoteVolume), openInterestUsd: t ? finite(Number(t.holdingAmount) * Number(t.lastPr)) : null,
    exchangeTimeMs: finite(book.ts), receivedAtMs: Date.now(),
  };
}

/** Asks for market data itself, so a block on it is noticed. */
export async function probeBitget(): Promise<void> {
  if (!(await call<string[][]>("candles", { symbol: "BTCUSDT", granularity: "15m", limit: 1 }, { retries: 0, timeoutMs: 8000 })).length) throw providerError("no candles");
}

export const bitgetProvider: MarketProvider = {
  id: "BITGET", label: "Bitget V2 (USDT-M perpetuals)", exchange: "BITGET", reachable: true,
  listInstruments, listTickers, getKlines, getFundingHistory, listSpreads, getFlow,
  getFundingRate: async (symbol) => finite((await ticker(symbol))?.fundingRate),
};
