/**
 * Binance USD-M (USDT-margined) perpetual futures provider — PRIMARY datasource.
 *
 * Two access paths, chosen automatically by the health probe:
 *
 *  mode "REST"   (fully preferred)
 *    - https://fapi.binance.com/fapi/v1/exchangeInfo   -> tradable USDT perpetuals
 *    - https://fapi.binance.com/fapi/v1/ticker/24hr    -> 24h turnover ranking
 *    - https://fapi.binance.com/fapi/v1/klines         -> OHLCV (limit 1000, paging)
 *
 *  mode "VISION" (degraded fallback used when fapi REST is geo-blocked / unreachable)
 *    - Symbols: S3 listing of data.binance.vision `data/futures/um/daily/klines/`
 *      (this is the actual set of Binance USD-M futures symbols, straight from the
 *       exchange's own public data archive).
 *    - OHLCV:  data.binance.vision `data/futures/um/{daily,monthly}/klines/<SYM>/<TF>/`
 *      ZIP archives (real Binance USD-M futures candles, including quote volume).
 *    - 24h turnover ranking proxy: Binance 24h *spot* quote volume from
 *      data-api.binance.vision. This is used ONLY to rank the futures universe when
 *      /fapi/v1/ticker/24hr cannot be reached, and is always labelled
 *      `BINANCE_SPOT_TURNOVER_PROXY` in the API response and UI.
 *
 * NEVER mixes spot and futures data: every candle produced here is a Binance
 * USD-M futures candle. Spot data is used only for turnover ranking, and the
 * provider reports `turnoverSource` so the UI can disclose it.
 */
import { TF_MS, type Timeframe } from "@/lib/config";
import { finite, levels, readBook, spreadPct, type MarketFlow } from "./flow";
import { createFundingPagination } from "./fundingPagination";
import { marketOf, type ContractMarket } from "@/lib/markets";
import { fetchJson, isPaused, pausedUntil, RateLimitedError, sleep } from "./http";
import { getGovernedHook } from "./v3Governor";
import { lastClosedOpen, quantityRules, soundUtcCandle } from "./linearIntegrity";
import { parseKlineCsv, readZip, type CsvRow } from "./zip";
import {
  type Candle,
  type FundingRatePoint,
  type InstrumentInfo,
  type MarketProvider,
  type Ticker,
  validateCandles,
} from "./types";

/**
 * Official Binance USD-M futures REST API hosts, tried in order.
 * `fapi.binance.com` is the canonical host; `www.binance.com/fapi` serves the
 * same official API and is reachable from some networks where the canonical
 * host is geo-restricted. Vision archives are the final fallback for history.
 */
/**
 * Bare ORIGINS that serve the official Binance USD-M futures REST API under the
 * /fapi/v1 path prefix. `fapi.binance.com` is canonical; `www.binance.com` serves
 * the same official API and is reachable from networks where the canonical host is
 * geo-restricted. Paths are joined as `<origin>/fapi/v1/<endpoint>`.
 */
const FAPI_HOSTS: string[] = (process.env.BINANCE_FAPI_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim())
  .filter(Boolean);

if (FAPI_HOSTS.length === 0) FAPI_HOSTS.push("https://fapi.binance.com", "https://www.binance.com");
const FAPI = FAPI_HOSTS[0];
const LIMIT = "Binance futures";
/** Binance's own hosts count against one limit. A relay set in BINANCE_FAPI_HOSTS has its own address, and so its own limit. */
export function limitGroupOf(host: string): string {
  const name = new URL(host).hostname;
  return name === "binance.com" || name.endsWith(".binance.com") ? LIMIT : `${LIMIT} through ${name}`;
}
const VISION = process.env.BINANCE_VISION_HOST ?? "https://data.binance.vision";
const SPOT = process.env.BINANCE_SPOT_HOST ?? "https://data-api.binance.vision";

export const BINANCE_INTERVAL: Record<Timeframe, string> = {
  "5m": "5m",
  "15m": "15m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1d",
};

export type BinanceHealth = {
  restFapi: "UP" | "DOWN";
  vision: "UP" | "DOWN";
  spotDataApi: "UP" | "DOWN";
  websocket: "UP" | "DOWN" | "UNKNOWN";
  mode: "REST" | "VISION" | "DISCONNECTED";
  reason?: string;
  checkedAt: number;
};

// One record for every bundle Next.js loads this module into.
const globalForBinance = globalThis as typeof globalThis & { __binanceHealth?: BinanceHealth; __binanceProbe?: Promise<BinanceHealth> };
const health: BinanceHealth = (globalForBinance.__binanceHealth ??= {
  restFapi: "DOWN",
  vision: "DOWN",
  spotDataApi: "DOWN",
  websocket: "UNKNOWN",
  mode: "DISCONNECTED",
  checkedAt: 0,
});

/** Binance asked for a pause that is too long to wait out. */
export const binancePaused = () => FAPI_HOSTS.every((h) => isPaused(limitGroupOf(h)));
/** When the first host may be asked again; null when one may be asked now. */
export const binanceRetryAt = (): number | null => (binancePaused() ? Math.min(...FAPI_HOSTS.map((h) => pausedUntil(limitGroupOf(h)) ?? 0)) : null);

let restFapiHost: string = FAPI_HOSTS[0];
export function binanceRestHost(): string {
  return restFapiHost;
}
const PROBE_TTL = 60_000;
/** The archive and the spot host only matter while REST is down, and need no check every minute. */
const ARCHIVE_TTL = 10 * 60_000;
let archiveCheckedAt = 0;

export async function probeBinance(force = false): Promise<BinanceHealth> {
  const outdated = health.restFapi === "UP" && binancePaused();
  if (!force && !outdated && health.checkedAt && Date.now() - health.checkedAt < PROBE_TTL) return health;
  globalForBinance.__binanceProbe ??= (async () => {
    const h: BinanceHealth = { ...health, checkedAt: Date.now(), reason: undefined };
    // Probe with an actual DATA endpoint (not /time): some networks allow the
    // lightweight time endpoint while blocking the market-data paths.
    for (const host of FAPI_HOSTS) {
      try {
        await fetchJson<Array<unknown>>({
          host,
          limitGroup: limitGroupOf(host),
          path: "/fapi/v1/klines",
          query: { symbol: "BTCUSDT", interval: "15m", limit: 1 },
          rateLimitPerSecond: 4,
          retries: 0,
          timeoutMs: 8000,
        });
        h.restFapi = "UP";
        restFapiHost = host;
        h.reason = undefined;
        break;
      } catch (err) {
        h.restFapi = "DOWN";
        const code = ((err as Error).cause as { code?: string } | undefined)?.code; // ENOTFOUND, ECONNRESET and the like
        h.reason ??= `${host}: ${code ? `${code}, ` : ""}${(err as Error).message.replace(/\s+/g, " ").slice(0, 220)}`;
      }
    }
    if (h.restFapi === "DOWN" && Date.now() - archiveCheckedAt > ARCHIVE_TTL) {
      archiveCheckedAt = Date.now();
      try {
        await fetch(`${VISION}/data/futures/um/daily/klines/BTCUSDT/1d/BTCUSDT-1d-2024-01-01.zip`, {
          method: "GET",
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
        });
        h.vision = "UP";
      } catch {
        h.vision = "DOWN";
      }
      try {
        await fetch(`${SPOT}/api/v3/time`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
        h.spotDataApi = "UP";
      } catch {
        h.spotDataApi = "DOWN";
      }
    }
    h.mode = h.restFapi === "UP" ? "REST" : h.vision === "UP" ? "VISION" : "DISCONNECTED";
    Object.assign(health, h);
    return health;
  })().finally(() => {
    globalForBinance.__binanceProbe = undefined;
  });
  return globalForBinance.__binanceProbe;
}

export function setBinanceWsHealth(state: "UP" | "DOWN" | "UNKNOWN") {
  health.websocket = state; // says nothing about REST, so the time of the last probe stays
}

export function getBinanceHealth(): BinanceHealth {
  return health;
}

// ---------------------------------------------------------------------------
// REST mode helpers
// ---------------------------------------------------------------------------

type ExchangeInfo = {
  symbols: Array<{
    symbol: string;
    pair: string;
    baseAsset: string;
    quoteAsset: string;
    status: string;
    contractType: string;
    underlyingType?: string;
    pricePrecision: number;
    filters: Array<{ filterType: string; tickSize?: string; stepSize?: string; minQty?: string; maxQty?: string; notional?: string }>;
    onboardDate?: number;
  }>;
};

type RestTicker = {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  volume: string;
  quoteVolume: string;
  highPrice: string;
  lowPrice: string;
  closeTime: number;
};

type RestKlines = Array<[number, string, string, string, string, string, number, string, number, string, string, string]>;

/**
 * Host-rotating Binance REST request.
 *
 * The Binance geo-gate is intermittent: the same request can return 451 from one
 * host and 200 from another seconds later. Every REST call therefore tries all
 * known hosts in order before failing, which is what makes the integration
 * reliable in restricted networks.
 */
let lastGoodHost: string | null = null;

async function fapiFetch<T>(path: string, query: Record<string, string | number | undefined>, rateLimitPerSecond = 6): Promise<T> {
  // Under V3 governance the governed layer owns bounded retries and cooldowns;
  // host rotation would be a second retry owner and can amplify 418/429 bans.
  const order = getGovernedHook() ? [lastGoodHost ?? FAPI_HOSTS[0]]
    : lastGoodHost
      ? [lastGoodHost, ...FAPI_HOSTS.filter((h) => h !== lastGoodHost)]
      : [...FAPI_HOSTS];
  let lastErr: unknown;
  for (const host of order) {
    try {
      const res = await fetchJson<T>({ host, limitGroup: limitGroupOf(host), path, query, rateLimitPerSecond, retries: 2, timeoutMs: 15_000 });
      lastGoodHost = host;
      restFapiHost = host;
      return res;
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      // 451/403/5xx/timeout/limit -> try the next host; other errors are real failures.
      // A host under the same limit refuses without sending anything.
      const rotate = err instanceof RateLimitedError || status === 451 || status === 403 || status === undefined || status >= 500;
      if (!rotate) throw err;
    }
  }
  throw lastErr ?? new Error("all Binance REST hosts failed");
}

/** COIN, and INDEX for baskets of coins, are crypto. A type this does not know is never taken for a coin. */
export function binanceMarket(symbol: string, type: string | undefined): ContractMarket {
  if (type === undefined) return marketOf(symbol);
  if (type === "COIN" || type === "INDEX") return marketOf(symbol) === "commodity" ? "commodity" : "crypto";
  if (/EQUITY|STOCK|ETF/.test(type)) return "stock";
  return /COMMODITY|METAL/.test(type) ? "commodity" : "other";
}

async function restInstruments(): Promise<InstrumentInfo[]> {
  const info = await fapiFetch<ExchangeInfo>("/fapi/v1/exchangeInfo", {}, 4);
  const out: InstrumentInfo[] = [];
  for (const s of info.symbols) {
    if (s.contractType !== "PERPETUAL") continue;
    if (s.quoteAsset !== "USDT") continue;
    if (s.status !== "TRADING") continue;
    const tick = Number(s.filters.find((f) => f.filterType === "PRICE_FILTER")?.tickSize);
    const lot = s.filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
    const minNotional = s.filters.find((f) => f.filterType === "MIN_NOTIONAL")?.notional;
    if (!Number.isFinite(tick) || tick <= 0) continue;
    out.push({
      symbol: s.symbol,
      providerSymbol: s.symbol,
      baseCoin: s.baseAsset,
      quoteCoin: s.quoteAsset,
      tickSize: tick,
      quantityRules: quantityRules(lot?.stepSize, lot?.minQty, lot?.maxQty, minNotional),
      pricePrecision: s.pricePrecision ?? 4,
      status: s.status === "TRADING" ? "Trading" : s.status,
      listedAt: s.onboardDate ?? null,
      market: binanceMarket(s.symbol, s.underlyingType),
      provider: "BINANCE",
    });
  }
  return out;
}

export type RestPrice = { symbol: string; price: number; time: number };

/** All-symbols latest price snapshot (/fapi/v1/ticker/price, request weight 2). */
export async function restPrices(): Promise<RestPrice[]> {
  const rows = await fapiFetch<Array<{ symbol: string; price: string; time: number }>>("/fapi/v1/ticker/price", {}, 6);
  return rows
    .map((r) => ({ symbol: r.symbol, price: Number(r.price), time: Number(r.time) }))
    .filter((r) => Number.isFinite(r.price) && r.price > 0);
}

async function restTickers(): Promise<Ticker[]> {
  const rows = await fapiFetch<RestTicker[]>("/fapi/v1/ticker/24hr", {}, 4);
  const ts = Date.now();
  return rows.map((r) => ({
    symbol: r.symbol,
    lastPrice: Number(r.lastPrice),
    volume24h: Number(r.volume),
    turnover24h: Number(r.quoteVolume),
    priceChangePct24h: Number(r.priceChangePercent),
    high24h: Number(r.highPrice),
    low24h: Number(r.lowPrice),
    ts,
  }));
}

async function restKlines(args: { symbol: string; tf: Timeframe; startMs?: number; endMs?: number; limit: number }): Promise<Candle[]> {
  const out: Candle[] = [];
  let startTime = args.startMs;
  let guard = 0;
  const step = TF_MS[args.tf];
  const endTime = Math.min(args.endMs ?? Infinity, lastClosedOpen(args.tf, Date.now()));
  while (out.length < args.limit && guard < 10 && (startTime === undefined || startTime <= endTime)) {
    guard++;
    // Weighs more the more candles are asked for, so the pace alone does not keep it
    // under the limit; fetchJson watches the weight Binance reports.
    const rows = await fapiFetch<RestKlines>("/fapi/v1/klines", {
      symbol: args.symbol,
      interval: BINANCE_INTERVAL[args.tf],
      startTime,
      endTime,
      limit: Math.min(1000, args.limit - out.length),
    }, 12);
    if (!rows.length) break;
    for (const r of rows) {
      const openTimeMs = Number(r[0]);
      out.push({
        openTimeMs,
        closeTimeMs: Number(r[6]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
        turnover: Number(r[7]),
      });
    }
    const last = Number(rows[rows.length - 1][0]);
    if (rows.length < 1000) break;
    startTime = last + step;
    await sleep(15);
  }
  // In-progress candles are never returned: only CLOSED candles may feed analysis.
  return validateCandles(out.filter((c) => soundUtcCandle(c, args.tf) && c.openTimeMs <= endTime && c.openTimeMs >= (args.startMs ?? 0)), args.tf).slice(0, args.limit);
}

// ---------------------------------------------------------------------------
// VISION mode helpers
// ---------------------------------------------------------------------------

const visionSymbolCache = { symbols: [] as string[], at: 0 };

/** Full Binance USD-M futures symbol set read from the exchange's own data archive. */
export async function binanceFutureSymbols(): Promise<string[]> {
  if (visionSymbolCache.symbols.length && Date.now() - visionSymbolCache.at < 1_800_000) return visionSymbolCache.symbols;
  const out = new Set<string>();
  let marker: string | null = null;
  for (let page = 0; page < 12; page++) {
    const url: string =
      `https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?delimiter=/&max-keys=1000` +
      `&prefix=data/futures/um/daily/klines/` +
      (marker ? `&marker=${encodeURIComponent(marker)}` : "");
    const res: Response = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
    if (!res.ok) throw new Error(`Vision S3 listing HTTP ${res.status}`);
    const xml: string = await res.text();
    const prefixes = [...xml.matchAll(/<Prefix>([^<]+)<\/Prefix>/g)].map((m) => m[1]);
    for (const p of prefixes) {
      const sym = p.replace("data/futures/um/daily/klines/", "").replace(/\/$/, "");
      if (sym && sym.endsWith("USDT")) out.add(sym);
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    if (!truncated) break;
    const next = [...xml.matchAll(/<NextMarker>([^<]*)<\/NextMarker>/g)][0]?.[1];
    marker = next || (prefixes.length ? prefixes[prefixes.length - 1] : null);
    if (!marker) break;
  }
  const list = [...out].sort();
  if (list.length) {
    visionSymbolCache.symbols = list;
    visionSymbolCache.at = Date.now();
  }
  return list;
}

/** Spot 24h quote-volume proxy used only for ranking when /fapi is unreachable. */
export async function spotTurnoverProxy(): Promise<Map<string, { quoteVolume: number; lastPrice: number; changePct: number; volume: number }>> {
  const rows = await fetchJson<Array<{ symbol: string; lastPrice: string; priceChangePercent: string; volume: string; quoteVolume: string }>>({
    host: SPOT,
    path: "/api/v3/ticker/24hr",
    rateLimitPerSecond: 3,
  });
  const map = new Map<string, { quoteVolume: number; lastPrice: number; changePct: number; volume: number }>();
  for (const r of rows) {
    map.set(r.symbol, {
      quoteVolume: Number(r.quoteVolume),
      lastPrice: Number(r.lastPrice),
      changePct: Number(r.priceChangePercent),
      volume: Number(r.volume),
    });
  }
  return map;
}

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function visionArchives(args: { symbol: string; tf: Timeframe; startMs?: number; endMs: number; limit: number }): Promise<Candle[]> {
  const step = TF_MS[args.tf];
  const interval = BINANCE_INTERVAL[args.tf];
  const end = new Date(args.endMs);
  const oldestWanted = args.startMs ?? end.getTime() - args.limit * step;
  const rows: CsvRow[] = [];
  // Monthly archives first (bulk history), then daily archives up to yesterday.
  const months: string[] = [];
  const days: string[] = [];
  for (let t = end.getTime(); t >= oldestWanted - 40 * 86_400_000; t -= 86_400_000) {
    const d = new Date(t);
    const ds = dateStr(d);
    if (ds === dateStr(end)) continue; // today's archive is published after the day closes
    days.push(ds);
    months.push(`${d.toISOString().slice(0, 7)}`);
  }
  const uniqueMonths = [...new Set(months)];
  for (const m of uniqueMonths) {
    const url = `${VISION}/data/futures/um/monthly/klines/${args.symbol}/${interval}/${args.symbol}-${interval}-${m}.zip`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      for (const e of readZip(buf)) {
        if (!e.name.endsWith(".csv")) continue;
        rows.push(...parseKlineCsv(e.data.toString("utf8")));
      }
    } catch {
      /* missing archive -> skip */
    }
    if (rows.length >= args.limit) break;
  }
  for (const d of days) {
    const url = `${VISION}/data/futures/um/daily/klines/${args.symbol}/${interval}/${args.symbol}-${interval}-${d}.zip`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      for (const e of readZip(buf)) {
        if (!e.name.endsWith(".csv")) continue;
        rows.push(...parseKlineCsv(e.data.toString("utf8")));
      }
    } catch {
      /* missing archive -> skip */
    }
    if (rows.length >= args.limit) break;
  }
  const seen = new Set<number>();
  const out: Candle[] = [];
  for (const r of rows) {
    if (seen.has(r.openTime)) continue;
    seen.add(r.openTime);
    if (r.openTime > end.getTime()) continue;
    if (args.startMs !== undefined && r.openTime < args.startMs) continue;
    if (r.openTime < oldestWanted) continue;
    out.push({
      openTimeMs: r.openTime,
      closeTimeMs: r.closeTime,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
      turnover: r.quoteVolume,
    });
  }
  out.sort((a, b) => a.openTimeMs - b.openTimeMs);
  return validateCandles(out, args.tf).filter((c) => c.closeTimeMs <= Date.now());
}

// ---------------------------------------------------------------------------
// Provider facade
// ---------------------------------------------------------------------------

export type BinanceTurnoverSource = "BINANCE_FUTURES_TICKER" | "BINANCE_SPOT_TURNOVER_PROXY" | "NONE";
let turnoverSource: BinanceTurnoverSource = "NONE";

export function binanceTurnoverSource(): BinanceTurnoverSource {
  return turnoverSource;
}

async function listInstruments(): Promise<InstrumentInfo[]> {
  const h = await probeBinance();
  if (h.restFapi === "UP") {
    turnoverSource = "BINANCE_FUTURES_TICKER";
    return restInstruments();
  }
  if (h.vision !== "UP") throw new Error(h.reason ?? "Binance unavailable");
  const symbols = await binanceFutureSymbols();
  return symbols.map((sym) => ({
    symbol: sym,
    providerSymbol: sym,
    baseCoin: sym.replace(/USDT$/, ""),
    quoteCoin: "USDT",
    tickSize: 0.0001,
    pricePrecision: 6,
    status: "Trading",
    listedAt: null,
    provider: "BINANCE",
  }));
}

async function listTickers(): Promise<Ticker[]> {
  const h = await probeBinance();
  const ts = Date.now();
  if (h.restFapi === "UP") {
    turnoverSource = "BINANCE_FUTURES_TICKER";
    return restTickers();
  }
  if (h.spotDataApi !== "UP") {
    turnoverSource = "NONE";
    throw new Error("Binance turnover source unavailable (fapi REST and spot data API both unreachable)");
  }
  turnoverSource = "BINANCE_SPOT_TURNOVER_PROXY";
  const proxy = await spotTurnoverProxy();
  const symbols = await binanceFutureSymbols();
  const out: Ticker[] = [];
  for (const sym of symbols) {
    const p = proxy.get(sym);
    if (!p || !Number.isFinite(p.quoteVolume)) continue;
    out.push({
      symbol: sym,
      lastPrice: p.lastPrice,
      volume24h: p.volume,
      turnover24h: p.quoteVolume,
      priceChangePct24h: p.changePct,
      ts,
    });
  }
  return out;
}

async function getKlines(args: { symbol: string; tf: Timeframe; startMs?: number; endMs?: number; limit: number }): Promise<Candle[]> {
  const h = await probeBinance();
  if (h.restFapi === "UP") return restKlines(args);
  if (h.vision !== "UP") throw new Error(h.reason ?? "Binance klines unavailable");
  return visionArchives({
    symbol: args.symbol,
    tf: args.tf,
    startMs: args.startMs,
    endMs: args.endMs ?? Date.now(),
    limit: args.limit,
  });
}

async function listSpreads(): Promise<Map<string, number>> {
  const rows = await fapiFetch<Array<{ symbol: string; bidPrice: string; askPrice: string }>>("/fapi/v1/ticker/bookTicker", {}, 6);
  return new Map(
    rows.flatMap((t): Array<[string, number]> => {
      const spread = spreadPct(Number(t.bidPrice), Number(t.askPrice));
      return spread === null ? [] : [[t.symbol, spread]];
    }),
  );
}

type Premium = { lastFundingRate: string; markPrice: string; time: number };

async function getFundingRate(symbol: string): Promise<number | null> {
  return finite((await fapiFetch<Premium>("/fapi/v1/premiumIndex", { symbol }, 6)).lastFundingRate);
}

/** Public settled funding history; no account key or order endpoint is involved. */
async function getFundingHistory(args: { symbol: string; startMs?: number; endMs?: number; limit?: number }): Promise<FundingRatePoint[]> {
  const wanted = Math.max(1, Math.floor(args.limit ?? 1000));
  const originalStart = args.startMs;
  const originalEnd = args.endMs ?? Date.now();
  let cursorStart = originalStart;
  let cursorEnd = originalEnd;
  // Keep every distinct rate at a settlement. If two pages disagree, the
  // coverage loader must see the conflict instead of the last row winning.
  const pagination = createFundingPagination(wanted);
  let ascending = true;
  // A full API page is requested even when only a few unique rows are still
  // needed: duplicate rows must not shrink the page and strand the cursor.
  const pageLimit = 1000;
  const maxPages = Math.min(200, Math.max(20, Math.ceil(wanted / pageLimit) * 4 + 10));
  for (let page = 0; page < maxPages; page++) {
    if (cursorStart !== undefined && cursorEnd !== undefined && cursorStart > cursorEnd) break;
    const rows = await fapiFetch<Array<{ fundingTime: number; fundingRate: string }>>("/fapi/v1/fundingRate", {
      symbol: args.symbol, startTime: cursorStart, endTime: cursorEnd, limit: pageLimit,
    }, 4);
    if (!rows.length) break;
    const times = rows.flatMap((row) => Number.isFinite(Number(row.fundingTime)) ? [Number(row.fundingTime)] : []);
    if (!times.length) break;
    if (rows.length > 1) ascending = Number(rows[0].fundingTime) <= Number(rows[rows.length - 1].fundingTime);
    const parsed = rows.flatMap((row) => {
      const rate = Number(row.fundingRate);
      const fundingTimeMs = Number(row.fundingTime);
      return Number.isFinite(rate) && Number.isFinite(fundingTimeMs) &&
        (originalStart === undefined || fundingTimeMs >= originalStart) && fundingTimeMs <= originalEnd
        ? [{ fundingTimeMs, rate }] : [];
    }).sort((a, b) => ascending ? a.fundingTimeMs - b.fundingTimeMs : b.fundingTimeMs - a.fundingTimeMs);
    pagination.add(parsed, page);
    if (pagination.stop(page, rows.length, pageLimit)) break;
    const latest = Math.max(...times);
    const oldest = Math.min(...times);
    if (ascending) {
      if (originalEnd !== undefined && latest >= originalEnd) break;
      const next = latest + 1;
      if (cursorStart !== undefined && next <= cursorStart) break;
      cursorStart = next;
    } else {
      if (originalStart !== undefined && oldest <= originalStart) break;
      const next = oldest - 1;
      if (cursorEnd !== undefined && next >= cursorEnd) break;
      cursorEnd = next;
    }
  }
  return pagination.rows();
}

/** Futures endpoints only: the spot book is never used in its place. */
async function getFlow(symbol: string): Promise<MarketFlow> {
  const [book, premium, oi] = await Promise.all([
    fapiFetch<{ bids: Array<[string, string]>; asks: Array<[string, string]>; E?: number }>("/fapi/v1/depth", { symbol, limit: 100 }, 6),
    fapiFetch<Premium>("/fapi/v1/premiumIndex", { symbol }, 6).catch(() => null),
    fapiFetch<{ openInterest: string }>("/fapi/v1/openInterest", { symbol }, 6).catch(() => null),
  ]);
  const mark = finite(premium?.markPrice);
  const contracts = finite(oi?.openInterest);
  return {
    exchange: "BINANCE", instrument: "USDT_PERPETUAL", symbol, ...readBook(levels(book.bids), levels(book.asks)),
    fundingRate: finite(premium?.lastFundingRate), turnover24h: null, openInterestUsd: mark !== null && contracts !== null ? mark * contracts : null,
    exchangeTimeMs: finite(book.E), fundingObservationMs: finite(premium?.time), receivedAtMs: Date.now(),
  };
}

export const binanceProvider: MarketProvider = {
  id: "BINANCE",
  label: "Binance USD-M futures (USDT perpetuals)",
  exchange: "BINANCE",
  reachable: true,
  listInstruments,
  listTickers,
  getKlines,
  getFundingRate,
  getFundingHistory,
  listSpreads,
  getFlow,
};

export const binanceInternal = { restKlines, visionArchives, restTickers, restInstruments };
export { FAPI_HOSTS as BINANCE_FAPI_HOSTS, VISION as BINANCE_VISION_HOST, SPOT as BINANCE_SPOT_HOST };
