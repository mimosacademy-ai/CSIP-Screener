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

type CacheEntry = { candles: Candle[]; fetchedAt: number; provider: string };
const globalForCache = globalThis as typeof globalThis & { __candleCache?: Map<string, CacheEntry> };
const memCache: Map<string, CacheEntry> = globalForCache.__candleCache ?? new Map();
globalForCache.__candleCache = memCache;
const MEM_CACHE_MAX = 4000;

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
  source: "MEMORY" | "DATABASE" | "API" | "API+DATABASE";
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
  const rows = await db
    .select()
    .from(candlesTable)
    .where(and(eq(candlesTable.symbol, symbol), eq(candlesTable.tf, tf), eq(candlesTable.provider, provider)))
    .orderBy(desc(candlesTable.openTimeMs))
    .limit(limit);
  return rows
    .map((r) => ({
      openTimeMs: Number(r.openTimeMs),
      closeTimeMs: Number(r.closeTimeMs),
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
      turnover: r.turnover,
    }))
    .reverse();
}

async function persist(symbol: string, tf: Timeframe, rows: Candle[], provider: string) {
  const closed = dropUnclosed(rows);
  if (!closed.length) return 0;
  const values = closed.map((c) => ({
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
  // When a candle closes, only that one is new. The rest is still in memory, so it is not read from the database again.
  let dbRows = cached && cached.candles.length >= limit ? dropUnclosed(cached.candles) : await readDb(symbol, tf, limit, provider.id);
  // A hole larger than one request can fill would leave a gap in the series.
  if (dbRows.length && (now - dbRows[dbRows.length - 1].openTimeMs) / interval > limit) dbRows = [];
  // A hole in the stored series is filled by asking for the whole series again.
  if (countGaps(dbRows, tf) > 0) dbRows = [];

  const dbFresh = dbRows.length >= limit && dbRows[dbRows.length - 1].openTimeMs >= newestExpected;
  if (dbFresh && !opts.refreshFromApi) {
    memCache.set(key, { candles: dbRows, fetchedAt: now, provider: provider.id });
    trimMemCache();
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
      // surface the staleness honestly.
      memCache.set(key, { candles: dbRows, fetchedAt: now, provider: provider.id });
      trimMemCache();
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

  if (persistEnabled) await persist(symbol, tf, fetched, provider.id);
  // Merge in memory instead of re-reading the whole series from the database.
  // The previous read-back after every persist cost one extra SELECT per fetch
  // (600 extra SELECTs on a full Top-150 scan) for no additional information.
  const merged = dedupeMerge([...dbRows, ...dropUnclosed(fetched)]).slice(-limit);
  memCache.set(key, { candles: merged, fetchedAt: now, provider: provider.id });
  trimMemCache();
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
