/**
 * Bybit V5 market-data provider (public endpoints only).
 * Docs: https://bybit-exchange.github.io/docs/v5/market/instrument
 *
 * The secondary exchange. Some regions get HTTP 403 from CloudFront; the registry
 * then moves on to the next exchange.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { finite, levels, readBook, spreadPct, type MarketFlow } from "./flow";
import { createFundingPagination } from "./fundingPagination";
import { marketOf, type ContractMarket } from "@/lib/markets";
import { fetchJson } from "./http";
import { lastClosedOpen, quantityRules, soundUtcCandle } from "./linearIntegrity";
import { decimalsIn } from "./paging";
import {
  type Candle,
  type FundingRatePoint,
  type InstrumentInfo,
  type MarketProvider,
  type Ticker,
  validateCandles,
} from "./types";

const HOST = process.env.BYBIT_API_HOST ?? "https://api.bybit.com";
const INTERVAL: Record<Timeframe, string> = {
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};

type InstrumentsResponse = {
  retCode: number;
  retMsg: string;
  result: {
    category: string;
    list: Array<{
      symbol: string;
      baseCoin: string;
      quoteCoin: string;
      contractType: string;
      status: string;
      priceFilter?: { tickSize: string };
      lotSizeFilter?: { qtyStep: string; minOrderQty: string; maxOrderQty: string; maxMktOrderQty?: string; minNotionalValue?: string };
      priceScale: string;
      launchTime?: string;
      symbolType?: string;
    }>;
    nextPageCursor?: string;
  };
};

type TickersResponse = {
  retCode: number;
  retMsg: string;
  result: {
    list: Array<{
      symbol: string;
      lastPrice: string;
      volume24h: string;
      turnover24h: string;
      price24hPcnt: string;
      highPrice24h: string;
      lowPrice24h: string;
      bid1Price?: string;
      ask1Price?: string;
      fundingRate?: string;
      openInterestValue?: string;
    }>;
  };
  time?: number;
};

type KlineResponse = {
  retCode: number;
  retMsg: string;
  result: { list: string[][] };
};

/** `innovation` marks young coins and an empty type the others. A type this does not know is never taken for a coin. */
export function bybitMarket(symbol: string, type: string | undefined): ContractMarket {
  if (type === undefined) return marketOf(symbol);
  if (type === "" || type === "innovation") return marketOf(symbol) === "commodity" ? "commodity" : "crypto";
  if (type === "stock" || type === "ETF" || type === "xstocks") return "stock";
  return type === "commodity" ? "commodity" : "other";
}

async function listInstruments(): Promise<InstrumentInfo[]> {
  const out: InstrumentInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const res = await fetchJson<InstrumentsResponse>({
      host: HOST,
      path: "/v5/market/instruments-info",
      query: { category: "linear", limit: 1000, cursor },
      rateLimitPerSecond: 8,
    });
    if (res.retCode !== 0) throw new Error(`Bybit instruments-info error: ${res.retMsg}`);
    for (const it of res.result.list) {
      if (it.contractType !== "LinearPerpetual") continue;
      if (it.quoteCoin !== "USDT") continue;
      if (it.status !== "Trading") continue;
      const tick = it.priceFilter?.tickSize;
      const lot = it.lotSizeFilter;
      if (!tick || !(Number(tick) > 0) || !Number.isFinite(Number(tick))) continue;
      out.push({
        symbol: it.symbol,
        providerSymbol: it.symbol,
        baseCoin: it.baseCoin,
        quoteCoin: it.quoteCoin,
        tickSize: Number(tick),
        quantityRules: quantityRules(lot?.qtyStep, lot?.minOrderQty, lot?.maxMktOrderQty, lot?.minNotionalValue),
        pricePrecision: decimalsIn(tick),
        status: it.status,
        listedAt: it.launchTime ? Number(it.launchTime) : null,
        market: bybitMarket(it.symbol, it.symbolType),
        provider: "BYBIT",
      });
    }
    cursor = res.result.nextPageCursor || undefined;
    if (!cursor) break;
  }
  return out;
}

async function listTickers(): Promise<Ticker[]> {
  const res = await allTickers();
  const ts = Number(res.time);
  return res.result.list.map((t) => ({
    symbol: t.symbol,
    lastPrice: Number(t.lastPrice),
    volume24h: Number(t.volume24h),
    turnover24h: Number(t.turnover24h),
    priceChangePct24h: Number(t.price24hPcnt) * 100,
    high24h: Number(t.highPrice24h),
    low24h: Number(t.lowPrice24h),
    ts,
  }));
}

async function getKlines(args: {
  symbol: string;
  tf: Timeframe;
  startMs?: number;
  endMs?: number;
  limit: number;
}): Promise<Candle[]> {
  // At most 1000 bars per request; longer ranges are read page by page, forwards from
  // a given start or backwards from the end.
  if (args.limit > 1000) {
    const step = TF_MS[args.tf];
    const all: Candle[] = [];
    let left = args.limit;
    let start = args.startMs;
    let end = args.endMs ?? Date.now();
    while (left > 0) {
      const want = Math.min(1000, left);
      const page = await getKlines({ ...args, limit: want, startMs: start, endMs: start === undefined ? end : args.endMs });
      if (!page.length) break;
      if (start === undefined) {
        all.unshift(...page);
        end = page[0].openTimeMs - 1;
      } else {
        all.push(...page);
        start = page[page.length - 1].openTimeMs + step;
        if (start > (args.endMs ?? Date.now())) break;
      }
      left -= page.length;
      if (page.length < want) break;
    }
    return validateCandles(all, args.tf);
  }
  const limit = args.limit;
  const end = Math.min(args.endMs ?? Infinity, lastClosedOpen(args.tf, Date.now()));
  if (args.startMs !== undefined && args.startMs > end) return [];
  const res = await fetchJson<KlineResponse>({
    host: HOST,
    path: "/v5/market/kline",
    query: {
      category: "linear",
      symbol: args.symbol,
      interval: INTERVAL[args.tf],
      start: args.startMs,
      end,
      limit,
    },
    rateLimitPerSecond: 8,
  });
  if (res.retCode !== 0) throw new Error(`Bybit kline error: ${res.retMsg}`);
  const step = TF_MS[args.tf];
  // Bybit returns newest-first: [start, open, high, low, close, volume, turnover]
  const raw: Candle[] = res.result.list
    .map((r) => {
      const openTimeMs = Number(r[0]);
      return {
        openTimeMs,
        closeTimeMs: openTimeMs + step - 1,
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
        turnover: Number(r[6]),
      };
    })
    .reverse();
  const valid = raw.filter((c) => soundUtcCandle(c, args.tf) && c.openTimeMs <= end && c.openTimeMs >= (args.startMs ?? 0));
  return [...new Map(valid.map((c) => [c.openTimeMs, c])).values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
}

async function tickers(symbol?: string): Promise<TickersResponse> {
  const res = await fetchJson<TickersResponse>({ host: HOST, path: "/v5/market/tickers", query: { category: "linear", symbol }, rateLimitPerSecond: 8 });
  if (res.retCode !== 0) throw new Error(`Bybit tickers error: ${res.retMsg}`);
  return res;
}

/** Prices and spreads come in one answer. Asked for together, it is downloaded once. */
let asking: Promise<TickersResponse> | null = null;
const allTickers = () => (asking ??= tickers().finally(() => (asking = null)));

async function listSpreads(): Promise<Map<string, number>> {
  const { result } = await allTickers();
  return new Map(
    result.list.flatMap((t): Array<[string, number]> => {
      const spread = spreadPct(Number(t.bid1Price), Number(t.ask1Price));
      return spread === null ? [] : [[t.symbol, spread]];
    }),
  );
}

async function getFundingRate(symbol: string): Promise<number | null> {
  return finite((await tickers(symbol)).result.list[0]?.fundingRate);
}

/** Bybit pages newest-first and rejects startTime without endTime. */
async function getFundingHistory(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]> {
  const wanted = Math.max(1, Math.floor(args.limit ?? 200));
  const startMs = args.startMs;
  const originalEnd = args.endMs ?? Date.now();
  let endMs = originalEnd;
  const pagination = createFundingPagination(wanted);
  const pageLimit = 200;
  const maxPages = Math.min(200, Math.max(20, Math.ceil(wanted / pageLimit) * 4 + 10));
  // Bybit pages newest-first. Continue on raw page progress, not on the number
  // of unique rows: a duplicate-only page still advances the endTime cursor.
  for (let page = 0; page < maxPages; page++) {
    const res = await fetchJson<{ retCode: number; retMsg: string; result: { list: Array<{ fundingRate: string; fundingRateTimestamp: string }> } }>({
      host: HOST,
      path: "/v5/market/funding/history",
      query: { category: "linear", symbol: args.symbol, startTime: startMs, endTime: endMs, limit: pageLimit },
      rateLimitPerSecond: 8,
    });
    if (res.retCode !== 0) throw new Error(`Bybit funding history error: ${res.retMsg}`);
    const raw = res.result.list;
    if (!raw.length) break;
    const times = raw.flatMap((row) => Number.isFinite(Number(row.fundingRateTimestamp)) ? [Number(row.fundingRateTimestamp)] : []);
    if (!times.length) break;
    const rows = raw.flatMap((row) => {
      const rate = Number(row.fundingRate);
      const fundingTimeMs = Number(row.fundingRateTimestamp);
      return Number.isFinite(rate) && Number.isFinite(fundingTimeMs) &&
        (startMs === undefined || fundingTimeMs >= startMs) && fundingTimeMs <= originalEnd
        ? [{ fundingTimeMs, rate }] : [];
    }).sort((a, b) => b.fundingTimeMs - a.fundingTimeMs);
    pagination.add(rows, page);
    if (pagination.stop(page, raw.length, pageLimit)) break;
    const oldest = Math.min(...times);
    if ((startMs !== undefined && oldest <= startMs) || oldest >= endMs) break;
    endMs = oldest - 1;
  }
  return pagination.rows();
}

async function getFlow(symbol: string): Promise<MarketFlow> {
  const [book, ticker] = await Promise.all([
    fetchJson<{ retCode: number; retMsg: string; result: { b: Array<[string, string]>; a: Array<[string, string]>; ts: number } }>({
      host: HOST, path: "/v5/market/orderbook", query: { category: "linear", symbol, limit: 200 }, rateLimitPerSecond: 8,
    }),
    tickers(symbol),
  ]);
  if (book.retCode !== 0) throw new Error(`Bybit orderbook error: ${book.retMsg}`);
  const t = ticker.result.list.find((r) => r.symbol === symbol);
  return {
    exchange: "BYBIT", instrument: "USDT_PERPETUAL", symbol, ...readBook(levels(book.result.b), levels(book.result.a)),
    fundingRate: finite(t?.fundingRate), turnover24h: finite(t?.turnover24h), openInterestUsd: finite(t?.openInterestValue),
    exchangeTimeMs: finite(book.result.ts), fundingObservationMs: t ? finite(ticker.time) : null, receivedAtMs: Date.now(),
  };
}

export const bybitProvider: MarketProvider = {
  id: "BYBIT",
  label: "Bybit V5 (USDT linear perpetuals)",
  exchange: "BYBIT",
  reachable: true,
  listInstruments,
  listTickers,
  getKlines,
  getFundingRate,
  getFundingHistory,
  listSpreads,
  getFlow,
};

/** Asks with a data endpoint, so a block on market data is noticed. Never cached here: the registry decides how often. */
export async function probeBybit(): Promise<boolean> {
  try {
    const res = await fetchJson<KlineResponse>({
      host: HOST, path: "/v5/market/kline", query: { category: "linear", symbol: "BTCUSDT", interval: "15", limit: 1 }, rateLimitPerSecond: 8, retries: 0, timeoutMs: 8000,
    });
    return res.retCode === 0;
  } catch {
    return false;
  }
}
