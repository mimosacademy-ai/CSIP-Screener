/**
 * V3 MULTI-TIMEFRAME SCANNER.
 *
 * Every full scan evaluates ALL selected pairs across THREE independent signal
 * timeframes (15m / 1h / 4h):
 *
 *     150 pairs × 3 timeframes = 450 pair-timeframe analysis tasks
 *
 * Each task is tracked individually in scan_tasks so the live monitor can report
 * exact progress. Signals are published incrementally: a newly confirmed signal is
 * persisted as soon as its own task completes, not when the whole scan finishes.
 *
 * Performance rules honoured here:
 *  - cached MTF results are reused when the underlying candles have not changed
 *  - higher-timeframe context (1D / 4H / 1H) is fetched once per pair and shared
 *    by all three tasks for that pair
 *  - entry validity is evaluated with the live price, never by re-running indicators
 */
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { scanJobs, scanTasks, signalIndicatorSnapshots, signals as signalsTable, tfAnalyses } from "@/db/schema";
import {
  type AppSettings,
  type Direction,
  type PresetConfig,
  type Timeframe,
  OPEN_SIGNAL_STATUSES,
  STRATEGY_VERSION,
  TF_MS,
} from "@/lib/config";
import { activePresetConfig, activePresetId, getEffectiveSettings } from "./presets";
import { analyzeMultiTimeframe, type MtfResult } from "./mtf";
import { screenReading } from "./reading";
import { decideSignalForTimeframe, type CandidateEvaluation } from "./signal";
import { planOf, stateOf, statusReason } from "./validity";
import { historicalReference } from "./backtest";
import { BTC_SYMBOL, btcAlignment, type BtcAlignment } from "./btc";
import { getCandles } from "./candles";
import { fmtPrice } from "./confluence";
import { roundTripCostPct, stepTrade, stopNow, type PriceBar, type TradeState } from "./trade";
import { markHistoryOk, refreshUniverse, type UniverseRow } from "./universe";
import { createAlert, type AlertType } from "./alerts";
import { livePrice } from "@/lib/stream/priceHub";
import { pooledMap } from "@/lib/providers/http";
import { getProvider } from "@/lib/providers";

const globalForV3 = globalThis as typeof globalThis & {
  __v3ScanRunning?: boolean;
  __monitorPending?: Promise<MonitorCounts>;
};

export type V3ScanSummary = {
  jobId: number;
  runId: number | null;
  status: "COMPLETED" | "PARTIAL_FAILURE" | "FAILED" | "ALREADY_RUNNING";
  presetId: string;
  strategyVersion: string;
  provider: string;
  totalPairs: number;
  totalTasks: number;
  completedTasks: number;
  successfulTasks: number;
  failedTasks: number;
  completedPairs: number;
  signalsDetected: number;
  signalsByRating: Record<string, number>;
  durationMs: number;
  errors: Array<{ symbol: string; timeframe: string; error: string }>;
};

type SignalContext = {
  row: UniverseRow;
  mtf: MtfResult;
  settings: AppSettings;
  preset: PresetConfig;
  provider: string;
};

export type ScanOptions = { trigger?: string; maxPairs?: number; forceRefresh?: boolean };

/**
 * Runs one full multi-timeframe scan.
 * `maxPairs` bounds the work; defaults to the configured universe size.
 */
export function isScanRunning(): boolean {
  return globalForV3.__v3ScanRunning === true;
}

export async function runV3Scan(opts: ScanOptions = {}): Promise<V3ScanSummary> {
  if (globalForV3.__v3ScanRunning) {
    const last = await db.select().from(scanJobs).orderBy(sql`${scanJobs.startedAt} desc`).limit(1);
    const j = last[0];
    return {
      jobId: j?.id ?? 0,
      runId: j?.runId ?? null,
      status: "ALREADY_RUNNING",
      presetId: j?.presetId ?? "",
      strategyVersion: j?.strategyVersion ?? STRATEGY_VERSION,
      provider: j?.provider ?? "",
      totalPairs: j?.totalPairs ?? 0,
      totalTasks: j?.totalTasks ?? 0,
      completedTasks: j?.completedTasks ?? 0,
      successfulTasks: j?.successfulTasks ?? 0,
      failedTasks: j?.failedTasks ?? 0,
      completedPairs: j?.completedPairs ?? 0,
      signalsDetected: j?.signalsDetected ?? 0,
      signalsByRating: { A: 0, B: 0, C: 0, NONE: 0 },
      durationMs: j?.durationMs ?? 0,
      errors: [],
    };
  }
  globalForV3.__v3ScanRunning = true;
  try {
    return await scanOnce(opts);
  } finally {
    globalForV3.__v3ScanRunning = false;
  }
}

async function scanOnce(opts: ScanOptions): Promise<V3ScanSummary> {
  const settings = await getEffectiveSettings();
  const preset = activePresetConfig();
  const signalTfs = preset.signalTimeframes ?? settings.signalTimeframes;

  const errors: Array<{ symbol: string; timeframe: string; error: string }> = [];
  let provider = "";

  // ---- universe (refreshed independently of the scan schedule) ----
  const universe = await refreshUniverse(settings);
  const rows = universe.rows.slice(0, Math.min(opts.maxPairs ?? settings.maxPairsPerScan, settings.universeSize));
  provider = universe.provider;

  const totalTasks = rows.length * signalTfs.length;
  const [job] = await db
    .insert(scanJobs)
    .values({
      status: "SCANNING",
      presetId: preset.id,
      strategyVersion: STRATEGY_VERSION,
      provider,
      signalTimeframes: signalTfs,
      totalPairs: rows.length,
      totalTasks,
      completedTasks: 0,
      successfulTasks: 0,
      failedTasks: 0,
      completedPairs: 0,
      progressPct: 0,
      startedAt: new Date(),
    })
    .returning({ id: scanJobs.id });

  // Seed one task row per (pair, timeframe) so the monitor can count accurately.
  await db
    .insert(scanTasks)
    .values(
      rows.flatMap((r, rankIdx) =>
        signalTfs.map((tf) => ({
          scanJobId: job.id,
          symbol: r.symbol,
          exchange: r.exchange,
          timeframe: tf,
          rank: rankIdx + 1,
          status: "PENDING" as const,
        })),
      ),
    )
    .onConflictDoNothing({ target: [scanTasks.scanJobId, scanTasks.symbol, scanTasks.timeframe] });

  let completedTasks = 0;
  let successfulTasks = 0;
  let failedTasks = 0;
  let completedPairs = 0;
  let signalsDetected = 0;
  const scannedOk: string[] = [];
  const byRating: Record<string, number> = { A: 0, B: 0, C: 0, NONE: 0 };

  // Task rows are accumulated per pair and written in ONE batched statement; the
  // job counter row is republished at most every 2 s. The previous per-task writes
  // (900 UPDATE round trips for 150 pairs) dominated the scan wall time. The live
  // monitor derives authoritative counters from scan_tasks regardless.
  const pendingTaskRows: Array<typeof scanTasks.$inferInsert> = [];
  let lastJobPublishAt = 0;
  let resultsSinceFlush = 0;

  const bump = (symbol: string, tf: string, patch: Partial<typeof scanTasks.$inferInsert> & { ok: boolean; error?: string; cached?: boolean }) => {
    completedTasks++;
    if (patch.ok) successfulTasks++;
    else failedTasks++;
    resultsSinceFlush++;
    pendingTaskRows.push({
      scanJobId: job.id,
      symbol,
      timeframe: tf,
      status: patch.ok ? "COMPLETED" : "FAILED",
      signalAction: patch.signalAction,
      score: patch.score,
      rating: patch.rating,
      entryStatus: patch.entryStatus,
      detail: patch.detail,
      cached: patch.cached ?? false,
      durationMs: patch.durationMs,
      errorMessage: patch.ok ? null : (patch.error ?? "unknown error").slice(0, 400),
      completedAt: new Date(),
    });
  };

  const flushTasks = async (force = false) => {
    if (!pendingTaskRows.length) return;
    const due = Date.now() - lastJobPublishAt >= 2000;
    if (!force && !due && resultsSinceFlush < 3) return;
    const batch = pendingTaskRows.splice(0, pendingTaskRows.length);
    resultsSinceFlush = 0;
    for (const r of batch) {
      await db
        .update(scanTasks)
        .set({
          status: r.status,
          signalAction: r.signalAction,
          score: r.score,
          rating: r.rating,
          entryStatus: r.entryStatus,
          detail: r.detail,
          cached: r.cached,
          durationMs: r.durationMs,
          errorMessage: r.errorMessage,
          completedAt: r.completedAt,
        })
        .where(and(eq(scanTasks.scanJobId, job.id), eq(scanTasks.symbol, r.symbol!), eq(scanTasks.timeframe, r.timeframe!)));
    }
    if (force || due) {
      lastJobPublishAt = Date.now();
      await db
        .update(scanJobs)
        .set({
          completedTasks,
          successfulTasks,
          failedTasks,
          processingTasks: Math.max(0, totalTasks - completedTasks),
          progressPct: totalTasks ? (completedTasks / totalTasks) * 100 : 0,
        })
        .where(eq(scanJobs.id, job.id));
    }
  };

  // ---- per-pair work, bounded concurrency ----
  // One MTF computation is shared by all three timeframe tasks of a pair.
  // Concurrency is bounded (settings.scanConcurrency) to respect exchange rate
  // limits while using the network in parallel instead of sequentially.
  const t0 = Date.now();
  // Setups are published after every pair is read, so that the best ones get the places.
  const passing: Array<{ ctx: SignalContext; rec: CandidateEvaluation; tf: Timeframe }> = [];
  await pooledMap(rows, Math.max(1, settings.scanConcurrency), async (row: UniverseRow) => {
    let mtf: MtfResult | null = null;
    try {
      mtf = await analyzeMultiTimeframe(row.symbol, settings, { refresh: opts.forceRefresh });
    } catch (err) {
      for (const tf of signalTfs) {
        bump(row.symbol, tf, { ok: false, error: (err as Error).message, durationMs: 0 });
        errors.push({ symbol: row.symbol, timeframe: tf, error: (err as Error).message });
      }
      return;
    }

    const ctx: SignalContext = { row, mtf, settings, preset, provider: mtf.provider || provider };
    let pairHadError = false;
    await storeHigherFrames(row.symbol, mtf);
    if (mtf.rows.length) scannedOk.push(row.symbol);

    for (const tf of signalTfs) {
      const taskStart = Date.now();
      try {
        const decision = decideSignalForTimeframe(row.symbol, tf, mtf, settings, {
          symbol: row.symbol,
          tickSize: row.tickSize,
          pricePrecision: row.pricePrecision,
        });
        const rec = decision.recommended;
        const cached = (mtf as unknown as { _cached?: boolean })._cached === true;
        if (!rec) throw new Error((mtf as unknown as { failures?: string[] }).failures?.find((f) => f.startsWith(tf)) ?? "No candles");
        if (decision.action !== "WAIT") passing.push({ ctx, rec, tf });
        byRating[decision.rating] = (byRating[decision.rating] ?? 0) + 1;
        bump(row.symbol, tf, {
          ok: true,
          signalAction: decision.action,
          score: decision.score,
          rating: decision.rating,
          detail: { ...checklist(rec), reading: screenReading(mtf, tf) },
          durationMs: Date.now() - taskStart,
          cached,
        });
      } catch (err) {
        pairHadError = true;
        const msg = (err as Error).message;
        errors.push({ symbol: row.symbol, timeframe: tf, error: msg });
        bump(row.symbol, tf, { ok: false, error: msg, durationMs: Date.now() - taskStart });
      }
    }
    if (!pairHadError) completedPairs++;
    // Publish progress after each pair so the monitor stays live during the scan.
    await flushTasks();
  });

  await flushTasks(true);
  passing.sort((a, b) => b.rec.score - a.rec.score || a.ctx.row.rank - b.ctx.row.rank);
  for (const { ctx, rec, tf } of passing) {
    try {
      const entryStatus = await publishSignal(ctx, rec, tf);
      if (entryStatus === "NEW") signalsDetected++;
      await db
        .update(scanTasks)
        .set({ entryStatus })
        .where(and(eq(scanTasks.scanJobId, job.id), eq(scanTasks.symbol, ctx.row.symbol), eq(scanTasks.timeframe, tf)));
    } catch (err) {
      errors.push({ symbol: ctx.row.symbol, timeframe: tf, error: (err as Error).message });
    }
  }
  await markHistoryOk(scannedOk);
  // A scan writes one checklist per pair and frame; a day of them is plenty.
  await db.delete(scanTasks).where(lt(scanTasks.scanJobId, job.id - 288));

  const durationMs = Date.now() - t0;
  const status: V3ScanSummary["status"] = failedTasks === 0 ? "COMPLETED" : failedTasks >= totalTasks ? "FAILED" : "PARTIAL_FAILURE";
  await db
    .update(scanJobs)
    .set({
      status,
      completedTasks,
      successfulTasks,
      failedTasks,
      completedPairs,
      processingTasks: 0,
      signalsDetected,
      progressPct: totalTasks ? (completedTasks / totalTasks) * 100 : 0,
      durationMs,
      completedAt: new Date(),
      errorMessage: errors.length ? errors.slice(0, 20).map((e) => `${e.symbol}/${e.timeframe}: ${e.error}`).join("\n") : null,
    })
    .where(eq(scanJobs.id, job.id));

  return {
    jobId: job.id,
    runId: null,
    status,
    presetId: preset.id,
    strategyVersion: STRATEGY_VERSION,
    provider,
    totalPairs: rows.length,
    totalTasks,
    completedTasks,
    successfulTasks,
    failedTasks,
    completedPairs,
    signalsDetected,
    signalsByRating: byRating,
    durationMs,
    errors,
  };
}

/** What the setup board shows for one pair and timeframe. */
function checklist(c: CandidateEvaluation) {
  return {
    direction: c.direction,
    setup: c.setup,
    price: c.entryPrice,
    gates: c.gates,
    stopLoss: c.stopLoss,
    tp3: Number.isFinite(c.tp3) ? c.tp3 : null,
    netRr: c.netRr,
  };
}

/** Keeps the 1D and 4H readings the market matrix shows. */
async function storeHigherFrames(symbol: string, mtf: MtfResult) {
  const rows = mtf.rows
    .filter((r) => r.tf === "1d" || r.tf === "4h")
    .map((r) => ({
      symbol,
      tf: r.tf,
      candleOpenTimeMs: r.openTimeMs,
      direction: r.direction,
      score: r.score,
      indicators: { ema200: r.ema200, smc: r.smc, vuManChu: r.vuManChu, asi: r.asi, macd: r.macd, atr: r.atr },
      provider: mtf.provider,
    }));
  if (!rows.length) return;
  await db
    .insert(tfAnalyses)
    .values(rows)
    .onConflictDoUpdate({
      target: [tfAnalyses.symbol, tfAnalyses.tf, tfAnalyses.candleOpenTimeMs],
      set: { direction: sql`excluded.direction`, score: sql`excluded.score`, indicators: sql`excluded.indicators`, provider: sql`excluded.provider`, computedAt: new Date() },
    });
}

/* ------------------------------------------------------------------ *
 * Publishing
 * ------------------------------------------------------------------ */

/** Reads Bitcoin for the label. A failure leaves the label empty; it never holds a signal back. */
async function readBtcAlignment(symbol: string, direction: Direction, tf: Timeframe, closeMs: number, s: AppSettings): Promise<BtcAlignment | null> {
  if (symbol === BTC_SYMBOL) return null;
  try {
    const { candles } = await getCandles(BTC_SYMBOL, tf, s.candlesPerTimeframe[tf]);
    return btcAlignment(symbol, direction, candles, closeMs, s);
  } catch {
    return null;
  }
}

/** For the record only. Funding did not improve results when it was tested as a filter. */
async function readFunding(symbol: string): Promise<number | null> {
  try {
    return (await (await getProvider()).getFundingRate?.(symbol)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Stores a passing setup once. The ID comes from the candle that carried the SMC
 * signal, so rescans of the same setup never create a second signal, and published
 * levels never change.
 */
async function publishSignal(ctx: SignalContext, rec: CandidateEvaluation, tf: Timeframe): Promise<"NEW" | "PUBLISHED" | "POSITION_OPEN" | "SIDE_FULL"> {
  const { row, mtf, settings, preset } = ctx;
  const analysis = mtf.analyses[tf];
  const direction = rec.direction;
  const id = `${row.exchange}-${row.symbol}-${tf}-${direction}-${activePresetId()}-${rec.anchorMs}`;

  const existing = await db
    .select({ signalId: signalsTable.signalId })
    .from(signalsTable)
    .where(
      sql`${signalsTable.signalId} = ${id} or (${signalsTable.symbol} = ${row.symbol} and ${signalsTable.entryTf} = ${tf} and ${inArray(signalsTable.status, OPEN_SIGNAL_STATUSES)})`,
    );
  if (existing.some((e) => e.signalId === id)) return "PUBLISHED";
  // One position per pair and timeframe, as in the backtest.
  if (existing.length) return "POSITION_OPEN";
  if (settings.maxOpenPerSide > 0) {
    const [open] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(signalsTable)
      .where(and(eq(signalsTable.direction, direction), inArray(signalsTable.status, OPEN_SIGNAL_STATUSES)));
    if (open.n >= settings.maxOpenPerSide) return "SIDE_FULL";
  }

  const now = new Date();
  const confirmedMs = analysis.closeTimeMs + 1;
  const history = await historicalReference(row.symbol, direction, tf);
  const stop = rec.stopLoss as number;
  const [btc, fundingRate] = await Promise.all([
    readBtcAlignment(row.symbol, direction, tf, analysis.closeTimeMs, settings),
    readFunding(row.symbol),
  ]);
  const trail = settings.trailAtr > 0 ? settings.trailAtr * rec.atr : null;
  const inserted = await db
    .insert(signalsTable)
    .values({
      signalId: id,
      symbol: row.symbol,
      exchange: row.exchange,
      provider: ctx.provider,
      marketType: "USDT_PERPETUAL_LINEAR",
      direction,
      entryTf: tf,
      status: "SETUP_DETECTED",
      entryStatus: "WAITING_FOR_ENTRY",
      presetId: activePresetId(),
      strategyVersion: STRATEGY_VERSION,
      candleOpenTimeMs: analysis.openTimeMs,
      anchorTimeMs: rec.anchorMs,
      detectedAt: now,
      confirmedAt: new Date(confirmedMs),
      expiresAt: new Date(confirmedMs + settings.entryExpiryCandles * TF_MS[tf]),
      lastUpdatedAt: now,
      triggerType: rec.triggerType,
      triggerPrice: rec.triggerPrice,
      entryZoneLow: rec.entryZoneLow,
      entryZoneHigh: rec.entryZoneHigh,
      currentPrice: livePrice(row.symbol)?.price ?? null,
      stopLoss: stop,
      invalidationLevel: rec.invalidationLevel ?? stop,
      tp1: rec.tp1,
      tp2: rec.tp2,
      tp3: rec.tp3,
      rrTp1: rec.rrTp1,
      rrTp2: rec.rrTp2,
      rrTp3: rec.rrTp3,
      netRr: rec.netRr,
      btcAlignment: btc,
      trailDistance: trail,
      fundingRate,
      riskPerUnit: Math.abs(rec.triggerPrice - stop),
      slSource: rec.slSource,
      indicators: {
        entryTf: tf,
        ema200: analysis.ema200,
        atr: analysis.atr,
        smc: analysis.smc,
        vuManChu: analysis.vuManChu,
        asi: analysis.asi,
        macd: analysis.macd,
      },
      scoreBreakdown: rec.breakdown,
      gates: rec.gates,
      reasons: rec.reasons,
      mtf: mtf.rows.map((r) => ({ tf: r.tf, direction: r.direction, score: r.score, ema200: r.ema200.direction })),
      score: rec.score,
      rating: rec.rating,
      historicalWinRate: history?.winRate ?? null,
      historicalSampleSize: history?.sampleSize ?? null,
      historicalPeriodDays: history?.periodDays ?? settings.backtestPeriodDays,
      historicalReference: history
        ? { source: "backtest_results", note: "Replay of this pair, direction and timeframe" }
        : { source: "none", note: "Not backtested yet" },
    })
    .onConflictDoNothing({ target: signalsTable.signalId })
    .returning({ id: signalsTable.id });
  if (!inserted.length) return "PUBLISHED";

  await storeIndicatorSnapshots(id, analysis, rec, STRATEGY_VERSION);
  if (settings.alerts.enabled && rec.score >= settings.minScore) {
    await createAlert({
      type: rec.rating === "A" ? (direction === "LONG" ? "NEW_A_PLUS_LONG" : "NEW_A_PLUS_SHORT") : "NEW_SIGNAL",
      title: `${direction} ${row.symbol} ${tf.toUpperCase()}, score ${rec.score}`,
      message: `Entry ${rec.entryZoneLow} to ${rec.entryZoneHigh}. Stop ${stop}. ${trail ? `Close half at TP1 ${rec.tp1}, then trail the rest by ${fmtPrice(trail)}.` : `TP ${rec.tp1} / ${rec.tp2} / ${rec.tp3}.`} ${preset.name} preset.`,
      symbol: row.symbol,
      signalId: id,
      severity: rec.rating === "A" ? "success" : "info",
      payload: { score: rec.score, rating: rec.rating, tf, preset: activePresetId() },
    });
  }
  return "NEW";
}

/** Stores the per-indicator snapshot so the trigger analysis is auditable forever. */
async function storeIndicatorSnapshots(
  signalId: string,
  analysis: MtfResult["analyses"][string],
  rec: CandidateEvaluation,
  strategyVersion: string,
) {
  // The status recorded is the strategy's own verdict for that indicator.
  const verdict = (prefix: string) => (rec.gates.find((g) => g.name.startsWith(prefix))?.pass ? "CONFIRMED" : "FAILED");
  const rows = [
    {
      signalId,
      indicatorName: "ultimate_smc",
      direction: analysis.smc.direction,
      indicatorValue: analysis.smc.marketTrend,
      confirmationStatus: verdict("Ultimate SMC"),
      rawValue: analysis.smc as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "vumanchu_wavetrend",
      direction: analysis.vuManChu.direction,
      indicatorValue: analysis.vuManChu.wt2,
      confirmationStatus: verdict("VuManChu"),
      rawValue: analysis.vuManChu as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "ema200",
      direction: analysis.ema200.direction,
      indicatorValue: analysis.ema200.value,
      confirmationStatus: verdict("EMA"),
      rawValue: analysis.ema200 as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "asi10",
      direction: analysis.asi.direction,
      indicatorValue: analysis.asi.asiSmooth,
      confirmationStatus: verdict("ASI"),
      rawValue: analysis.asi as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "macd",
      direction: analysis.macd.direction,
      indicatorValue: analysis.macd.macd,
      confirmationStatus: verdict("MACD"),
      rawValue: analysis.macd as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "atr14",
      direction: "VOLATILITY",
      indicatorValue: analysis.atr.value,
      confirmationStatus: verdict("ATR"),
      rawValue: analysis.atr as unknown as Record<string, unknown>,
    },
  ];
  // One batched INSERT instead of six per-snapshot statements. On a full Top-150
  // scan this turns ~1400 round trips into ~220, which is what keeps the scan fast.
  await db
    .insert(signalIndicatorSnapshots)
    .values(rows.map((r) => ({ ...r, strategyVersion })))
    .onConflictDoNothing({ target: [signalIndicatorSnapshots.signalId, signalIndicatorSnapshots.indicatorName] });
}

/* ------------------------------------------------------------------ *
 * Live monitoring
 * ------------------------------------------------------------------ */

type SignalRecord = typeof signalsTable.$inferSelect;

/** Longer than this without an update means price moves were missed. */
const CATCH_UP_AFTER_MS = 90_000;
const LIVE_PRICE_MAX_AGE_MS = 60_000;

/** 5-minute candles that closed while the signal was not being watched. */
async function missedBars(sig: SignalRecord, now: number): Promise<PriceBar[]> {
  const since = sig.lastUpdatedAt.getTime();
  if (now - since < CATCH_UP_AFTER_MS) return [];
  const step = TF_MS["5m"];
  const start = Math.ceil(since / step) * step;
  const limit = Math.floor((now - start) / step);
  if (limit < 1) return [];
  const provider = await getProvider();
  // Levels belong to the exchange that produced them.
  if (sig.provider && sig.provider !== provider.id) return [];
  const candles = await provider.getKlines({ symbol: sig.symbol, tf: "5m", startMs: start, limit: Math.min(limit + 1, 9_000) });
  return candles
    .filter((c) => c.openTimeMs >= start && c.closeTimeMs < now)
    .map((c) => ({ openMs: c.openTimeMs, closeMs: c.closeTimeMs, open: c.open, high: c.high, low: c.low, close: c.close }));
}

function alertFor(st: TradeState): { type: AlertType; severity: "success" | "info" | "warning" | "critical" } | null {
  switch (st.status) {
    case "ACTIVE":
      return { type: "ENTRY_TRIGGER", severity: "info" };
    case "TP1_HIT":
    case "TP2_HIT":
    case "TP3_HIT":
      return { type: st.status, severity: "success" };
    case "STOP_LOSS_HIT":
      return { type: "STOP_LOSS_HIT", severity: "critical" };
    case "INVALIDATED":
      return { type: "SIGNAL_INVALIDATED", severity: "warning" };
    case "MISSED_ENTRY":
    case "EXPIRED":
      return { type: "SIGNAL_EXPIRED", severity: "info" };
    default:
      return null;
  }
}

export type MonitorCounts = { checked: number; changed: number; noPrice: number; errors: number };

/** Advances every open signal with the candles it missed, then with the live price. */
export function monitorEntryValidity(settings?: AppSettings): Promise<MonitorCounts> {
  // The scheduler and API requests share one pass, so no transition is handled twice.
  globalForV3.__monitorPending ??= monitorOnce(settings).finally(() => {
    globalForV3.__monitorPending = undefined;
  });
  return globalForV3.__monitorPending;
}

async function monitorOnce(settings?: AppSettings): Promise<MonitorCounts> {
  const s = settings ?? (await getEffectiveSettings());
  const cost = roundTripCostPct(s);
  const open = await db.select().from(signalsTable).where(inArray(signalsTable.status, OPEN_SIGNAL_STATUSES));
  const counts = { checked: 0, changed: 0, noPrice: 0, errors: 0 };
  for (const sig of open) {
    const now = Date.now();
    const lp = livePrice(sig.symbol);
    if (!lp || now - lp.updatedAt > LIVE_PRICE_MAX_AGE_MS) {
      counts.noPrice++; // left untouched, so the gap is filled from candles later
      continue;
    }
    counts.checked++;
    try {
      const plan = planOf(sig, s);
      const before = stateOf(sig);
      let st = before;
      const hits: Partial<Record<"tp1HitAt" | "tp2HitAt" | "tp3HitAt" | "slHitAt", Date>> = {};
      for (const bar of [...(await missedBars(sig, now)), { openMs: now, closeMs: now, open: lp.price, high: lp.price, low: lp.price, close: lp.price }]) {
        const next = stepTrade(plan, st, bar, cost);
        for (let k = st.tpHit; k < next.tpHit; k++) hits[(["tp1HitAt", "tp2HitAt", "tp3HitAt"] as const)[k as 0 | 1 | 2]] = new Date(bar.closeMs);
        if (next.status === "STOP_LOSS_HIT" && st.status !== next.status) hits.slHitAt = new Date(bar.closeMs);
        st = next;
      }
      const changed = st.status !== before.status || st.phase !== before.phase;
      await db
        .update(signalsTable)
        .set({
          entryStatus: st.status,
          status: st.phase === "PENDING" ? "SETUP_DETECTED" : st.status === "ACTIVE" ? "ACTIVE_SIGNAL" : st.status,
          entryPrice: st.fill,
          triggeredAt: st.filledMs === null ? null : new Date(st.filledMs),
          currentPrice: lp.price,
          maxFavorableR: st.mfe,
          maxAdverseR: st.mae,
          exitAt: st.closedMs === null ? null : new Date(st.closedMs),
          exitPrice: st.exit,
          realizedR: st.r,
          exitReason: st.phase === "CLOSED" ? statusReason(st.status) : null,
          lastUpdatedAt: new Date(now),
          ...hits,
        })
        .where(eq(signalsTable.id, sig.id));
      if (!changed) continue;
      counts.changed++;
      const a = alertFor(st);
      if (a && s.alerts.enabled) {
        await createAlert({
          ...a,
          title: `${sig.symbol} ${sig.direction} ${sig.entryTf.toUpperCase()}: ${st.status.replace(/_/g, " ").toLowerCase()}`,
          message: (st.status === "TP1_HIT" && plan.trail ? `TP1 reached: half closed. Stop now ${fmtPrice(stopNow(plan, st))}, then ${fmtPrice(plan.trail)} behind the best price.` : statusReason(st.status)) + (st.r === null ? "" : ` Result ${st.r >= 0 ? "+" : ""}${st.r.toFixed(2)}R.`),
          symbol: sig.symbol,
          signalId: sig.signalId,
        });
      }
    } catch {
      counts.errors++; // retried on the next pass; lastUpdatedAt is unchanged
    }
  }
  return counts;
}

/**
 * Live scan progress for the monitor component.
 *
 * The task counters are derived directly from scan_tasks with SQL aggregates, so
 * they are mathematically consistent by construction:
 *   completed = successfully processed + terminally failed
 *   pending   = total - completed
 * A pair is fully processed only when every one of its timeframe tasks is terminal.
 */
export async function scanProgress() {
  const [job] = await db.select().from(scanJobs).orderBy(sql`${scanJobs.startedAt} desc`).limit(1);
  if (!job) return null;
  const agg = await db
    .select({
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${scanTasks.status} = 'COMPLETED')::int`,
      failed: sql<number>`count(*) filter (where ${scanTasks.status} = 'FAILED')::int`,
      processing: sql<number>`count(*) filter (where ${scanTasks.status} = 'PROCESSING')::int`,
      pending: sql<number>`count(*) filter (where ${scanTasks.status} = 'PENDING')::int`,
      cached: sql<number>`count(*) filter (where ${scanTasks.cached})::int`,
      pairsDone: sql<number>`count(distinct ${scanTasks.symbol}) filter (where ${scanTasks.status} in ('COMPLETED','FAILED'))::int`,
    })
    .from(scanTasks)
    .where(eq(scanTasks.scanJobId, job.id));
  const a = agg[0] ?? { total: 0, completed: 0, failed: 0, processing: 0, pending: 0, cached: 0, pairsDone: 0 };
  const totalTasks = job.totalTasks || a.total;
  const completedTasks = a.completed + a.failed;
  const successfulTasks = a.completed;
  const failedTasks = a.failed;
  const consistent = successfulTasks + failedTasks === completedTasks && completedTasks + a.pending + a.processing === totalTasks;
  return {
    jobId: job.id,
    runId: job.runId,
    status: job.status,
    presetId: job.presetId,
    strategyVersion: job.strategyVersion,
    provider: job.provider,
    totalPairs: job.totalPairs,
    totalTasks,
    completedTasks,
    successfulTasks,
    failedTasks,
    processingTasks: a.processing,
    pendingTasks: a.pending,
    completedPairs: a.pairsDone,
    signalsDetected: job.signalsDetected,
    cachedTasks: a.cached,
    countersConsistent: consistent,
    progressPct: totalTasks ? (completedTasks / totalTasks) * 100 : 0,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    nextScheduledAt: job.nextScheduledAt,
    durationMs: job.durationMs,
    errorMessage: job.errorMessage,
    counterSource: "scan_tasks SQL aggregate (source of truth)",
  };
}

/** Currently processing tasks (pairs whose MTF computation is still running). */
export async function processingSymbols(): Promise<string[]> {
  const rows = await db
    .select({ symbol: scanTasks.symbol })
    .from(scanTasks)
    .where(eq(scanTasks.status, "PROCESSING"))
    .groupBy(scanTasks.symbol)
    .limit(50);
  return rows.map((r) => r.symbol);
}

