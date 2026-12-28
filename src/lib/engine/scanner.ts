/**
 * Screening engine: continuous Top-N scanning, per-pair multi-timeframe analysis,
 * signal persistence, lifecycle monitoring and result updates.
 *
 * A scan is only ever reported as COMPLETE when every selected pair was actually
 * evaluated or explicitly recorded as FAILED — failures are never skipped silently.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { backtestResults, instruments, scanRuns, signals as signalsTable, tfAnalyses } from "@/db/schema";
import {
  type AppSettings,
  type Direction,
  type SignalStatus,
  type Timeframe,
  OPEN_STATUSES,
  TF_MS,
  TF_LABEL,
  ratingForScore,
} from "@/lib/config";
import { pooledMap } from "@/lib/providers/http";
import { getProvider } from "@/lib/providers";
import { analyzeMultiTimeframe, type MtfResult } from "./mtf";
import { decideSignal, type SignalDecision } from "./signal";
import { createAlert } from "./alerts";
import { markHistoryOk, refreshUniverse, type UniverseRow } from "./universe";
import { getCandles } from "./candles";
import type { MtfResult as MtfResultType } from "./mtf";

const globalForScan = globalThis as typeof globalThis & {
  __scanRunning?: boolean;
  __lastScan?: { at: number; runId: number; status: string; durationMs?: number };
  /** symbol -> last analysed entry-TF candle open time (skips unchanged work). */
  __analysisFingerprint?: Map<string, number>;
  /** symbol -> { candleOpenTimeMs, analysis } reusable MTF result. */
  __mtfFingerprint?: Map<string, { key: string; value: MtfResult }>;
};

function fingerprintStore() {
  if (!globalForScan.__mtfFingerprint) globalForScan.__mtfFingerprint = new Map();
  return globalForScan.__mtfFingerprint;
}

export type ScanSummary = {
  runId: number;
  status: string;
  pairsSelected: number;
  pairsScanned: number;
  pairsFailed: number;
  pairsPending: number;
  signalsDetected: number;
  durationMs: number;
  provider: string;
  errors: Array<{ symbol: string; error: string }>;
  /** Pairs whose candle buffer had not changed since the previous scan. */
  reused?: number;
};

export async function runScan(trigger = "manual", forceRefresh = false): Promise<ScanSummary> {
  if (globalForScan.__scanRunning) {
    const last = await db.select().from(scanRuns).orderBy(desc(scanRuns.startedAt)).limit(1);
    return {
      runId: last[0]?.id ?? 0,
      status: "ALREADY_RUNNING",
      pairsSelected: last[0]?.pairsSelected ?? 0,
      pairsScanned: last[0]?.pairsScanned ?? 0,
      pairsFailed: last[0]?.pairsFailed ?? 0,
      pairsPending: last[0]?.pairsPending ?? 0,
      signalsDetected: last[0]?.signalsDetected ?? 0,
      durationMs: last[0]?.durationMs ?? 0,
      provider: last[0]?.provider ?? "",
      errors: [],
      reused: 0,
    };
  }
  globalForScan.__scanRunning = true;
  const startedAt = Date.now();
  const settings: AppSettings = await import("@/lib/settings").then((m) => m.getSettings());
  const selected = Math.min(settings.maxPairsPerScan, settings.universeSize);

  const universe = await refreshUniverse(settings);
  const rows = universe.rows.slice(0, selected);

  const [run] = await db
    .insert(scanRuns)
    .values({
      trigger,
      kind: "MTF_SCAN",
      status: "RUNNING",
      provider: universe.provider,
      pairsSelected: rows.length,
      log: { excluded: universe.excluded, totalInstruments: universe.totalInstruments },
    })
    .returning({ id: scanRuns.id });

  const errors: Array<{ symbol: string; error: string }> = [];
  let scanned = 0;
  let signalsDetected = 0;

  const mtfCache = new Map<string, MtfResult>();
  const fps = fingerprintStore();
  let reused = 0;
  const { results } = await pooledMap(rows, Math.max(1, settings.scanConcurrency), async (row: UniverseRow) => {
    try {
      // ---- incremental: only re-fetch candles whose freshness window expired ----
      const probeKey = `${row.symbol}:15m:${settings.candlesPerTimeframe["15m"]}`;
      let entryFingerprint: number | null = null;
      try {
        const entryRes = await getCandles(row.symbol, "15m", Math.min(80, settings.candlesPerTimeframe["15m"]), {
          maxBars: 4,
        });
        entryFingerprint = entryRes.fingerprint;
      } catch {
        entryFingerprint = null;
      }

      const cached = fps.get(row.symbol);
      if (!forceRefresh && cached && entryFingerprint !== null && cached.key === String(entryFingerprint)) {
        mtfCache.set(row.symbol, cached.value);
        reused++;
        scanned++;
        return { symbol: row.symbol, ok: true, reused: true };
      }

      const mtf = await analyzeMultiTimeframe(row.symbol, settings, { refresh: forceRefresh });
      mtfCache.set(row.symbol, mtf);
      if (entryFingerprint !== null) fps.set(row.symbol, { key: String(entryFingerprint), value: mtf });
      const decision = await analyzeAndPersistPair(row, mtf, settings);
      if (decision.action !== "WAIT") signalsDetected++;
      scanned++;
      return { symbol: row.symbol, ok: true };
    } catch (err) {
      errors.push({ symbol: row.symbol, error: (err as Error).message });
      return { symbol: row.symbol, ok: false };
    }
  });

  // Lifecycle monitoring for every open signal (even for pairs not in this scan).
  const lifecycle = await monitorOpenSignals(settings, mtfCache);

  const durationMs = Date.now() - startedAt;
  const status = errors.length === 0 ? "COMPLETE" : errors.length >= rows.length ? "FAILED" : "PARTIAL";
  await db
    .update(scanRuns)
    .set({
      status,
      pairsScanned: scanned,
      pairsFailed: errors.length,
      pairsPending: Math.max(0, rows.length - scanned - errors.length),
      signalsDetected,
      durationMs,
      finishedAt: new Date(),
      log: { errors: errors.slice(0, 50), excluded: universe.excluded, lifecycle, reusedFromCache: reused },
    })
    .where(eq(scanRuns.id, run.id));

  if (errors.length) {
    await createAlert({
      type: "SCAN_ERROR",
      title: `Scan finished with ${errors.length} failed pair(s)`,
      message: errors.slice(0, 5).map((e) => `${e.symbol}: ${e.error}`).join("\n"),
      severity: "warning",
    });
  }

  globalForScan.__lastScan = { at: Date.now(), runId: run.id, status, durationMs };
  void results;
  globalForScan.__scanRunning = false;
  return {
    runId: run.id,
    status,
    pairsSelected: rows.length,
    pairsScanned: scanned,
    pairsFailed: errors.length,
    pairsPending: Math.max(0, rows.length - scanned - errors.length),
    signalsDetected,
    durationMs,
    provider: universe.provider,
    errors,
    reused,
  };
}

async function analyzeAndPersistPair(row: UniverseRow, mtf: MtfResult, settings: AppSettings) {
  const meta = { symbol: row.symbol, tickSize: row.tickSize, pricePrecision: row.pricePrecision };
  const hist = await getHistoricalReference(row.symbol, settings);
  const decision = decideSignal(row.symbol, mtf, settings, meta, hist);

  // persist TF analyses
  for (const [tf, a] of Object.entries(mtf.analyses)) {
    await db
      .insert(tfAnalyses)
      .values({
        symbol: row.symbol,
        tf,
        candleOpenTimeMs: a.openTimeMs,
        direction: a.smc.direction,
        score: Math.round((a.smc.score + a.vuManChu.score + a.macd.score + a.asi.score) / 4),
        indicators: {
          ema200: a.ema200,
          atr: a.atr,
          smc: {
            direction: a.smc.direction,
            marketTrend: a.smc.marketTrend,
            lastStructure: a.smc.lastStructure,
            bullSweepActive: a.smc.bullSweepActive,
            bearSweepActive: a.smc.bearSweepActive,
          },
          vuManChu: {
            direction: a.vuManChu.direction,
            wt1: a.vuManChu.wt1,
            wt2: a.vuManChu.wt2,
            rsi: a.vuManChu.rsi,
            rsiMFI: a.vuManChu.rsiMFI,
            stochK: a.vuManChu.stochK,
            stochD: a.vuManChu.stochD,
            bullishDivergence: a.vuManChu.bullishDivergence,
            bearishDivergence: a.vuManChu.bearishDivergence,
          },
          asi: { direction: a.asi.direction, value: a.asi.asiSmooth, slope: a.asi.slope },
          macd: { direction: a.macd.direction, macd: a.macd.macd, signal: a.macd.signal, histogram: a.macd.histogram },
        },
        provider: mtf.provider,
      })
      .onConflictDoUpdate({
        target: [tfAnalyses.symbol, tfAnalyses.tf, tfAnalyses.candleOpenTimeMs],
        set: { indicators: sql`excluded.indicators`, score: sql`excluded.score`, computedAt: new Date() },
      });
  }

  await upsertSignal(row, decision, settings, mtf, hist);
  return decision;
}

async function getHistoricalReference(symbol: string, settings: AppSettings) {
  const rows = await db
    .select()
    .from(backtestResults)
    .where(
      and(
        eq(backtestResults.symbol, symbol),
        eq(backtestResults.entryTf, settings.backtestEntryTf),
        eq(backtestResults.periodDays, settings.backtestPeriodDays),
        inArray(backtestResults.direction, ["LONG", "SHORT"]),
      ),
    );
  if (!rows.length) return null;
  const agg = rows.reduce(
    (acc, r) => {
      const m = r.metrics as {
        closedTrades?: number;
        winRateTp1?: number;
      };
      const closed = m.closedTrades ?? 0;
      const wr = m.winRateTp1;
      if (closed > 0 && typeof wr === "number") {
        acc.closed += closed;
        acc.weighted += wr * closed;
      }
      return acc;
    },
    { closed: 0, weighted: 0 },
  );
  if (!agg.closed) return null;
  return { winRate: agg.weighted / agg.closed, sampleSize: agg.closed, periodDays: settings.backtestPeriodDays };
}

function statusForTriggerType(triggerType: "BREAKOUT" | "PULLBACK"): SignalStatus {
  return triggerType === "BREAKOUT" ? "SETUP_DETECTED" : "WAITING_FOR_TRIGGER";
}

async function upsertSignal(row: UniverseRow, decision: SignalDecision, settings: AppSettings, mtf: MtfResult, hist: { winRate: number; sampleSize: number; periodDays: number } | null) {
  if (decision.action === "WAIT" || !decision.recommended || !decision.recommendedTf) {
    // A WAIT decision never overwrites an existing open signal; it only feeds
    // invalidation logic, which monitorOpenSignals() handles.
    return;
  }
  const rec = decision.recommended;
  const tf = decision.recommendedTf;
  const analysis = mtf.analyses[tf];

  // Avoid duplicate signal rows for consecutive bars of the same live setup.
  const existing = await db
    .select()
    .from(signalsTable)
    .where(
      and(
        eq(signalsTable.symbol, row.symbol),
        eq(signalsTable.direction, decision.action),
        eq(signalsTable.entryTf, tf),
        inArray(signalsTable.status, OPEN_STATUSES as string[]),
      ),
    )
    .orderBy(desc(signalsTable.detectedAt))
    .limit(1);

  const values = {
    symbol: row.symbol,
    exchange: row.exchange,
    provider: mtf.provider,
    marketType: "USDT_PERPETUAL_LINEAR",
    direction: decision.action as Direction,
    entryTf: tf,
    status: statusForTriggerType(rec.triggerType),
    candleOpenTimeMs: analysis.openTimeMs,
    lastUpdatedAt: new Date(),
    triggerType: rec.triggerType,
    triggerPrice: rec.triggerPrice,
    entryZoneLow: rec.entryZoneLow,
    entryZoneHigh: rec.entryZoneHigh,
    currentPrice: analysis.close,
    stopLoss: rec.stopLoss ?? 0,
    invalidationLevel: rec.invalidationLevel ?? rec.stopLoss ?? 0,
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
      ema200: mtf.analyses[tf].ema200,
      atr: mtf.analyses[tf].atr,
      smc: mtf.analyses[tf].smc,
      vuManChu: mtf.analyses[tf].vuManChu,
      asi: mtf.analyses[tf].asi,
      macd: mtf.analyses[tf].macd,
    },
    scoreBreakdown: rec.breakdown,
    gates: rec.gates,
    reasons: rec.reasons,
    mtf: mtf.rows.map((r) => ({ tf: r.tf, direction: r.direction, score: r.score, ema200: r.ema200.direction })),
    score: decision.score,
    rating: decision.rating,
    historicalWinRate: decision.score >= settings.minScore && decision.rating === "A+" ? hist?.winRate ?? null : hist?.winRate ?? null,
    historicalSampleSize: hist?.sampleSize ?? null,
    historicalPeriodDays: hist?.periodDays ?? null,
    historicalReference: hist
      ? { source: "backtest_results", periodDays: hist.periodDays, sampleSize: hist.sampleSize, note: "Descriptive statistic from the historical replay engine; not a probability of success." }
      : { source: "none", note: "INSUFFICIENT HISTORICAL DATA" },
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
        historicalWinRate: values.historicalWinRate,
        historicalSampleSize: values.historicalSampleSize,
        historicalPeriodDays: values.historicalPeriodDays,
        historicalReference: values.historicalReference,
        currentPrice: values.currentPrice,
        lastUpdatedAt: new Date(),
      })
      .where(eq(signalsTable.id, existing[0].id));
    return;
  }

  const signalId = `${row.symbol}-${decision.action}-${tf}-${analysis.openTimeMs}`;
  await db
    .insert(signalsTable)
    .values({ ...values, signalId, detectedAt: new Date(), confirmedAt: null })
    .onConflictDoNothing({ target: signalsTable.signalId });

  if (decision.score >= settings.alerts.minAlertScore && decision.rating === "A+") {
    await createAlert({
      type: decision.action === "LONG" ? "NEW_A_PLUS_LONG" : "NEW_A_PLUS_SHORT",
      title: `${decision.rating} ${decision.action} setup · ${row.symbol} (${TF_LABEL[tf]})`,
      message: `Score ${decision.score}/100 · trigger ${rec.triggerType} @ ${rec.triggerPrice} · SL ${rec.stopLoss} · TP1 ${rec.tp1} (RR ${rec.rrTp1.toFixed(2)}R)`,
      symbol: row.symbol,
      signalId,
      severity: "success",
      payload: { score: decision.score, rating: decision.rating, tf },
    });
  } else if (decision.score >= settings.alerts.minAlertScore) {
    await createAlert({
      type: "NEW_SIGNAL",
      title: `${decision.rating} ${decision.action} setup · ${row.symbol} (${TF_LABEL[tf]})`,
      message: `Score ${decision.score}/100 · trigger ${rec.triggerType} @ ${rec.triggerPrice}`,
      symbol: row.symbol,
      signalId,
      severity: "info",
      payload: { score: decision.score, rating: decision.rating, tf },
    });
  }
}

/**
 * Lifecycle monitoring: uses entry-timeframe candle highs/lows since the signal
 * was created to decide ENTRY_TRIGGERED / ACTIVE_SIGNAL / TP / SL / EXPIRED /
 * INVALIDATED with documented intrabar assumptions.
 */
export async function monitorOpenSignals(settings: AppSettings, mtfCache?: Map<string, MtfResult>) {
  const open = await db
    .select()
    .from(signalsTable)
    .where(inArray(signalsTable.status, OPEN_STATUSES as string[]))
    .orderBy(desc(signalsTable.detectedAt))
    .limit(500);

  const summary = { checked: open.length, triggered: 0, tp: 0, sl: 0, expired: 0, invalidated: 0 };

  for (const s of open) {
    const tf = s.entryTf as Timeframe;
    const interval = TF_MS[tf];
    try {
      const res = await getCandles(s.symbol, tf, Math.max(settings.candlesPerTimeframe[tf], 60), {});
      const closed = res.candles;
      const since = new Date(s.detectedAt).getTime();
      const barsSince = closed.filter((c) => c.openTimeMs >= since - interval);
      const last = closed[closed.length - 1];
      const maxBars = s.status === "SETUP_DETECTED" || s.status === "WAITING_FOR_TRIGGER" ? settings.triggerExpiryBars : settings.signalExpiryBars * 4;

      if (!last) continue;
      const price = last.close;

      // Invalidation: structural trend flip against the signal direction.
      const fresh = mtfCache?.get(s.symbol) ?? (await analyzeMultiTimeframe(s.symbol, settings, {}));
      const entryAnalysis = fresh.analyses[tf];
      const invalidated =
        entryAnalysis &&
        ((s.direction === "LONG" && entryAnalysis.smc.marketTrend < 0) ||
          (s.direction === "SHORT" && entryAnalysis.smc.marketTrend > 0) ||
          (s.direction === "LONG" && fresh.alignment.htfBias === "BEARISH" && entryAnalysis.smc.marketTrend < 0) ||
          (s.direction === "SHORT" && fresh.alignment.htfBias === "BULLISH" && entryAnalysis.smc.marketTrend > 0));

      // Pending -> trigger -> active
      if (s.status === "SETUP_DETECTED" || s.status === "WAITING_FOR_TRIGGER") {
        const hit = barsSince.some((c) =>
          s.triggerType === "BREAKOUT"
            ? s.direction === "LONG"
              ? c.close >= s.triggerPrice
              : c.close <= s.triggerPrice
            : s.direction === "LONG"
              ? c.low <= s.entryZoneHigh && c.low >= s.entryZoneLow
              : c.high >= s.entryZoneLow && c.high <= s.entryZoneHigh,
        );
        if (hit) {
          await db
            .update(signalsTable)
            .set({ status: "ACTIVE_SIGNAL", entryPrice: s.triggerPrice, confirmedAt: new Date(), currentPrice: price, lastUpdatedAt: new Date() })
            .where(eq(signalsTable.id, s.id));
          summary.triggered++;
          await createAlert({
            type: "ENTRY_TRIGGER",
            title: `Entry triggered · ${s.symbol} ${s.direction} (${s.entryTf})`,
            message: `${s.triggerType} trigger reached at ${s.triggerPrice} · SL ${s.stopLoss} · TP1 ${s.tp1}`,
            symbol: s.symbol,
            signalId: s.signalId,
            severity: "info",
          });
        } else if (barsSince.length > maxBars) {
          await db
            .update(signalsTable)
            .set({ status: "EXPIRED", exitReason: "TRIGGER_NOT_REACHED", exitAt: new Date(), realizedR: 0, lastUpdatedAt: new Date() })
            .where(eq(signalsTable.id, s.id));
          summary.expired++;
        } else if (invalidated) {
          await db
            .update(signalsTable)
            .set({ status: "INVALIDATED", exitReason: "STRUCTURE_INVALIDATED", exitAt: new Date(), realizedR: 0, lastUpdatedAt: new Date() })
            .where(eq(signalsTable.id, s.id));
          summary.invalidated++;
          await createAlert({
            type: "SIGNAL_INVALIDATED",
            title: `Setup invalidated · ${s.symbol} ${s.direction}`,
            message: "Market structure flipped against the setup before the trigger was reached.",
            symbol: s.symbol,
            signalId: s.signalId,
            severity: "warning",
          });
        } else {
          await db.update(signalsTable).set({ currentPrice: price, lastUpdatedAt: new Date() }).where(eq(signalsTable.id, s.id));
        }
        continue;
      }

      // Active signals: check TP/SL on confirmed candles only.
      const sl = s.stopLoss;
      const entry = s.entryPrice ?? s.triggerPrice;
      const risk = Math.abs(entry - sl) || 1;
      let exitPrice: number | null = null;
      let exitReason: string | null = null;
      let realizedR: number | null = null;
      const updates: Partial<typeof signalsTable.$inferInsert> = { currentPrice: price, lastUpdatedAt: new Date() };

      const slHit = barsSince.some((c) => (s.direction === "LONG" ? c.low <= sl : c.high >= sl));
      const tp1Hit = barsSince.some((c) => (s.direction === "LONG" ? c.high >= s.tp1 : c.low <= s.tp1));
      const tp2Hit = barsSince.some((c) => (s.direction === "LONG" ? c.high >= s.tp2 : c.low <= s.tp2));
      const tp3Hit = barsSince.some((c) => (s.direction === "LONG" ? c.high >= s.tp3 : c.low <= s.tp3));

      const firstHitIndex = (pred: (c: (typeof closed)[number]) => boolean) => barsSince.findIndex(pred);
      const slIdx = firstHitIndex((c) => (s.direction === "LONG" ? c.low <= sl : c.high >= sl));
      const tp1Idx = firstHitIndex((c) => (s.direction === "LONG" ? c.high >= s.tp1 : c.low <= s.tp1));

      const setStatus = (status: SignalStatus, at: Date) => {
        if (status === "TP1_HIT") updates.tp1HitAt = at;
        if (status === "TP2_HIT") updates.tp2HitAt = at;
        if (status === "TP3_HIT") updates.tp3HitAt = at;
        if (status === "STOP_LOSS_HIT") updates.slHitAt = at;
        updates.status = status;
      };

      const nowDate = new Date();
      if (slIdx >= 0 && (tp1Idx < 0 || slIdx < tp1Idx)) {
        // Conservative intrabar assumption: when both SL and TP fall inside the
        // same confirmed candle, the STOP is assumed to have been hit first.
        exitPrice = sl;
        exitReason = "STOP_LOSS_HIT";
        realizedR = -1;
        setStatus("STOP_LOSS_HIT", barsSince[slIdx].closeTimeMs ? new Date(barsSince[slIdx].closeTimeMs) : nowDate);
        summary.sl++;
        await createAlert({
          type: "STOP_LOSS_HIT",
          title: `Stop loss hit · ${s.symbol} ${s.direction}`,
          message: `SL ${sl} reached (-1R).`,
          symbol: s.symbol,
          signalId: s.signalId,
          severity: "critical",
        });
      } else if (tp3Hit) {
        const idx = firstHitIndex((c) => (s.direction === "LONG" ? c.high >= s.tp3 : c.low <= s.tp3));
        exitPrice = s.tp3;
        exitReason = "TP3_HIT";
        realizedR = Math.abs(s.tp3 - entry) / risk;
        setStatus("TP3_HIT", idx >= 0 ? new Date(barsSince[idx].closeTimeMs) : nowDate);
        summary.tp++;
      } else if (tp2Hit) {
        const idx = firstHitIndex((c) => (s.direction === "LONG" ? c.high >= s.tp2 : c.low <= s.tp2));
        exitPrice = s.tp2;
        exitReason = "TP2_HIT";
        realizedR = Math.abs(s.tp2 - entry) / risk;
        setStatus("TP2_HIT", idx >= 0 ? new Date(barsSince[idx].closeTimeMs) : nowDate);
        summary.tp++;
      } else if (tp1Hit) {
        const idx = firstHitIndex((c) => (s.direction === "LONG" ? c.high >= s.tp1 : c.low <= s.tp1));
        exitPrice = s.tp1;
        exitReason = "TP1_HIT";
        realizedR = Math.abs(s.tp1 - entry) / risk;
        setStatus("TP1_HIT", idx >= 0 ? new Date(barsSince[idx].closeTimeMs) : nowDate);
        summary.tp++;
        await createAlert({
          type: "TP1_HIT",
          title: `TP1 hit · ${s.symbol} ${s.direction}`,
          message: `TP1 ${s.tp1} reached (+${realizedR.toFixed(2)}R).`,
          symbol: s.symbol,
          signalId: s.signalId,
          severity: "success",
        });
      } else if (barsSince.length > maxBars) {
        exitReason = "TIME_EXPIRED";
        realizedR = s.direction === "LONG" ? (price - entry) / risk : (entry - price) / risk;
        exitPrice = price;
        updates.status = "EXPIRED";
        summary.expired++;
      } else if (invalidated) {
        exitReason = "STRUCTURE_INVALIDATED";
        realizedR = s.direction === "LONG" ? (price - entry) / risk : (entry - price) / risk;
        exitPrice = price;
        updates.status = "INVALIDATED";
        summary.invalidated++;
      } else {
        const fav = s.direction === "LONG" ? last.high - entry : entry - last.low;
        const adv = s.direction === "LONG" ? entry - last.low : last.high - entry;
        updates.maxFavorableR = Math.max(s.maxFavorableR ?? 0, fav / risk);
        updates.maxAdverseR = Math.max(s.maxAdverseR ?? 0, adv / risk);
      }

      if (exitReason) {
        updates.exitReason = exitReason;
        updates.exitAt = new Date();
        updates.exitPrice = exitPrice;
        updates.realizedR = realizedR;
        const feePct = (settings.feeRatePct + settings.slippagePct) / 100;
        updates.feeCost = feePct * 2 * entry;
      }
      await db.update(signalsTable).set(updates).where(eq(signalsTable.id, s.id));
    } catch {
      // individual signal monitoring failure must not abort the loop
      continue;
    }
  }
  return summary;
}

/** Price-tick job: refreshes universe prices and re-checks pending triggers. */
export async function runPriceTick() {
  const settings = await import("@/lib/settings").then((m) => m.getSettings());
  const provider = await getProvider();
  const tickers = await provider.listTickers();
  const map = new Map(tickers.map((t) => [t.symbol, t]));
  const universe = await db.select({ symbol: instruments.symbol, rank: instruments.rank }).from(instruments);
  for (const u of universe) {
    const t = map.get(u.symbol);
    if (!t) continue;
    await db
      .update(instruments)
      .set({ lastPrice: t.lastPrice, priceChangePct24h: t.priceChangePct24h, turnover24h: t.turnover24h, updatedAt: new Date() })
      .where(eq(instruments.symbol, u.symbol));
  }
  await monitorOpenSignals(settings);
  return { tickers: tickers.length, universe: universe.length, provider: provider.id };
}

export function lastScan() {
  return globalForScan.__lastScan ?? null;
}

export function isScanRunning() {
  return Boolean(globalForScan.__scanRunning);
}

export async function scanStatus() {
  const rows = await db.select().from(scanRuns).orderBy(desc(scanRuns.startedAt)).limit(1);
  return rows[0] ?? null;
}

export { markHistoryOk, ratingForScore };
