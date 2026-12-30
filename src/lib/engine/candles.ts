/**
 * Candle service: persistent OHLCV cache with backfill, incremental updates,
 * duplicate prevention, UTC normalisation, malformed-bar rejection and
 * in-progress-bar filtering (only CLOSED candles are ever used for analysis).
 */
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { candles as candlesTable } from "@/db/schema";
import { TF_MS, type Timeframe } from "@/lib/config";
import { getProvider } from "@/lib/providers";
import { sleep } from "@/lib/providers/http";
import { type Candle } from "@/lib/providers/types";
import { combineRange } from "@/lib/stream/candleFeeds";
import { streamedQuarter } from "@/lib/stream/candleStream";

type CacheEntry = { candles: Candle[]; fetchedAt: number; provider: string };
const globalForCache = globalThis as typeof globalThis & { __candleCache?: Map<string, CacheEntry> };
const memCache: Map<string, CacheEntry> = globalForCache.__candleCache ?? new Map();
globalForCache.__candleCache = memCache;
const MEM_CACHE_MAX = 4000;
/** Where the 15-minute series of a pair is held. */
const quarters: Map<string, string> = ((globalThis as typeof globalThis & { __quarterKeys?: Map<string, string> }).__quarterKeys ??= new Map());
function remember(key: string, provider: string, symbol: string, tf: Timeframe, candles: Candle[], fetchedAt: number) {
  memCache.set(key, { candles, fetchedAt, provider });
  if (tf === "15m") quarters.set(`${provider}:${symbol}`, key);
  trimMemCache();
}

/** Exchanges need a moment to publish a bar after it closes. */
const PUBLISH_DELAY_MS = 3_000;

/**
 * Open time of the newest bar that should already be available. Anything older in
 * a cache is out of date: comparing against this (rather than an age limit) is
 * what guarantees that a signal is evaluated on the bar that just closed.
 */
export function latestClosedOpenTime(tf: Timeframe, now = Date.now()): number {
  const step = TF_MS[tf];
  return Math.floor((now - PUBLISH_DELAY_MS) / step) * step - step;
}

function trimMemCache() {
  if (memCache.size <= MEM_CACHE_MAX) return;
  const oldest = [...memCache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt).slice(0, memCache.size - MEM_CACHE_MAX);
  for (const [k] of oldest) memCache.delete(k);
}

export type CandleFetchResult = {
  candles: Candle[];
  provider: string;
  /** STREAM: the newest candles came over the socket, or were put together from 15-minute candles of the same exchange. */
  source: "MEMORY" | "DATABASE" | "STREAM" | "API" | "API+DATABASE";
  /** The newest closed candle is missing. */
  stale: boolean;
  /** Candles missing inside the series. */
  gaps: number;
  closedOnly: boolean;
  apiCalls: number;
  /** Fingerprint of the last CLOSED candle — used to skip unchanged analysis. */
  fingerprint: number | null;
};

/** Candles missing between the first and last bar of a series. */
export function countGaps(rows: Candle[], tf: Timeframe): number {
  if (rows.length < 2) return 0;
  return Math.max(0, Math.round((rows[rows.length - 1].openTimeMs - rows[0].openTimeMs) / TF_MS[tf]) + 1 - rows.length);
}

/** What makes a series unfit for a signal: a missing newest candle, or a hole in it. */
export function quality(rows: Candle[], tf: Timeframe, now = Date.now()): { stale: boolean; gaps: number } {
  return { stale: !rows.length || rows[rows.length - 1].openTimeMs < latestClosedOpenTime(tf, now), gaps: countGaps(rows, tf) };
}

function dropUnclosed(rows: Candle[]): Candle[] {
  const now = Date.now();
  return rows.filter((c) => c.closeTimeMs <= now);
}

async function readDb(symbol: string, tf: Timeframe, limit: number, provider: string): Promise<Candle[]> {
  // One line of JSON for the whole series: after a sleep 300,000 candles are read, and as separate rows most of the time went into unpacking them.
  const newest = db
    .select({ t: candlesTable.openTimeMs, e: candlesTable.closeTimeMs, o: candlesTable.open, h: candlesTable.high, l: candlesTable.low, c: candlesTable.close, v: candlesTable.volume, q: candlesTable.turnover })
    .from(candlesTable)
    .where(and(eq(candlesTable.symbol, symbol), eq(candlesTable.tf, tf), eq(candlesTable.provider, provider)))
    .orderBy(desc(candlesTable.openTimeMs))
    .limit(limit)
    .as("newest");
  const [row] = await db.select({ list: sql<number[][] | null>`json_agg(json_build_array(${newest.t}, ${newest.e}, ${newest.o}, ${newest.h}, ${newest.l}, ${newest.c}, ${newest.v}, ${newest.q}) order by ${newest.t})` }).from(newest);
  return (row?.list ?? []).map(([openTimeMs, closeTimeMs, open, high, low, close, volume, turnover]) => ({ openTimeMs, closeTimeMs, open, high, low, close, volume, turnover }));
}

type CandleRow = typeof candlesTable.$inferInsert;

/** Candles from the socket wait here and are stored together: one statement for all pairs instead of one for each. */
const waiting: CandleRow[] = ((globalThis as typeof globalThis & { __candleQueue?: CandleRow[] }).__candleQueue ??= []);

/** Stores what is waiting. After a failure it is read from the exchange again, because the stored series then has a hole. */
export async function flushCandles(): Promise<number> {
  const rows = waiting.splice(0, waiting.length);
  // The same candle twice in one statement would be refused.
  const unique = [...new Map(rows.map((r) => [`${r.symbol}:${r.tf}:${r.openTimeMs}`, r])).values()];
  return store(unique);
}

const rowsOf = (symbol: string, tf: Timeframe, rows: Candle[], provider: string): CandleRow[] =>
  dropUnclosed(rows).map((c) => ({
    symbol,
    tf,
    openTimeMs: c.openTimeMs,
    closeTimeMs: c.closeTimeMs,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    turnover: c.turnover,
    provider,
  }));

const persist = (symbol: string, tf: Timeframe, rows: Candle[], provider: string) => store(rowsOf(symbol, tf, rows, provider));

async function store(values: CandleRow[]) {
  let inserted = 0;
  const BATCH = 800;
  for (let i = 0; i < values.length; i += BATCH) {
    const chunk = values.slice(i, i + BATCH);
    const res = await db
      .insert(candlesTable)
      .values(chunk)
      .onConflictDoUpdate({
        target: [candlesTable.symbol, candlesTable.tf, candlesTable.openTimeMs],
        set: {
          open: sql`excluded.open`,
          high: sql`excluded.high`,
          low: sql`excluded.low`,
          close: sql`excluded.close`,
          volume: sql`excluded.volume`,
          turnover: sql`excluded.turnover`,
          provider: sql`excluded.provider`,
        },
      })
      .returning({ id: candlesTable.id });
    inserted += res.length;
  }
  return inserted;
}

/** Exchanges whose larger candles were checked to equal the 15-minute candles inside them, to the last digit. */
const ADDS_UP = new Set(["BINANCE", "BYBIT", "OKX"]);

/** The closed candles from `from` to `to` without asking the exchange: from the socket, or from 15-minute candles already held. */
function withoutAsking(provider: string, symbol: string, tf: Timeframe, from: number, to: number): Candle[] | null {
  if (from > to || !ADDS_UP.has(provider)) return null;
  let held: Map<number, Candle> | null = null;
  const quarter = (t: number) => {
    const live = streamedQuarter(provider, symbol, t);
    if (live) return live;
    held ??= new Map((memCache.get(quarters.get(`${provider}:${symbol}`) ?? "")?.candles ?? []).map((c) => [c.openTimeMs, c]));
    return held.get(t);
  };
  return combineRange(quarter, tf, from, to);
}

export type GetCandlesOptions = {
  persist?: boolean;
  refreshFromApi?: boolean;
  maxBars?: number;
};

/** Main entry point: returns the most recent `limit` CLOSED candles for a symbol/TF. */
export async function getCandles(
  symbol: string,
  tf: Timeframe,
  limit: number,
  opts: GetCandlesOptions = {},
): Promise<CandleFetchResult> {
  const persistEnabled = opts.persist ?? true;
  const provider = await getProvider();
  const key = `${provider.id}:${symbol}:${tf}:${limit}`;
  const now = Date.now();
  const interval = TF_MS[tf];
  const newestExpected = latestClosedOpenTime(tf, now);

  const cached = opts.refreshFromApi ? undefined : memCache.get(key);
  if (cached) {
    if (cached.candles.length && cached.candles[cached.candles.length - 1].openTimeMs >= newestExpected) {
      const closed = dropUnclosed(cached.candles);
      return {
        candles: closed,
        provider: cached.provider,
        source: "MEMORY",
        ...quality(closed, tf, now),
        closedOnly: true,
        apiCalls: 0,
        fingerprint: closed.length ? closed[closed.length - 1].openTimeMs : null,
      };
    }
  }

  const apiCalls = 0;
  /** Adds the candles that closed since, when they are already here. */
  const extended = (known: Candle[]): CandleFetchResult | null => {
    if (opts.refreshFromApi || !known.length || countGaps(known, tf) > 0) return null;
    const added = withoutAsking(provider.id, symbol, tf, known[known.length - 1].openTimeMs + interval, newestExpected);
    if (!added?.length) return null;
    const candles = [...known, ...added].slice(-limit);
    remember(key, provider.id, symbol, tf, candles, now);
    if (persistEnabled) waiting.push(...rowsOf(symbol, tf, added, provider.id));
    return { candles, provider: provider.id, source: "STREAM", ...quality(candles, tf, now), closedOnly: true, apiCalls, fingerprint: candles[candles.length - 1].openTimeMs };
  };
  // A series in memory is as long as the exchange could make it, so it may be short: a young coin has few days.
  const live = cached ? extended(dropUnclosed(cached.candles)) : null;
  if (live) return live;
  // When a candle closes, only that one is new. The rest is still in memory, so it is not read from the database again.
  let dbRows = cached && cached.candles.length >= limit ? dropUnclosed(cached.candles) : await readDb(symbol, tf, limit, provider.id);
  // A hole larger than one request can fill would leave a gap in the series.
  if (dbRows.length && (now - dbRows[dbRows.length - 1].openTimeMs) / interval > limit) dbRows = [];
  // A hole in the stored series is filled by asking for the whole series again.
  if (countGaps(dbRows, tf) > 0) dbRows = [];

  const dbFresh = dbRows.length >= limit && dbRows[dbRows.length - 1].openTimeMs >= newestExpected;
  if (dbFresh && !opts.refreshFromApi) {
    remember(key, provider.id, symbol, tf, dbRows, now);
    return {
      candles: dbRows,
      provider: provider.id,
      source: "DATABASE",
      ...quality(dbRows, tf, now),
      closedOnly: true,
      apiCalls,
      fingerprint: dbRows.length ? dbRows[dbRows.length - 1].openTimeMs : null,
    };
  }

  // After a sleep the higher frames follow from the 15-minute candles, which are read first.
  const caughtUp = dbRows.length >= limit ? extended(dbRows) : null;
  if (caughtUp) return caughtUp;

  // Determine what needs fetching from the exchange.
  let fetchStart: number;
  let fetchLimit: number;
  if (dbRows.length >= limit) {
    const lastOpen = dbRows[dbRows.length - 1].openTimeMs;
    fetchStart = lastOpen + interval;
    const missing = Math.ceil((now - fetchStart) / interval) + 1;
    fetchLimit = Math.max(2, Math.min(opts.maxBars ?? 1000, missing));
  } else {
    fetchStart = Math.floor(now / interval) * interval - limit * interval;
    // The others count back from the newest bar, which is still open and gets dropped below, so they
    // are asked for one more. Binance counts from the start, and at 500 bars it charges a request two
    // and a half times as much as at 499.
    fetchLimit = Math.max(2, Math.min(opts.maxBars ?? 1000, provider.id === "BINANCE" ? limit : limit + 1));
  }

  let fetched: Candle[] = [];
  try {
    fetched = await provider.getKlines({ symbol, tf, startMs: fetchStart, limit: fetchLimit });
  } catch (err) {
    if (dbRows.length >= Math.min(limit, 50)) {
      // Never substitute synthetic data — fall back to the persisted candles and
      // surface the staleness honestly. A short series is not kept, so that the rest of it is asked for again.
      if (dbRows.length >= limit) remember(key, provider.id, symbol, tf, dbRows, now);
      return {
        candles: dbRows,
        provider: provider.id,
        source: "DATABASE",
        ...quality(dbRows, tf, now),
        closedOnly: true,
        apiCalls,
        fingerprint: dbRows.length ? dbRows[dbRows.length - 1].openTimeMs : null,
      };
    }
    throw err;
  }

  // A young coin's short series is asked for in full after every start; what is stored already is not written again.
  const stored = new Set(opts.refreshFromApi ? [] : dbRows.map((c) => c.openTimeMs));
  if (persistEnabled) await persist(symbol, tf, fetched.filter((c) => !stored.has(c.openTimeMs)), provider.id);
  // Merge in memory instead of re-reading the whole series from the database.
  // The previous read-back after every persist cost one extra SELECT per fetch
  // (600 extra SELECTs on a full Top-150 scan) for no additional information.
  const merged = dedupeMerge([...dbRows, ...dropUnclosed(fetched)]).slice(-limit);
  remember(key, provider.id, symbol, tf, merged, now);
  return {
    candles: merged,
    provider: provider.id,
    source: dbRows.length > 0 ? "API+DATABASE" : "API",
    ...quality(merged, tf, now),
    closedOnly: true,
    apiCalls: 1,
    fingerprint: merged.length ? merged[merged.length - 1].openTimeMs : null,
  };
}

export function dedupeMerge(rows: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const r of rows) map.set(r.openTimeMs, r);
  return [...map.values()].sort((a, b) => a.openTimeMs - b.openTimeMs);
}

/**
 * Historical loader used by the backtesting engine. Fetches enough pages to
 * cover `bars` candles ending at `endMs`. Set persist=true to cache locally.
 */
export async function getHistoricalCandles(
  symbol: string,
  tf: Timeframe,
  bars: number,
  endMs = Date.now(),
  persistToDb = false,
  maxBarsPerRequest = 1000,
): Promise<Candle[]> {
  const provider = await getProvider();
  const interval = TF_MS[tf];
  const collected: Candle[] = [];
  let cursorEnd = endMs;
  let remaining = bars;
  let guard = 0;
  while (remaining > 0 && guard < 400) {
    guard++;
    const limit = Math.min(remaining, maxBarsPerRequest);
    const page = await provider.getKlines({
      symbol,
      tf,
      endMs: cursorEnd,
      limit,
    });
    if (!page.length) break;
    for (const c of page) if (c.openTimeMs < cursorEnd) collected.push(c);
    const oldest = page[0].openTimeMs;
    if (page.length < limit) break;
    remaining -= page.length;
    cursorEnd = oldest;
    if (remaining > 0) await sleep(20);
  }
  const merged = dedupeMerge(collected).filter((c) => c.closeTimeMs <= endMs);
  if (persistToDb && merged.length) {
    for (let i = 0; i < merged.length; i += 800) {
      await persist(symbol, tf, merged.slice(i, i + 800), provider.id);
    }
  }
  return merged.slice(-bars);
}

export async function countCandles(symbol: string, tf: Timeframe, fromMs: number): Promise<number> {
  const rows = await db
    .select({ id: candlesTable.id })
    .from(candlesTable)
    .where(and(eq(candlesTable.symbol, symbol), eq(candlesTable.tf, tf), gte(candlesTable.openTimeMs, fromMs)));
  return rows.length;
}

export async function earliestCandle(symbol: string, tf: Timeframe): Promise<Candle | null> {
  const rows = await db
    .select()
    .from(candlesTable)
    .where(and(eq(candlesTable.symbol, symbol), eq(candlesTable.tf, tf)))
    .orderBy(asc(candlesTable.openTimeMs))
    .limit(1);
  return rows.length
    ? {
        openTimeMs: Number(rows[0].openTimeMs),
        closeTimeMs: Number(rows[0].closeTimeMs),
        open: rows[0].open,
        high: rows[0].high,
        low: rows[0].low,
        close: rows[0].close,
        volume: rows[0].volume,
        turnover: rows[0].turnover,
      }
    : null;
}

/** Candles kept beyond what an analysis reads. Everything older can be read from the exchange again. */
const KEEP_MS: Partial<Record<Timeframe, number>> = { "5m": 14 * 86_400_000, "15m": 21 * 86_400_000, "1h": 63 * 86_400_000, "4h": 250 * 86_400_000 };
const PRUNE_EVERY_MS = 60 * 60_000;
const globalForPrune = globalThis as typeof globalThis & { __candlesPrunedAt?: number };

/**
 * Removes old candles, so that 150 pairs do not fill the free database: they add about 5 MB a day. The candles
 * around a signal stay for its chart. Signals, trades and reviews are other tables and are never touched.
 */
export async function pruneCandles(now = Date.now()): Promise<number> {
  if (now - (globalForPrune.__candlesPrunedAt ?? 0) < PRUNE_EVERY_MS) return 0;
  globalForPrune.__candlesPrunedAt = now;
  let removed = 0;
  for (const [tf, keep] of Object.entries(KEEP_MS) as Array<[Timeframe, number]>) {
    const around = 500 * TF_MS[tf];
    const res = await db.execute(sql`
      delete from candles where id in (
        select c.id from candles c
        where c.tf = ${tf} and c.open_time_ms < ${now - keep}
          and not exists (select 1 from signals s where s.symbol = c.symbol and s.entry_tf = c.tf and c.open_time_ms between s.candle_open_time_ms - ${around} and s.candle_open_time_ms + ${around})
        limit 20000)`);
    removed += (res as unknown as { rowCount: number | null }).rowCount ?? 0;
  }
  // The readings of the higher frames are written on every close and are only of use while they are recent.
  await db.execute(sql`delete from tf_analyses where id in (select id from tf_analyses where computed_at < ${new Date(now - 30 * 86_400_000).toISOString()} limit 20000)`);
  return removed;
}
