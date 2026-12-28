/**
 * Bybit V5 market-data provider (public endpoints only).
 * Docs: https://bybit-exchange.github.io/docs/v5/market/instrument
 *
 * NOTE: this provider is the configured PRIMARY. In sandboxes/regions where
 * api.bybit.com is geo-blocked (CloudFront 403) the provider registry fails
 * over to the OKX provider, which exposes the same canonical data model.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { fetchJson } from "./http";
import {
  type Candle,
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
      tickSize: string;
      priceScale: string;
      launchTime?: string;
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
    }>;
  };
};

type KlineResponse = {
  retCode: number;
  retMsg: string;
  result: { list: string[][] };
};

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
      out.push({
        symbol: it.symbol,
        providerSymbol: it.symbol,
        baseCoin: it.baseCoin,
        quoteCoin: it.quoteCoin,
        tickSize: Number(it.tickSize),
        pricePrecision: Number(it.priceScale) || 4,
        status: it.status,
        listedAt: it.launchTime ? Number(it.launchTime) : null,
        provider: "BYBIT",
      });
    }
    cursor = res.result.nextPageCursor || undefined;
    if (!cursor) break;
  }
  return out;
}

async function listTickers(): Promise<Ticker[]> {
  const res = await fetchJson<TickersResponse>({
    host: HOST,
    path: "/v5/market/tickers",
    query: { category: "linear" },
    rateLimitPerSecond: 8,
  });
  if (res.retCode !== 0) throw new Error(`Bybit tickers error: ${res.retMsg}`);
  const ts = Date.now();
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
  const limit = Math.min(args.limit, 1000);
  const res = await fetchJson<KlineResponse>({
    host: HOST,
    path: "/v5/market/kline",
    query: {
      category: "linear",
      symbol: args.symbol,
      interval: INTERVAL[args.tf],
      start: args.startMs,
      end: args.endMs,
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
        turnover: r[6] !== undefined ? Number(r[6]) : Number(r[5]) * Number(r[4]),
      };
    })
    .reverse();
  return validateCandles(raw, args.tf);
}

export const bybitProvider: MarketProvider = {
  id: "BYBIT",
  label: "Bybit V5 (USDT linear perpetuals)",
  exchange: "BYBIT",
  reachable: true,
  listInstruments,
  listTickers,
  getKlines,
};

let reachableFlag: boolean | undefined;
export async function probeBybit(): Promise<boolean> {
  if (reachableFlag !== undefined) return reachableFlag;
  try {
    const res = await fetchJson<{ retCode: number; timeSecond?: string }>({
      host: HOST,
      path: "/v5/market/time",
      rateLimitPerSecond: 8,
      retries: 0,
      timeoutMs: 8000,
    });
    reachableFlag = res.retCode === 0;
  } catch {
    reachableFlag = false;
  }
  return reachableFlag;
}
