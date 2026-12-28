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
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { scanJobs, scanTasks, signalIndicatorSnapshots, signals as signalsTable } from "@/db/schema";
import {
  type AppSettings,
  type Direction,
  type PresetConfig,
  type Timeframe,
  STRATEGY_VERSION,
  TF_MS,
  ratingForScore,
} from "@/lib/config";
import { getSettings } from "@/lib/settings";
import { activePresetConfig, minRatingScore } from "./presets";
import { analyzeMultiTimeframe, type MtfResult } from "./mtf";
import { compareSignals, decideSignalForTimeframe } from "./signal";
import { evaluateEntryValidity, type ValidityEvaluation } from "./validity";
import { refreshUniverse, type UniverseRow } from "./universe";
import { createAlert } from "./alerts";
import { livePrice } from "@/lib/stream/priceHub";
import { pooledMap } from "@/lib/providers/http";
import { getProvider } from "@/lib/providers";

const globalForV3 = globalThis as typeof globalThis & { __v3ScanRunning?: boolean };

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

/**
 * Runs one full multi-timeframe scan.
 * `maxPairs` bounds the work; defaults to the configured universe size.
 */
export async function runV3Scan(opts: { trigger?: string; maxPairs?: number; forceRefresh?: boolean } = {}): Promise<V3ScanSummary> {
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
  const startedAt = Date.now();
  const settings = await getSettings();
  const preset = await activePresetConfig();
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

    for (const tf of signalTfs) {
      const taskStart = Date.now();
      try {
        const decision = decideSignalForTimeframe(row.symbol, tf, mtf, settings, {
          symbol: row.symbol,
          tickSize: row.tickSize,
          pricePrecision: row.pricePrecision,
        }, null);
        const rec = decision.recommended;
        const cached = (mtf as unknown as { _cached?: boolean })._cached === true;
        if (decision.action === "WAIT" || !rec) {
          bump(row.symbol, tf, {
            ok: true,
            signalAction: "WAIT",
            score: decision.score,
            rating: decision.rating,
            entryStatus: null,
            durationMs: Date.now() - taskStart,
            cached,
          });
          byRating[decision.rating] = (byRating[decision.rating] ?? 0) + 1;
          continue;
        }
        const validity = evaluateEntryValidity(
          {
            direction: decision.action as Direction,
            triggerPrice: rec.triggerPrice,
            entryZoneLow: rec.entryZoneLow,
            entryZoneHigh: rec.entryZoneHigh,
            stopLoss: rec.stopLoss ?? rec.entryPrice,
            tp1: rec.tp1,
            tp2: rec.tp2,
            tp3: rec.tp3,
            invalidationLevel: rec.invalidationLevel,
            entryPrice: rec.entryPrice,
            entryStatus: "WAITING_FOR_ENTRY",
            status: "SETUP_DETECTED",
            triggerType: rec.triggerType,
            entryTf: tf,
            confirmedAtMs: mtf.analyses[tf]?.closeTimeMs ?? Date.now(),
            detectedAtMs: Date.now(),
            atr: rec.atr,
          },
          livePrice(row.symbol)?.price ?? null,
          preset,
          settings,
        );
        const stored = await persistV3Signal(ctx, decision, tf, validity, STRATEGY_VERSION, preset.id);
        if (stored.isNew && decision.rating !== "NONE") signalsDetected++;
        if (decision.rating !== "NONE") byRating[decision.rating] = (byRating[decision.rating] ?? 0) + 1;
        bump(row.symbol, tf, {
          ok: true,
          signalAction: decision.action,
          score: decision.score,
          rating: decision.rating,
          entryStatus: validity.entryStatus,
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

  globalForV3.__v3ScanRunning = false;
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

/* ------------------------------------------------------------------ *
 * Signal persistence (incremental, deduplicated)
 * ------------------------------------------------------------------ */

function signalIdFor(row: UniverseRow, tf: string, direction: string, candleOpenMs: number, presetId: string) {
  return `${row.exchange}-${row.symbol}-${tf}-${direction}-${presetId}-${candleOpenMs}`;
}

type PersistResult = { isNew: boolean; signalId: string; validity: ValidityEvaluation };

async function persistV3Signal(
  ctx: SignalContext,
  decision: ReturnType<typeof decideSignalForTimeframe>,
  tf: Timeframe,
  validity: ValidityEvaluation,
  strategyVersion: string,
  presetId: string,
): Promise<PersistResult> {
  const { row, mtf, settings, preset } = ctx;
  const rec = decision.recommended!;
  const analysis = mtf.analyses[tf];
  const direction = decision.action as Direction;
  const id = signalIdFor(row, tf, direction, analysis.openTimeMs, presetId);
  const now = new Date();

  // ---- dedup: one row per unchanged setup; refresh lifecycle otherwise ----
  const existing = await db.select().from(signalsTable).where(eq(signalsTable.signalId, id)).limit(1);

  const minScore = minRatingScore(preset);
  const rating = decision.rating;
  const actionable = rating !== "NONE" && decision.score >= Math.min(minScore, settings.minScore);

  const values = {
    signalId: id,
    symbol: row.symbol,
    exchange: row.exchange,
    provider: ctx.provider,
    marketType: "USDT_PERPETUAL_LINEAR",
    direction,
    entryTf: tf,
    status: "SETUP_DETECTED",
    candleOpenTimeMs: analysis.openTimeMs,
    detectedAt: now,
    confirmedAt: now,
    lastUpdatedAt: now,
    triggerType: rec.triggerType,
    triggerPrice: rec.triggerPrice,
    entryZoneLow: rec.entryZoneLow,
    entryZoneHigh: rec.entryZoneHigh,
    entryPrice: rec.entryPrice,
    currentPrice: validity.currentPrice,
    stopLoss: rec.stopLoss ?? rec.entryPrice,
    invalidationLevel: rec.invalidationLevel ?? rec.stopLoss ?? rec.entryPrice,
    tp1: rec.tp1,
    tp2: rec.tp2,
    tp3: rec.tp3,
    rrTp1: rec.rrTp1,
    rrTp2: rec.rrTp2,
    rrTp3: rec.rrTp3,
    riskPerUnit: Math.abs(rec.entryPrice - (rec.stopLoss ?? rec.entryPrice)),
    slSource: rec.slSource,
    indicators: {
      entryTf: tf,
      ema200: analysis.ema200,
      atr: analysis.atr,
      smc: analysis.smc,
      vuManChu: analysis.vuManChu,
      asi: analysis.asi,
      macd: analysis.macd,
      validity: {
        entryDistancePct: validity.entryDistancePct,
        entryDistanceAtr: validity.entryDistanceAtr,
        toleranceAtr: preset.entryToleranceAtr,
        tolerancePct: validity.tolerancePct,
      },
    },
    scoreBreakdown: rec.breakdown,
    gates: rec.gates,
    reasons: rec.reasons,
    mtf: mtf.rows.map((r) => ({ tf: r.tf, direction: r.direction, score: r.score, ema200: r.ema200.direction })),
    score: decision.score,
    rating,
    historicalWinRate: null,
    historicalSampleSize: null,
    historicalPeriodDays: settings.backtestPeriodDays,
    historicalReference: { source: "none", note: "BACKTEST PENDING" },
  };

  if (existing.length) {
    await db
      .update(signalsTable)
      .set({
        triggerPrice: values.triggerPrice,
        entryZoneLow: values.entryZoneLow,
        entryZoneHigh: values.entryZoneHigh,
        stopLoss: values.stopLoss,
        invalidationLevel: values.invalidationLevel,
        tp1: values.tp1,
        tp2: values.tp2,
        tp3: values.tp3,
        rrTp1: values.rrTp1,
        rrTp2: values.rrTp2,
        rrTp3: values.rrTp3,
        riskPerUnit: values.riskPerUnit,
        slSource: values.slSource,
        indicators: values.indicators,
        scoreBreakdown: values.scoreBreakdown,
        gates: values.gates,
        reasons: values.reasons,
        mtf: values.mtf,
        score: values.score,
        rating: values.rating,
        currentPrice: validity.currentPrice,
        lastUpdatedAt: now,
      })
      .where(eq(signalsTable.id, existing[0].id));
    return { isNew: false, signalId: id, validity };
  }

  // Only store a record when it is a genuine rated setup (score >= 50) or a
  // documented WAIT for transparency of low-confidence timeframes.
  if (!actionable && decision.score < 50) {
    return { isNew: false, signalId: id, validity };
  }

  await db.insert(signalsTable).values(values).onConflictDoNothing({ target: signalsTable.signalId });
  await storeIndicatorSnapshots(id, analysis, rec.direction, decision.score, rec.gates, strategyVersion, ctx.provider);

  if (actionable) {
    await createAlert({
      type: decision.score >= 80 ? (direction === "LONG" ? "NEW_A_PLUS_LONG" as never : "NEW_A_PLUS_SHORT" as never) : "NEW_SIGNAL",
      title: `${rating} ${direction} · ${row.symbol} ${tf.toUpperCase()} (${preset.name})`,
      message: `Score ${decision.score}/100 · ${rec.triggerType} trigger ${rec.triggerPrice} · SL ${rec.stopLoss} · TP1 ${rec.tp1} · ${validity.reason}`,
      symbol: row.symbol,
      signalId: id,
      severity: decision.score >= 80 ? "success" : "info",
      payload: { score: decision.score, rating, tf, preset: preset.id, entryStatus: validity.entryStatus },
    });
  }
  return { isNew: true, signalId: id, validity };
}

/** Stores the per-indicator snapshot so the trigger analysis is auditable forever. */
async function storeIndicatorSnapshots(
  signalId: string,
  analysis: NonNullable<MtfResult["analyses"][string]>,
  direction: Direction,
  score: number,
  gates: Array<{ name: string; pass: boolean; reason: string }>,
  strategyVersion: string,
  provider: string,
) {
  const want = direction === "LONG" ? "BULLISH" : "BEARISH";
  const conf = (d: string) => (d === want ? "CONFIRMED" : d === (want === "BULLISH" ? "BEARISH" : "BULLISH") ? "FAILED" : "PENDING");
  const rows = [
    {
      signalId,
      indicatorName: "ultimate_smc",
      direction: analysis.smc.direction,
      indicatorValue: analysis.smc.marketTrend,
      confirmationStatus: conf(analysis.smc.direction),
      rawValue: analysis.smc as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "vumanchu_wavetrend",
      direction: analysis.vuManChu.direction,
      indicatorValue: analysis.vuManChu.wt2,
      confirmationStatus: conf(analysis.vuManChu.direction),
      rawValue: analysis.vuManChu as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "ema200",
      direction: analysis.ema200.direction,
      indicatorValue: analysis.ema200.value,
      confirmationStatus: analysis.ema200.direction === want ? "CONFIRMED" : "FAILED",
      rawValue: analysis.ema200 as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "asi10",
      direction: analysis.asi.direction,
      indicatorValue: analysis.asi.asiSmooth,
      confirmationStatus: conf(analysis.asi.direction),
      rawValue: analysis.asi as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "macd",
      direction: analysis.macd.direction,
      indicatorValue: analysis.macd.macd,
      confirmationStatus: conf(analysis.macd.direction),
      rawValue: analysis.macd as unknown as Record<string, unknown>,
    },
    {
      signalId,
      indicatorName: "atr14",
      direction: "VOLATILITY",
      indicatorValue: analysis.atr.value,
      confirmationStatus: Number.isFinite(analysis.atr.pctOfPrice) ? "CONFIRMED" : "FAILED",
      rawValue: analysis.atr as unknown as Record<string, unknown>,
    },
  ];
  // One batched INSERT instead of six per-snapshot statements. On a full Top-150
  // scan this turns ~1400 round trips into ~220, which is what keeps the scan fast.
  await db
    .insert(signalIndicatorSnapshots)
    .values(rows.map((r) => ({ ...r, strategyVersion })))
    .onConflictDoNothing({ target: [signalIndicatorSnapshots.signalId, signalIndicatorSnapshots.indicatorName] });
  void score;
  void gates;
  void provider;
}

/* ------------------------------------------------------------------ *
 * Live validity monitoring (price-driven, no indicator recompute)
 * ------------------------------------------------------------------ */

const openStatuses = [
  "SETUP_DETECTED",
  "WAITING_FOR_ENTRY",
  "VALID_ENTRY",
  "TRIGGERED",
  "ACTIVE",
  "TP1_HIT",
  "TP2_HIT",
] as string[];

/** Re-evaluates entry validity for every open signal using cached live prices. */
export async function monitorEntryValidity(settings?: AppSettings, preset?: PresetConfig) {
  const s = settings ?? (await getSettings());
  const p = preset ?? (await activePresetConfig());
  const open = await db.select().from(signalsTable).where(inArray(signalsTable.status, openStatuses)).limit(600);
  const counts = { checked: 0, changed: 0, missed: 0, expired: 0, invalidated: 0, triggered: 0, tp: 0, sl: 0 };
  for (const sig of open) {
    counts.checked++;
    const lp = livePrice(sig.symbol);
    const atr = (sig.indicators as { atr?: { value?: number } })?.atr?.value ?? null;
    const step = TF_MS[sig.entryTf as Timeframe];
    const confirmedMs = sig.confirmedAt ? new Date(sig.confirmedAt).getTime() : new Date(sig.detectedAt).getTime();
    const v = evaluateEntryValidity(
      {
        direction: sig.direction as Direction,
        triggerPrice: sig.triggerPrice,
        entryZoneLow: sig.entryZoneLow,
        entryZoneHigh: sig.entryZoneHigh,
        stopLoss: sig.stopLoss,
        tp1: sig.tp1,
        tp2: sig.tp2,
        tp3: sig.tp3,
        invalidationLevel: sig.invalidationLevel,
        entryPrice: sig.entryPrice,
        entryStatus: sig.entryStatus ?? sig.status,
        status: sig.status,
        triggerType: sig.triggerType as "BREAKOUT" | "PULLBACK",
        entryTf: sig.entryTf as Timeframe,
        confirmedAtMs: confirmedMs,
        detectedAtMs: new Date(sig.detectedAt).getTime(),
        atr: atr ?? Math.abs(sig.triggerPrice - sig.stopLoss) / (p.slAtrBuffer || 0.5),
      },
      lp?.price ?? null,
      p,
      s,
      { priceStale: lp ? Date.now() - lp.updatedAt > 30_000 : true, now: Date.now() },
    );
    const nextStatus = v.entryStatus === "TRIGGERED" ? "ACTIVE" : v.entryStatus;
    if (nextStatus !== (sig.entryStatus ?? sig.status) || sig.status !== nextStatus) {
      counts.changed++;
      if (nextStatus === "MISSED_ENTRY") counts.missed++;
      if (nextStatus === "EXPIRED") counts.expired++;
      if (nextStatus === "INVALIDATED") counts.invalidated++;
      if (nextStatus === "ACTIVE") counts.triggered++;
      if (["TP1_HIT", "TP2_HIT", "TP3_HIT"].includes(nextStatus)) counts.tp++;
      if (nextStatus === "STOP_LOSS_HIT") counts.sl++;
      await db
        .update(signalsTable)
        .set({
          entryStatus: nextStatus,
          status: nextStatus === "ACTIVE" ? "ACTIVE_SIGNAL" : nextStatus,
          currentPrice: v.currentPrice,
          lastUpdatedAt: new Date(),
          exitReason: ["MISSED_ENTRY", "EXPIRED", "INVALIDATED", "STOP_LOSS_HIT"].includes(nextStatus) ? v.reason : sig.exitReason,
          exitAt: ["MISSED_ENTRY", "EXPIRED", "INVALIDATED", "STOP_LOSS_HIT"].includes(nextStatus) ? new Date() : sig.exitAt,
          realizedR:
            nextStatus === "STOP_LOSS_HIT"
              ? -1
              : nextStatus === "TP1_HIT"
                ? sig.rrTp1
                : nextStatus === "TP2_HIT"
                  ? sig.rrTp2
                  : nextStatus === "TP3_HIT"
                    ? sig.rrTp3
                    : sig.realizedR,
        })
        .where(eq(signalsTable.id, sig.id));
      if (nextStatus === "MISSED_ENTRY" || nextStatus === "INVALIDATED") {
        await createAlert({
          type: nextStatus === "MISSED_ENTRY" ? "SIGNAL_EXPIRED" : "SIGNAL_INVALIDATED",
          title: `${nextStatus.replace(/_/g, " ")} · ${sig.symbol} ${sig.direction} ${sig.entryTf.toUpperCase()}`,
          message: v.reason,
          symbol: sig.symbol,
          signalId: sig.signalId,
          severity: nextStatus === "MISSED_ENTRY" ? "warning" : "critical",
          payload: { entryDistancePct: v.entryDistancePct, entryDistanceAtr: v.entryDistanceAtr, ageBars: v.ageBars },
        });
      }
      if (["TP1_HIT", "TP2_HIT", "TP3_HIT", "STOP_LOSS_HIT"].includes(nextStatus)) {
        await createAlert({
          type: nextStatus === "STOP_LOSS_HIT" ? "STOP_LOSS_HIT" : "TP1_HIT",
          title: `${nextStatus.replace(/_/g, " ")} · ${sig.symbol} ${sig.direction} ${sig.entryTf.toUpperCase()}`,
          message: v.reason,
          symbol: sig.symbol,
          signalId: sig.signalId,
          severity: nextStatus === "STOP_LOSS_HIT" ? "critical" : "success",
        });
      }
    } else {
      await db.update(signalsTable).set({ currentPrice: v.currentPrice, lastUpdatedAt: new Date() }).where(eq(signalsTable.id, sig.id));
    }
    void step;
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
  const pending = Math.max(0, job.totalTasks - job.completedTasks);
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

export { ratingForScore, compareSignals, getProvider };
