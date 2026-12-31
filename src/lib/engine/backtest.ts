/** Loads history, runs the replay and stores the result. The strategy itself is in replay.ts. */
import { and, desc, eq, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { backtestJobs, backtestResults } from "@/db/schema";
import { type AppSettings, type Direction, type Timeframe, TF_MS } from "@/lib/config";
import { pooledMap } from "@/lib/providers/http";
import { getProvider } from "@/lib/providers/registry";
import type { Candle } from "@/lib/providers/types";
import { loadFundingHistory, type FundingHistoryResult } from "./fundingHistory";
import { getHistoricalCandles } from "./candles";
import { HTF_CONTEXT } from "./confluence";
import { getEffectiveSettings, presetForTimeframe } from "./presets";
import { replay, summarize, type BacktestMetrics, type ReplayResult, type ReplayTrade } from "./replay";

/** Below this many decided trades a win rate says very little. */
export const MIN_SAMPLE = 30;

export type BacktestBundle = {
  symbol: string;
  entryTf: Timeframe;
  periodDays: number;
  sufficientData: boolean;
  dataFromMs: number;
  dataToMs: number;
  bars: number;
  expectedBars: number;
  /** Funding provenance is returned separately from performance metrics. */
  funding: FundingHistoryResult;
  metrics: BacktestMetrics;
  run: ReplayResult;
};

export async function runBacktestForSymbol(
  symbol: string,
  settings: AppSettings,
  opts: { entryTf?: Timeframe; periodDays?: number; persist?: boolean } = {},
): Promise<BacktestBundle> {
  const tf = opts.entryTf ?? settings.backtestEntryTf;
  const periodDays = opts.periodDays ?? settings.backtestPeriodDays;
  const endMs = Date.now();
  const startMs = endMs - periodDays * TF_MS["1d"];
  const warmup = settings.confluence.emaWarmupBars + 40;
  const load = (t: Timeframe) =>
    getHistoricalCandles(symbol, t, Math.min(settings.backtestMaxBarsPerSymbol, Math.ceil((endMs - startMs) / TF_MS[t]) + warmup), endMs);

  const htfs = HTF_CONTEXT[tf];
  const [candles, ...higher] = await Promise.all([load(tf), ...htfs.map(load)]);
  const htf: Partial<Record<Timeframe, Candle[]>> = Object.fromEntries(htfs.map((t, k) => [t, higher[k]]));
  const provider = await getProvider();

  const expectedBars = Math.round((endMs - startMs) / TF_MS[tf]);
  const inWindow = candles.filter((c) => c.openTimeMs >= startMs).length;
  const sufficientData =
    candles.length > settings.confluence.emaWarmupBars && inWindow >= expectedBars * (settings.backtestMinDataCoveragePct / 100);
  const fromMs = Math.max(startMs, candles[0]?.openTimeMs ?? startMs);
  const toMs = candles[candles.length - 1]?.closeTimeMs ?? endMs;
  const funding = await loadFundingHistory(provider, symbol, fromMs, toMs);
  const fundingProvenance = { complete: funding.complete, ...(funding.warning ? { warning: funding.warning } : {}) };
  const run: ReplayResult = sufficientData
    ? replay({ symbol, tf, candles, htf, settings, fromMs, exchange: provider.id, execution: { exchange: provider.id }, funding: funding.events, fundingProvenance })
    : {
        trades: [], signals: 0, unfilled: 0, openAtEnd: 0, setups: [], funnel: [], chance: null,
        fundingComplete: funding.complete,
        ...(funding.warning ? { fundingWarning: funding.warning } : {}),
      };
  const metrics = summarize(run, settings, fromMs, toMs);

  if (opts.persist !== false) {
    const only = (d: Direction): ReplayResult => ({ ...run, chance: null, trades: run.trades.filter((t) => t.direction === d) });
    for (const direction of ["BOTH", "LONG", "SHORT"] as const) {
      const m = direction === "BOTH" ? metrics : summarize(only(direction), settings, fromMs, toMs);
      const values = {
        symbol,
        direction,
        entryTf: tf,
        periodDays,
        sampleSize: m.wins + m.losses,
        sufficientData,
        metrics: m,
        walkForward: m.segments,
        trades: direction === "BOTH" ? run.trades : null,
        presetId: presetForTimeframe(tf).id,
        strategyVersion: settings.strategyVersion,
        dataFromMs: fromMs,
        dataToMs: toMs,
        computedAt: new Date(),
      };
      await db
        .insert(backtestResults)
        .values(values)
        .onConflictDoUpdate({
          target: [backtestResults.symbol, backtestResults.direction, backtestResults.entryTf, backtestResults.periodDays],
          set: values,
        });
    }
  }

  return { symbol, entryTf: tf, periodDays, sufficientData, dataFromMs: fromMs, dataToMs: toMs, bars: candles.length, expectedBars, funding, metrics, run };
}

export type JobParams = { symbols: string[]; periodDays?: number; entryTf?: Timeframe; concurrency?: number };

const globalForJobs = globalThis as typeof globalThis & { __backtestJobs?: Set<number> };
const liveJobs = (globalForJobs.__backtestJobs ??= new Set<number>());

/** The job this server is working on, if any. Jobs cut off by a restart are closed. */
export async function runningJobId(): Promise<number | null> {
  const [live] = liveJobs;
  await db
    .update(backtestJobs)
    .set({ status: "FAILED", finishedAt: new Date(), errorMessage: "Interrupted by a server restart." })
    .where(and(eq(backtestJobs.status, "RUNNING"), live === undefined ? undefined : notInArray(backtestJobs.id, [...liveJobs])));
  return live ?? null;
}

/** Creates the job row and starts it. `done` settles when every pair has been processed. */
export async function startBacktestJob(params: JobParams): Promise<{ jobId: number; done: Promise<{ completed: number; errors: string[] }> }> {
  const chosen = await getEffectiveSettings();
  const entryTf = params.entryTf ?? chosen.backtestEntryTf;
  // Tested by the rules that timeframe runs on.
  const settings = await getEffectiveSettings(entryTf);
  const periodDays = params.periodDays ?? settings.backtestPeriodDays;
  const [job] = await db
    .insert(backtestJobs)
    .values({
      status: "RUNNING",
      params: { periodDays, entryTf, preset: presetForTimeframe(entryTf).id, strategyVersion: settings.strategyVersion },
      symbols: params.symbols,
      total: params.symbols.length,
    })
    .returning({ id: backtestJobs.id });

  liveJobs.add(job.id);
  const work = async () => {
    const errors: string[] = [];
    let completed = 0;
    await pooledMap(params.symbols, Math.max(1, params.concurrency ?? settings.backtestConcurrency), async (symbol: string) => {
      try {
        await runBacktestForSymbol(symbol, settings, { periodDays, entryTf });
      } catch (err) {
        errors.push(`${symbol}: ${(err as Error).message}`);
      }
      completed++;
      await db.update(backtestJobs).set({ progress: completed }).where(eq(backtestJobs.id, job.id));
    });
    await db
      .update(backtestJobs)
      .set({
        status: errors.length >= params.symbols.length ? "FAILED" : "COMPLETE",
        finishedAt: new Date(),
        errorMessage: errors.length ? errors.join("\n").slice(0, 2000) : null,
      })
      .where(eq(backtestJobs.id, job.id));
    return { completed, errors };
  };
  return { jobId: job.id, done: work().finally(() => liveJobs.delete(job.id)) };
}

export type HistoricalReference = { winRate: number; sampleSize: number; periodDays: number };

/** Replay statistics for this exact pair, direction, frame, preset and strategy version. */
export async function historicalReference(symbol: string, direction: Direction, tf: Timeframe, strategyVersion: string, presetId: string): Promise<HistoricalReference | null> {
  const [row] = await db
    .select()
    .from(backtestResults)
    .where(
      and(
        eq(backtestResults.symbol, symbol),
        eq(backtestResults.direction, direction),
        eq(backtestResults.entryTf, tf),
        eq(backtestResults.presetId, presetId),
        eq(backtestResults.strategyVersion, strategyVersion),
      ),
    )
    .orderBy(desc(backtestResults.computedAt))
    .limit(1);
  const m = row?.metrics as BacktestMetrics | undefined;
  if (!row || !m || m.winRateTp1 === null || m.winRateTp1 === undefined) return null;
  return { winRate: m.winRateTp1 / 100, sampleSize: row.sampleSize, periodDays: row.periodDays };
}

export type { BacktestMetrics, ReplayTrade };
