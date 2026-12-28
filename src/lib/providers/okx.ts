/**
 * OKX V5 market-data provider (public endpoints only) — used as the automatic
 * failover when the primary Bybit endpoint is unreachable/geo-blocked.
 *
 * OKX USDT-margined linear perpetual swaps are mapped onto the canonical
 * instrument model so that the whole pipeline is provider-agnostic:
 *   BTCUSDT (canonical)  <->  BTC-USDT-SWAP (OKX instId)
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

const HOST = process.env.OKX_API_HOST ?? "https://www.okx.com";
const BAR: Record<Timeframe, string> = {
  "5m": "5m",
  "15m": "15m",
  "1h": "1H",
  "4h": "4H",
  // OKX anchors its default "1D" bar to UTC+8; `1Dutc` keeps timestamps UTC.
  "1d": process.env.OKX_DAILY_BAR ?? "1Dutc",
};
const OKX_LIMIT = 300; // /market/candles max page size

export function toOkxInstId(symbol: string): string {
  if (symbol.includes("-")) return symbol.endsWith("-SWAP") ? symbol : `${symbol}-SWAP`;
  return `${symbol.replace(/USDT$/, "")}-USDT-SWAP`;
}

export function fromOkxInstId(instId: string): string | null {
  const m = /^([A-Z0-9]+)-USDT-SWAP$/.exec(instId);
  return m ? `${m[1]}USDT` : null;
}

type InstrumentsResponse = {
  code: string;
  data: Array<{
    instId: string;
    instType: string;
    settleCcy: string;
    baseCcy: string;
    quoteCcy: string;
    ctVal: string;
    ctValCcy: string;
    tickSz: string;
    state: string;
    listTime: string;
  }>;
};

type TickersResponse = {
  code: string;
  data: Array<{
    instId: string;
    last: string;
    open24h: string;
    high24h: string;
    low24h: string;
    vol24h: string;
    volCcy24h: string;
    ts: string;
  }>;
};

type CandlesResponse = {
  code: string;
  msg?: string;
  data: string[][];
};

async function listInstruments(): Promise<InstrumentInfo[]> {
  const res = await fetchJson<InstrumentsResponse>({
    host: HOST,
    path: "/api/v5/public/instruments",
    query: { instType: "SWAP" },
    rateLimitPerSecond: 6,
  });
  if (res.code !== "0") throw new Error(`OKX instruments error: ${res.code}`);
  const out: InstrumentInfo[] = [];
  for (const it of res.data) {
    if (it.settleCcy !== "USDT") continue; // linear USDT perpetuals only
    if (it.state !== "live") continue; // exclude suspended / non-tradable
    const symbol = fromOkxInstId(it.instId);
    if (!symbol) continue;
    const tickSz = Number(it.tickSz);
    out.push({
      symbol,
      providerSymbol: it.instId,
      baseCoin: it.baseCcy,
      quoteCoin: "USDT",
      tickSize: tickSz > 0 ? tickSz : 0.0001,
      pricePrecision: (it.tickSz.split(".")[1] ?? "").length,
      status: it.state === "live" ? "Trading" : it.state,
      listedAt: it.listTime ? Number(it.listTime) : null,
      provider: "OKX",
    });
  }
  return out;
}

async function listTickers(): Promise<Ticker[]> {
  const res = await fetchJson<TickersResponse>({
    host: HOST,
    path: "/api/v5/market/tickers",
    query: { instType: "SWAP" },
    rateLimitPerSecond: 6,
  });
  if (res.code !== "0") throw new Error(`OKX tickers error: ${res.code}`);
  const out: Ticker[] = [];
  for (const t of res.data) {
    const symbol = fromOkxInstId(t.instId);
    if (!symbol) continue;
    const last = Number(t.last);
    const open = Number(t.open24h);
    const volCcy24h = Number(t.volCcy24h); // base-asset volume for linear swaps
    const turnover = Number.isFinite(last) && Number.isFinite(volCcy24h) ? last * volCcy24h : 0;
    out.push({
      symbol,
      lastPrice: last,
      volume24h: volCcy24h,
      turnover24h: turnover,
      priceChangePct24h: open > 0 ? ((last - open) / open) * 100 : 0,
      high24h: Number(t.high24h),
      low24h: Number(t.low24h),
      ts: Number(t.ts) || Date.now(),
    });
  }
  return out;
}

async function getKlines(args: {
  symbol: string;
  tf: Timeframe;
  startMs?: number;
  endMs?: number;
  limit: number;
}): Promise<Candle[]> {
  const instId = toOkxInstId(args.symbol);
  const collected: Candle[] = [];
  // OKX pages backwards using `after` (records newer than ts) / `before`.
  let after: number | undefined = args.endMs;
  for (let page = 0; page < Math.ceil(args.limit / OKX_LIMIT); page++) {
    const remaining = args.limit - collected.length;
    if (remaining <= 0) break;
    const res = await fetchJson<CandlesResponse>({
      host: HOST,
      path: "/api/v5/market/candles",
      query: { instId, bar: BAR[args.tf], limit: Math.min(remaining, OKX_LIMIT), after },
      rateLimitPerSecond: 6,
    });
    if (res.code !== "0") throw new Error(`OKX candles error: ${res.code} ${res.msg ?? ""}`);
    const rows = res.data;
    if (!rows.length) break;
    const step = TF_MS[args.tf];
    for (const r of rows) {
      const openTimeMs = Number(r[0]);
      collected.push({
        openTimeMs,
        closeTimeMs: openTimeMs + step - 1,
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
        turnover: r[6] !== undefined ? Number(r[6]) : Number(r[5]) * Number(r[4]),
      });
    }
    const oldest = Math.min(...rows.map((r) => Number(r[0])));
    if (args.startMs !== undefined && oldest <= args.startMs) break;
    after = oldest; // fetch older bars next
    if (rows.length < OKX_LIMIT) break;
  }
  const filtered = args.startMs !== undefined ? collected.filter((c) => c.openTimeMs >= args.startMs!) : collected;
  filtered.sort((a, b) => a.openTimeMs - b.openTimeMs);
  return validateCandles(filtered.slice(0, args.limit), args.tf);
}

export const okxProvider: MarketProvider = {
  id: "OKX",
  label: "OKX V5 (USDT linear perpetual swaps)",
  exchange: "OKX",
  reachable: true,
  listInstruments,
  listTickers,
  getKlines,
};
