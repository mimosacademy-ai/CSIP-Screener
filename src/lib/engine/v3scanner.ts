/**
 * MULTI-TIMEFRAME SCANNER.
 *
 * Every full scan evaluates all selected pairs on each signal timeframe of the active
 * preset (150 pairs on 15m, 1h and 4h). Each pair and timeframe is one task in
 * scan_tasks, so the live monitor can report exact progress.
 *
 * Every setup that meets the conditions then goes to the agent panel together with its live
 * order book, and so do the best incomplete ones. Only a setup the panel approves is published.
 * What happened to each chart is counted and stored with the scan (diagnostics.ts).
 *
 * Performance rules honoured here:
 *  - a reading is reused while neither its candles nor the settings changed (frame.ts)
 *  - higher-timeframe context (1D / 4H / 1H) is fetched once per pair and shared
 *    by all three tasks for that pair
 *  - entry validity is evaluated with the live price, never by re-running indicators
 */
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { marketSnapshots, paperTrades, scanJobs, scanTasks, signalCandidates, signalIndicatorSnapshots, signals as signalsTable, tfAnalyses } from "@/db/schema";
import {
  type AppSettings,
  type Direction,
  isActiveSignalTimeframe,
  type PresetConfig,
  type Timeframe,
  OPEN_SIGNAL_STATUSES,
  TF_MS,
} from "@/lib/config";
import { getEffectiveSettings, rulesByTimeframe } from "./presets";
import { analyzeMultiTimeframe, EXCHANGE_CHANGED, type MtfResult } from "./mtf";
import { screenReading } from "./reading";
import { decideSignalForTimeframe, evaluateCandidate, type CandidateEvaluation } from "./signal";
import { planOf, stateOf, statusReason } from "./validity";
import { historicalReference } from "./backtest";
import { BTC_SYMBOL, btcAlignment, btcCorrelationGuard, type BtcAlignment, type BtcCorrelationGuard, type BtcPortfolioPosition } from "./btc";
import { flushCandles, getCandles, pruneCandles } from "./candles";
import { fmtPrice } from "./confluence";
import { decideRisk } from "@/lib/agents/risk";
import { diagnose, mustJudge, type PairReading, type ScanReport } from "./diagnostics";
import { HTF_CONTEXT } from "./confluence";
import type { Snapshot } from "@/lib/agents/types";
import { signalLight, type SignalLight } from "@/db/light";
import { forgetAnswers } from "@/lib/answers";
import { log } from "@/lib/health";
import { breadthOf, type MarketState, observeMarket } from "@/lib/intel/market";
import { emit } from "@/lib/intel/orchestrator";
import type { MarketRegime } from "@/lib/intel/regime";
import { recordSignalLatency } from "@/lib/metrics";
import type { MarketFlow } from "@/lib/providers/flow";
import { executableQuantity } from "@/lib/providers/linearIntegrity";
import { buildSnapshot, consider, dataProblems, expireCandidates, marketView } from "./candidates";
import { advance, statesOf } from "./lifecycle";
import { decideMonitorSnapshot, indexMonitorSnapshots, SNAPSHOT_UNAVAILABLE_FROM, type MonitorSnapshot } from "./monitorSnapshot";
import { accountState, invalidPaperCommitment, OVER_LIMIT, paperFillVeto, readAccountCommitments, syncPaper, withPaperAccount } from "./paper";
import { evaluateBtcGuard, evaluatePreparedBtcGuard, prepareBtcGuard } from "./btcGuard";
import { renewRecent, setupId } from "./recent";
import { levelProblem, stepTrade, stopNow, type PriceBar, type TradeState } from "./trade";
import { markHistoryOk, refreshUniverse, type UniverseRow } from "./universe";
import { evidenceEn } from "@/lib/evidence";
import { createAlert, type AlertType } from "./alerts";
import { followElsewhere, livePriceOn, setUrgentSymbols, takeRanges } from "@/lib/stream/priceHub";
import { pooledMap } from "@/lib/providers/http";
import { getProvider } from "@/lib/providers";
import { providerById } from "@/lib/providers/registry";
import { evaluateSignalApproval, prepareSignalApproval, productionKillSwitchStore } from "./approvalPipeline";
import { buildDecisionContext, persistIfApproved } from "@/lib/v3/productionApproval";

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
  presetId: string;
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
      strategyVersion: j?.strategyVersion ?? "",
      provider: j?.provider ?? "",
      totalPairs: j?.totalPairs ?? 0,
      totalTasks: j?.totalTasks ?? 0,
      completedTasks: j?.completedTasks ?? 0,
      successfulTasks: j?.successfulTasks ?? 0,
      failedTasks: j?.failedTasks ?? 0,
      completedPairs: j?.completedPairs ?? 0,
      signalsDetected: j?.signalsDetected ?? 0,
      signalsByRating: { "A+": 0, A: 0, B: 0, NONE: 0 },
      durationMs: j?.durationMs ?? 0,
      errors: [],
    };
  }
  globalForV3.__v3ScanRunning = true;
  try {
    const first = await scanOnce(opts);
    // The pairs belong to the exchange that was active at the start. After a change they are read again from the new one.
    return first.failedTasks > 0 && first.provider !== (await getProvider()).id ? await scanOnce(opts) : first;
  } finally {
    globalForV3.__v3ScanRunning = false;
  }
}

async function scanOnce(opts: ScanOptions): Promise<V3ScanSummary> {
  // Every timeframe is judged by its own preset on every scan. What a page shows or which preset is chosen stops none of them.
  const rules = await rulesByTimeframe({ production: true });
  // Pairs, limits and indicators are shared, so a chart is read and computed once for all three.
  const settings = await getEffectiveSettings();
  const signalTfs = Object.keys(rules) as Timeframe[];
  const presetNames = Object.values(rules).map((r) => r.presetId).join("+");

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
      presetId: presetNames,
      strategyVersion: settings.strategyVersion,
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
  const byRating: Record<string, number> = { "A+": 0, A: 0, B: 0, NONE: 0 };
  const readings: PairReading[] = [];
  const sources: Record<string, number> = {};
  let newestClose = 0;
  const charts: Partial<Record<Timeframe, Array<{ regime: MarketRegime; emaSide: number }>>> = {};
  const btcRegime: MarketState["btc"] = {};
  let slowestChartMs = 0;

  // Task rows are accumulated per pair and written in ONE batched statement; the
  // job counter row is republished at most every 2 s. The previous per-task writes
  // (900 UPDATE round trips for 150 pairs) dominated the scan wall time. The live
  // monitor derives authoritative counters from scan_tasks regardless.
  const pendingTaskRows: Array<typeof scanTasks.$inferInsert> = [];
  const higherFrames: Array<typeof tfAnalyses.$inferInsert> = [];
  let lastJobPublishAt = 0;

  const bump = (symbol: string, tf: string, patch: Partial<typeof scanTasks.$inferInsert> & { ok: boolean; error?: string; cached?: boolean }) => {
    completedTasks++;
    if (patch.ok) successfulTasks++;
    else failedTasks++;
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
    if (!force && !due) return;
    const batch = pendingTaskRows.splice(0, pendingTaskRows.length);
    // The rows exist already, so this only ever updates them: one statement however many there are.
    await db
      .insert(scanTasks)
      .values(batch)
      .onConflictDoUpdate({
        target: [scanTasks.scanJobId, scanTasks.symbol, scanTasks.timeframe],
        set: {
          status: sql`excluded.status`,
          signalAction: sql`excluded.signal_action`,
          score: sql`excluded.score`,
          rating: sql`excluded.rating`,
          entryStatus: sql`excluded.entry_status`,
          detail: sql`excluded.detail`,
          cached: sql`excluded.cached`,
          durationMs: sql`excluded.duration_ms`,
          errorMessage: sql`excluded.error_message`,
          completedAt: sql`excluded.completed_at`,
        },
      });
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
  // Setups are judged after every pair is read, so that the best ones get the places.
  const found: Found[] = [];
  const market = await readMarket(settings);
  await pooledMap(rows, Math.max(1, settings.scanConcurrency), async (row: UniverseRow) => {
    const chartStart = Date.now();
    let mtf: MtfResult | null = null;
    try {
      if ((await getProvider()).id !== row.provider) throw new Error(EXCHANGE_CHANGED);
      mtf = await analyzeMultiTimeframe(row.symbol, settings, { refresh: opts.forceRefresh });
      if (mtf.provider && mtf.provider !== row.provider) throw new Error(EXCHANGE_CHANGED);
    } catch (err) {
      for (const tf of signalTfs) {
        readings.push({ symbol: row.symbol, tf, rec: null, error: (err as Error).message, frames: {}, needed: [] });
        bump(row.symbol, tf, { ok: false, error: (err as Error).message, durationMs: 0 });
        errors.push({ symbol: row.symbol, timeframe: tf, error: (err as Error).message });
      }
      return;
    }

    const context = (tf: Timeframe): SignalContext => ({ row, mtf: mtf as MtfResult, ...rules[tf], provider: (mtf as MtfResult).provider || provider });
    let pairHadError = false;
    higherFrames.push(...newHigherFrames(row.symbol, mtf));
    if (mtf.rows.length) scannedOk.push(row.symbol);
    for (const [tf, a] of Object.entries(mtf.analyses) as Array<[Timeframe, MtfResult["analyses"][Timeframe]]>) {
      if (!a.intel) continue;
      (charts[tf] ??= []).push({ regime: a.intel.regime, emaSide: a.emaSide });
      if (row.symbol === BTC_SYMBOL) btcRegime[tf] = a.intel;
    }
    for (const src of Object.values(mtf.sources)) sources[src] = (sources[src] ?? 0) + 1;
    const frames = Object.fromEntries(mtf.rows.map((r) => [r.tf, { stale: r.stale, gaps: r.gaps }]));
    slowestChartMs = Math.max(slowestChartMs, Date.now() - chartStart);
    await new Promise((r) => setTimeout(r, 0)); // lets prices, visitors and the host's health check through in between

    for (const tf of signalTfs) {
      const taskStart = Date.now();
      const failure = mtf.failures?.join("; ") ?? null;
      const needed = [tf, ...HTF_CONTEXT[tf]];
      try {
        const decision = decideSignalForTimeframe(row.symbol, tf, mtf, rules[tf].settings, {
          symbol: row.symbol,
          tickSize: row.tickSize,
          pricePrecision: row.pricePrecision,
        });
        const rec = decision.recommended;
        const cached = mtf._cached === true;
        if (!rec) throw new Error(mtf.failures?.find((f) => f.startsWith(tf)) ?? "No candles");
        readings.push({ symbol: row.symbol, tf, rec, error: failure, frames, needed });
        newestClose = Math.max(newestClose, mtf.analyses[tf].closeTimeMs);
        await endTurned(row, mtf, tf);
        for (const c of decision.candidates) if (hasTrigger(c)) found.push({ ctx: context(tf), rec: c, tf });
        byRating[decision.rating] = (byRating[decision.rating] ?? 0) + 1;
        bump(row.symbol, tf, {
          ok: true,
          signalAction: decision.action,
          score: decision.score,
          rating: decision.rating,
          detail: changedDetail(job.id, `${row.symbol}:${tf}`, { ...checklist(rec, mtf, tf), reading: screenReading(mtf, tf) }),
          durationMs: Date.now() - taskStart,
          cached,
        });
      } catch (err) {
        pairHadError = true;
        const msg = (err as Error).message;
        if (!readings.some((r) => r.symbol === row.symbol && r.tf === tf)) readings.push({ symbol: row.symbol, tf, rec: null, error: msg, frames, needed });
        errors.push({ symbol: row.symbol, timeframe: tf, error: msg });
        bump(row.symbol, tf, { ok: false, error: msg, durationMs: Date.now() - taskStart });
      }
    }
    if (!pairHadError) completedPairs++;
    // Publish progress after each pair so the monitor stays live during the scan.
    await flushTasks();
  });

  const readAt = Date.now();
  await flushTasks(true);
  await storeHigherFrames(higherFrames);
  // Losing these costs a request later and nothing else, so it does not stop the scan.
  await flushCandles().catch((err) => log("warn", "candles-not-stored", { error: (err as Error).message }));
  found.sort((a, b) => Number(b.rec.setup) - Number(a.rec.setup) || b.rec.score - a.rec.score || a.ctx.row.rank - b.ctx.row.rank);
  // A pair on hold is analysed and shown, but it is not taken to the panel, so it cannot become a signal.
  const free = found.filter((f) => !f.ctx.row.hold);
  // A setup that meets the conditions is always judged. The limit only holds back incomplete ones, which cannot be approved anyway.
  const incomplete = free.filter((f) => !mustJudge(f.rec));
  const judging = [...free.filter((f) => mustJudge(f.rec)), ...incomplete.slice(0, settings.agents.maxCandidates)];
  for (const f of judging) {
    try {
      const entryStatus = await judge(f, market);
      if (entryStatus === "NEW") signalsDetected++;
      if (f.rec.setup) {
        await db
          .update(scanTasks)
          .set({ entryStatus })
          .where(and(eq(scanTasks.scanJobId, job.id), eq(scanTasks.symbol, f.ctx.row.symbol), eq(scanTasks.timeframe, f.tf)));
      }
    } catch (err) {
      errors.push({ symbol: f.ctx.row.symbol, timeframe: f.tf, error: (err as Error).message });
      log("error", "setup-failed", { symbol: f.ctx.row.symbol, tf: f.tf, error: (err as Error).message });
    }
  }
  emit("MARKET_READ", String(job.id));
  observeMarket({ at: Date.now(), exchange: provider, btc: btcRegime, breadth: Object.fromEntries(Object.entries(charts).map(([tf, list]) => [tf, breadthOf(list)])) });
  await expireCandidates();
  await markHistoryOk(scannedOk);
  // A scan writes one row per pair and frame; a day of them is plenty.
  await db.delete(scanTasks).where(lt(scanTasks.scanJobId, job.id - 288));
  await pruneCandles().catch((err) => log("warn", "candles-not-pruned", { error: (err as Error).message }));
  const decisions = judging.length
    ? await db.select({ state: signalCandidates.state, decision: signalCandidates.decision, n: sql<number>`count(*)::int` }).from(signalCandidates)
        .where(inArray(signalCandidates.signalId, judging.map((f) => signalIdOf(f.ctx.row, f.tf, f.rec)))).groupBy(signalCandidates.state, signalCandidates.decision)
    : [];
  const decided = (test: (d: (typeof decisions)[number]) => boolean) => decisions.filter(test).reduce((a, d) => a + d.n, 0);
  const noData = decided((d) => d.state === "DATA_UNAVAILABLE");
  const approved = decided((d) => d.state !== "DATA_UNAVAILABLE" && d.decision === "APPROVED");
  const rejected = decided((d) => d.state !== "DATA_UNAVAILABLE" && d.decision === "REJECTED");
  const newCandle = newestClose > 0 && t0 - newestClose < 60_000;
  const report: ScanReport = {
    ...diagnose(readings),
    target: settings.universeSize, discovered: universe.totalInstruments, eligible: universe.eligible, monitored: rows.length, excluded: universe.excluded, held: universe.held,
    candidates: {
      raw: found.length, ready: found.filter((f) => f.rec.setup).length, onHold: found.length - free.length, judged: judging.length, notJudged: free.length - judging.length,
      approved, rejected, noData, waiting: Math.max(0, judging.length - approved - rejected - noData), published: signalsDetected,
    },
    sources, closeToReadingMs: newCandle ? readAt - newestClose : null, slowestChartMs,
  };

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
      market: { ...market, excluded: universe.excluded, foundSetups: found.length, report, holds: Object.fromEntries(rows.filter((r) => r.hold).map((r) => [r.symbol, r.hold])) },
      completedAt: new Date(),
      errorMessage: errors.length ? errors.slice(0, 20).map((e) => `${e.symbol}/${e.timeframe}: ${e.error}`).join("\n") : null,
    })
    .where(eq(scanJobs.id, job.id));
  // The full count is for the scans of the last day. Older ones keep the market reading they always had.
  await db.update(scanJobs).set({ market: sql`${scanJobs.market} - 'report' - 'holds'` }).where(and(eq(scanJobs.id, job.id - 288), sql`${scanJobs.market} is not null`));
  forgetAnswers();
  // Not awaited: what was missed while the server slept is found beside the scans, not inside one.
  void renewRecent(rows.map((r) => ({ symbol: r.symbol, exchange: r.exchange, hold: r.hold ?? null })), rules);

  return {
    jobId: job.id,
    runId: null,
    status,
    presetId: presetNames,
    strategyVersion: settings.strategyVersion,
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

type Found = { ctx: SignalContext; rec: CandidateEvaluation; tf: Timeframe };

/** The strategy starts from an SMC signal; without one there is nothing for the panel to judge. */
const hasTrigger = (c: CandidateEvaluation) => c.anchorMs !== null && c.stopLoss !== null && c.gates.filter((g) => g.name.startsWith("Data") || g.name.startsWith("Ultimate SMC")).every((g) => g.pass);

/** Bitcoin and Ether as the market agent and the overview read them. */
async function readMarket(settings: AppSettings): Promise<Snapshot["market"]> {
  const read = (symbol: string) => analyzeMultiTimeframe(symbol, settings).then(marketView).catch(() => null);
  const [btc, eth] = await Promise.all([read(BTC_SYMBOL), read("ETHUSDT")]);
  return { btc, eth };
}

/** Takes one setup to the panel with its live order book, and publishes it when it is approved. */
async function judge({ ctx, rec: found, tf }: Found, market: Snapshot["market"]): Promise<"NEW" | "PUBLISHED" | "NOT_APPROVED"> {
  const { row, mtf, settings, presetId } = ctx;
  const id = signalIdOf(row, tf, found);
  // The same setup may have been published while another preset looked after this timeframe.
  const [known] = await db.select({ id: signalsTable.id }).from(signalsTable).where(or(eq(signalsTable.signalId, id), and(eq(signalsTable.symbol, row.symbol), eq(signalsTable.exchange, row.exchange), eq(signalsTable.entryTf, tf), eq(signalsTable.direction, found.direction), eq(signalsTable.anchorTimeMs, found.anchorMs as number)))).limit(1);
  if (known) return "PUBLISHED";
  const provider = await getProvider();
  if (provider.id !== row.provider) throw new Error(EXCHANGE_CHANGED);
  let flow: MarketFlow | null = null;
  try {
    flow = (await provider.getFlow?.(row.symbol)) ?? null;
    if (flow) flow.turnover24h ??= row.turnover24h;
  } catch (err) {
    log("warn", "order-book-failed", { symbol: row.symbol, error: (err as Error).message });
  }
  // The same rules again, now with the order book in the score.
  const rec = evaluateCandidate(tf, found.direction, mtf, settings, { symbol: row.symbol, tickSize: row.tickSize, pricePrecision: row.pricePrecision }, flow ?? undefined);
  const preliminary = buildSnapshot({ symbol: row.symbol, exchange: row.exchange, tf, rec, mtf, flow, market, settings });
  let btcGuard: BtcCorrelationGuard | undefined;
  if (rec.setup) {
    const account = await accountState(settings);
    const risk = decideRisk(preliminary, account, settings);
    if (risk.size) {
      btcGuard = await evaluateBtcGuard({
        symbol: row.symbol, direction: rec.direction, tf, signalCloseMs: mtf.analyses[tf].closeTimeMs,
        settings, provider: ctx.provider, candidateNotional: risk.size.notional, equity: account.equity,
      });
    }
  }
  const snapshot = buildSnapshot({ symbol: row.symbol, exchange: row.exchange, tf, rec, mtf, flow, market, settings, btcGuard });
  if (!(await consider(id, snapshot, presetId, settings, rec.anchorMs as number))) return "NOT_APPROVED";
  return publishSignal(ctx, rec, tf, flow);
}

/** Ends waiting signals whose structure turned against them on the newest closed candle. */
async function endTurned(row: UniverseRow, mtf: MtfResult, tf: Timeframe) {
  const legs = mtf.analyses[tf]?.legs;
  if (!legs) return;
  for (const direction of ["LONG", "SHORT"] as const) {
    if (!legs[direction].turned) continue;
    const waiting = await db
      .select({ signalId: signalsTable.signalId })
      .from(signalsTable)
      .where(and(eq(signalsTable.symbol, row.symbol), eq(signalsTable.exchange, row.exchange), eq(signalsTable.entryTf, tf), eq(signalsTable.direction, direction), eq(signalsTable.status, "SETUP_DETECTED"), lt(signalsTable.confirmedAt, new Date(legs[direction].closeTimeMs))));
    for (const w of waiting) await endWaiting(w.signalId, "INVALIDATED", "A change of character the other way printed before entry.");
  }
}

/** Closes a signal that has not been entered. False when it was entered or ended in the meantime. */
export async function endWaiting(signalId: string, status: "INVALIDATED" | "CANCELLED", reason: string): Promise<boolean> {
  return withPaperAccount(async (tx) => {
    const now = new Date();
    const [sig] = await tx
      .update(signalsTable)
      .set({ entryStatus: status, status, exitAt: now, exitReason: reason, lastUpdatedAt: now })
      .where(and(eq(signalsTable.signalId, signalId), eq(signalsTable.status, "SETUP_DETECTED")))
      .returning();
    if (!sig) return false;
    const [candidate] = await tx.select({ state: signalCandidates.state }).from(signalCandidates).where(eq(signalCandidates.signalId, signalId));
    if (candidate) await advance(tx, signalId, [status], reason);
    await tx.update(paperTrades).set({ status: "NOT_FILLED", outcome: status, closedAt: now }).where(and(eq(paperTrades.signalId, signalId), eq(paperTrades.status, "PLANNED")));
    return true;
  });
}

/** Details written lately. Between two candles a chart's checklist is the same, and sending it with every scan would use up the hosting's traffic. */
type Written = Map<string, { text: string; job: number }>;
const globalForDetails = globalThis as typeof globalThis & { __writtenDetails?: Written };
/** The board looks this many scans back for the newest checklist of a chart. */
export const DETAIL_SCANS = 3;
function changedDetail<T extends object>(job: number, key: string, detail: T): T | null {
  const written = (globalForDetails.__writtenDetails ??= new Map());
  const text = JSON.stringify(detail);
  const last = written.get(key);
  if (last?.text === text && job - last.job < DETAIL_SCANS) return null;
  written.set(key, { text, job });
  return detail;
}

const finite = (v: number) => (Number.isFinite(v) ? v : null);
/** What the setup board shows for one pair and timeframe. */
function checklist(c: CandidateEvaluation, mtf: MtfResult, tf: Timeframe) {
  const { smc, ema200 } = mtf.analyses[tf];
  return {
    levels: { swingHigh: finite(smc.lastSwingHigh), swingLow: finite(smc.lastSwingLow), ema: finite(ema200.value), zoneLow: finite(c.entryZoneLow), zoneHigh: finite(c.entryZoneHigh) },
    direction: c.direction,
    setup: c.setup,
    price: c.entryPrice,
    gates: c.gates,
    stopLoss: c.stopLoss,
    tp3: Number.isFinite(c.tp3) ? c.tp3 : null,
    netRr: c.netRr,
  };
}

/** The 1D and 4H readings already stored. An unchanged reading is the same object. */
const globalForStored = globalThis as typeof globalThis & { __storedFrames?: WeakSet<object> };
const storedFrames = (globalForStored.__storedFrames ??= new WeakSet());

/** The 1D and 4H readings that changed since they were last stored. */
function newHigherFrames(symbol: string, mtf: MtfResult): Array<typeof tfAnalyses.$inferInsert> {
  return mtf.rows
    .filter((r) => {
      const analysis = mtf.analyses[r.tf];
      if ((r.tf !== "1d" && r.tf !== "4h") || storedFrames.has(analysis)) return false;
      storedFrames.add(analysis);
      return true;
    })
    .map((r) => ({
      symbol,
      tf: r.tf,
      candleOpenTimeMs: r.openTimeMs,
      direction: r.direction,
      score: r.score,
      indicators: { ema200: r.ema200, smc: r.smc, vuManChu: r.vuManChu, asi: r.asi, macd: r.macd, atr: r.atr },
      provider: mtf.provider,
    }));
}

async function storeHigherFrames(rows: Array<typeof tfAnalyses.$inferInsert>) {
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

/**
 * Stores a passing setup once. The ID comes from the candle that carried the SMC
 * signal, so rescans of the same setup never create a second signal, and published
 * levels never change.
 */
const signalIdOf = (row: UniverseRow, tf: Timeframe, rec: CandidateEvaluation) => setupId(row, tf, rec.direction, rec.anchorMs);

export async function publishSignal(ctx: SignalContext, rec: CandidateEvaluation, tf: Timeframe, flow: MarketFlow | null): Promise<"NEW" | "PUBLISHED" | "NOT_APPROVED"> {
  if (!isActiveSignalTimeframe(tf) || !ctx.settings.signalTimeframes.includes(tf)) {
    throw new Error(`Not published: ${tf} is not an active production signal timeframe`);
  }
  const wrong = levelProblem(rec.direction, rec.triggerPrice, rec.stopLoss, [rec.tp1, rec.tp2, rec.tp3]);
  if (wrong) throw new Error(`Not published: ${wrong}`);
  const { row, mtf, settings, preset, presetId } = ctx;
  const analysis = mtf.analyses[tf];
  const direction = rec.direction;
  const id = signalIdOf(row, tf, rec);

  const confirmedMs = analysis.closeTimeMs + 1;
  const stop = rec.stopLoss as number;
  const fundingRate = flow?.fundingRate ?? null;
  const trail = settings.trailAtr > 0 ? settings.trailAtr * rec.atr : null;
  const expiresAtMs = confirmedMs + settings.entryExpiryCandles * TF_MS[tf];
  const sameSetup = or(eq(signalsTable.signalId, id), and(eq(signalsTable.symbol, row.symbol), eq(signalsTable.exchange, row.exchange), eq(signalsTable.entryTf, tf), eq(signalsTable.direction, direction), eq(signalsTable.anchorTimeMs, rec.anchorMs as number)));
  const [known] = await db.select({ id: signalsTable.id }).from(signalsTable).where(sameSetup).limit(1);
  if (known) return "PUBLISHED";
  const observed = await readAccountCommitments(); // prefetch hint only
  const btcRequest = { symbol: row.symbol, direction, tf, signalCloseMs: analysis.closeTimeMs, settings, provider: ctx.provider };
  const [history, market, btcHistory, fallbackAlignment] = await Promise.all([
    historicalReference(row.symbol, direction, tf, settings.strategyVersion, presetId),
    prepareSignalApproval(ctx, tf, observed.filter((r) => r.paperStatus !== OVER_LIMIT).map((r) => r.symbol), Date.now()),
    prepareBtcGuard(btcRequest, observed),
    readBtcAlignment(row.symbol, direction, tf, analysis.closeTimeMs, settings),
  ]);
  const inserted = await withPaperAccount(async (tx) => {
    const [publishedAlready] = await tx.select({ id: signalsTable.id }).from(signalsTable).where(sameSetup).limit(1);
    if (publishedAlready) return { kind: "PUBLISHED" } as const;
    const [candidate] = await tx.select({ state: signalCandidates.state, regime: signalCandidates.regime, snapshotId: signalCandidates.snapshotId })
      .from(signalCandidates).where(eq(signalCandidates.signalId, id)).for("update");
    if (!candidate || candidate.state !== "APPROVED" || !candidate.snapshotId) return null;
    const [saved] = await tx.select({ data: marketSnapshots.data }).from(marketSnapshots)
      .where(and(eq(marketSnapshots.id, candidate.snapshotId), eq(marketSnapshots.signalId, id)));
    const snapshot = saved?.data as Snapshot | undefined;
    if (decideMonitorSnapshot({ state: candidate.state, data: saved?.data ?? null, ownerSignalId: id }, null, { expected: {
      signalId: id, snapshotId: candidate.snapshotId, symbol: row.symbol, exchange: row.exchange,
      timeframe: tf, direction, strategyVersion: settings.strategyVersion,
    } }).action !== "PROCESS") return null;
    // The panel's approval and immutable cost basis must belong to the plan actually being published.
    if (!snapshot?.setup || !snapshot.basis || snapshot.id !== candidate.snapshotId || snapshot.symbol !== row.symbol || snapshot.exchange !== row.exchange ||
        snapshot.tf !== tf || snapshot.direction !== direction || snapshot.strategyVersion !== settings.strategyVersion || snapshot.candleCloseMs !== analysis.legs[direction].closeTimeMs ||
        snapshot.setup.entry !== rec.entryPrice || snapshot.setup.stop !== stop || snapshot.setup.zoneLow !== rec.entryZoneLow || snapshot.setup.zoneHigh !== rec.entryZoneHigh ||
        snapshot.setup.tp1 !== rec.tp1 || snapshot.setup.tp2 !== rec.tp2 || snapshot.setup.tp3 !== rec.tp3 || snapshot.setup.invalidation !== rec.invalidationLevel) return null;
    const now = new Date();
    if (now.getTime() >= expiresAtMs) return null;
    const commitments = await readAccountCommitments(tx);
    if (commitments.some(invalidPaperCommitment)) {
      log("warn", "v3-account-commitment-invalid", { signalId: id });
      return null;
    }
    const account = await accountState(settings, tx, now.getTime(), commitments);
    // The panel's stored risk decision is historical evidence, not an account reservation.
    const risk = decideRisk({ ...snapshot, flow, price: {
      last: flow?.bid != null && flow.ask != null ? (flow.bid + flow.ask) / 2 : null,
      exchange: flow?.exchange ?? null,
      ageMs: flow ? now.getTime() - flow.receivedAtMs : null,
    }, problems: dataProblems(tf, mtf, flow, row.exchange, now.getTime()) }, account, settings);
    const overLimit = risk.overLimit;
    if ((!risk.allowed && !overLimit) || !risk.size) return null;
    const quantity = row.exchange === "BINANCE" || row.exchange === "BYBIT"
      ? executableQuantity(risk.size.quantity, rec.entryPrice, row.quantityRules) : risk.size.quantity;
    if (quantity === null || !Number.isFinite(quantity) || quantity <= 0) {
      log("warn", "venue-quantity-unavailable", { symbol: row.symbol, exchange: row.exchange, tf });
      return null;
    }
    // Reserve notional for the full approved entry zone, not just its reference price.
    const notional = quantity * Math.max(rec.entryPrice, rec.entryZoneHigh);
    if (!Number.isFinite(notional) || notional <= 0) return null;
    const btcGuard = evaluatePreparedBtcGuard({ ...btcRequest, candidateNotional: notional, equity: account.equity }, btcHistory, commitments);
    if (btcGuard.decision === "VETO" || btcGuard.decision === "INSUFFICIENT_DATA") {
      log("warn", "v3-btc-guard-withheld", { signalId: id, decision: btcGuard.decision, reason: btcGuard.reason });
      return null;
    }
    const btc = btcGuard.alignment ?? fallbackAlignment;
    const approval = await evaluateSignalApproval({ ctx, rec, tf, flow, quantity, notional, account, atMs: now.getTime(), commitments, market, tx });
    const published = await persistIfApproved(approval.outcome, async (approvalResult) => {
      const commitAt = Date.now();
      if (commitAt >= expiresAtMs || !flow || flow.exchangeTimeMs === null || commitAt - flow.exchangeTimeMs > 30_000) {
        log("warn", "v3-approval-aged-before-write", { signalId: id, expiresAtMs, bookAtMs: flow?.exchangeTimeMs ?? null });
        return null;
      }
      const referencePrice = (flow.bid! + flow.ask!) / 2; // approved venue book
      const decision = buildDecisionContext({
        atMs: now.getTime(), exchange: row.exchange, symbol: row.symbol, direction, strategyVersion: settings.strategyVersion,
        referencePrice, rec, flow, closedCandles: approval.candles, mtfRows: mtf.rows, status: "WAITING",
        expiresAtMs, invalidationLevel: rec.invalidationLevel ?? stop, outcome: approval.outcome,
      });
      // The signal, its state and its paper position are stored together or not at all.
      const made = await tx
    .insert(signalsTable)
    .values({
      signalId: id,
      symbol: row.symbol,
      exchange: row.exchange,
      provider: ctx.provider,
      marketType: "USDT_PERPETUAL_LINEAR",
      v3Exchange: approval.pin.exchange,
      v3InstrumentId: approval.pin.instrumentId,
      v3MarketType: approval.pin.marketType,
      v3QuoteCurrency: approval.pin.quoteCurrency,
      v3VenuePin: approval.pin,
      v3SignalCreatedAtMs: approval.pin.signalCreatedAtMs,
      direction,
      entryTf: tf,
      status: "SETUP_DETECTED",
      entryStatus: "WAITING_FOR_ENTRY",
      presetId,
      strategyVersion: settings.strategyVersion,
      candleOpenTimeMs: analysis.openTimeMs,
      anchorTimeMs: rec.anchorMs,
      detectedAt: now,
      confirmedAt: new Date(confirmedMs),
      expiresAt: new Date(expiresAtMs),
      lastUpdatedAt: now,
      triggerType: rec.triggerType,
      triggerPrice: rec.triggerPrice,
      entryZoneLow: rec.entryZoneLow,
      entryZoneHigh: rec.entryZoneHigh,
      currentPrice: referencePrice,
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
      maxHoldMs: settings.maxHoldBars * TF_MS[tf],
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
        btcGuard: {
          decision: btcGuard.decision, reason: btcGuard.reason, correlation: btcGuard.correlation,
          samples: btcGuard.samples, projectedBtcBeta: btcGuard.projectedBtcBeta, btcExposurePct: btcGuard.btcExposurePct,
        },
        decision,
        v3Approval: {
          status: approvalResult.status,
          approved: approvalResult.approved,
          v3Score: approvalResult.score.score,
          rawScore: approvalResult.score.rawScore,
          regime: approvalResult.regime.regime,
          blendedNetRR: approvalResult.blended.blendedNetRR,
          entrySlippagePct: approvalResult.entryExecution.slippagePct,
          costPct: approvalResult.cost.totalPct,
          fundingKind: approvalResult.funding.kind,
          vetoes: approvalResult.vetoes,
        },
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
    if (!made.length) return made;
    await advance(tx, id, ["WAITING_ENTRY"], "Published; waiting for price to reach the entry zone", { zoneLow: rec.entryZoneLow, zoneHigh: rec.entryZoneHigh });
    await tx.insert(paperTrades).values({
      signalId: id, strategyVersion: settings.strategyVersion, presetId, symbol: row.symbol, direction, tf, regime: candidate.regime, status: overLimit ? OVER_LIMIT : "PLANNED",
      v3Exchange: approval.pin.exchange, v3InstrumentId: approval.pin.instrumentId, v3MarketType: approval.pin.marketType,
      v3QuoteCurrency: approval.pin.quoteCurrency, v3VenuePin: approval.pin, v3SignalCreatedAtMs: approval.pin.signalCreatedAtMs,
      equityBefore: account.equity, riskPct: risk.riskPct, quantity, plannedEntry: rec.entryPrice, plannedStop: stop, plannedRr: rec.netRr,
    });
    return made;
    });
    if (published === null) log("warn", "v3-publication-withheld", {
      signalId: id, symbol: row.symbol, tf, status: approval.outcome.status,
      approvalMode: approval.outcome.approvalMode, evidenceOrigin: approval.outcome.evidenceOrigin,
      v3Score: approval.outcome.result?.score?.score ?? null,
      measuredWeightPct: approval.outcome.result?.score
        ? Math.round(approval.outcome.result.score.families.reduce((a, f) => a + (f.provenance === "MEASURED" ? f.weight : 0), 0))
        : null,
      families: approval.outcome.result?.score?.families.map((f) => `${f.family}:${f.provenance}${f.value === null ? "" : `=${f.value}`}`) ?? [],
      vetoes: approval.outcome.vetoes.slice(0, 12).map((v) => `${v.gate}: ${v.reason}`),
    });
    return published === null ? null : published.length ? { kind: "NEW", overLimit } as const : { kind: "PUBLISHED" } as const;
  });
  if (!inserted) return "NOT_APPROVED";
  if (inserted.kind === "PUBLISHED") return "PUBLISHED";
  const { overLimit } = inserted;
  recordSignalLatency(Date.now() - confirmedMs);
  emit("SIGNAL_PUBLISHED", id, `${row.symbol} ${tf} ${direction}`, { score: rec.score, rating: rec.rating, version: settings.strategyVersion, paper: !overLimit });

  await storeIndicatorSnapshots(id, analysis, rec, settings.strategyVersion);
  if (settings.alerts.enabled && rec.score >= settings.minScore) {
    await createAlert({
      type: rec.rating === "A+" ? (direction === "LONG" ? "NEW_A_PLUS_LONG" : "NEW_A_PLUS_SHORT") : "NEW_SIGNAL",
      title: `${direction} ${row.symbol} ${tf.toUpperCase()}, score ${rec.score}`,
      message: `Entry ${rec.entryZoneLow} to ${rec.entryZoneHigh}. Stop ${stop}. ${trail ? `Close half at TP1 ${rec.tp1}, then trail the rest by ${fmtPrice(trail)}.` : `TP ${rec.tp1} / ${rec.tp2} / ${rec.tp3}.`} ${preset.name} preset. ${overLimit ? "The paper account has reached its limits and does not take this one. " : ""}${evidenceEn(tf, settings.strategyVersion)}`,
      symbol: row.symbol,
      signalId: id,
      severity: rec.rating === "A+" || rec.rating === "A" ? "success" : "info",
      payload: { score: rec.score, rating: rec.rating, tf, preset: presetId },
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

type SignalRecord = SignalLight;

/** Longer than this without an update means price moves were missed. */
const CATCH_UP_AFTER_MS = 90_000;
const LIVE_PRICE_MAX_AGE_MS = 60_000;

/** 5-minute candles that closed while the signal was not being watched, from the signal's own exchange. */
async function missedBars(sig: SignalRecord, now: number): Promise<PriceBar[]> {
  const since = sig.lastUpdatedAt.getTime();
  if (now - since < CATCH_UP_AFTER_MS) return [];
  const step = TF_MS["5m"];
  const start = Math.ceil(since / step) * step;
  const limit = Math.floor((now - start) / step);
  if (limit < 1) return [];
  // Levels belong to the exchange that produced them, whichever one is scanned now.
  const provider = (sig.provider && providerById(sig.provider)) || (await getProvider());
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

const DATA_LOST_AFTER_MS = 10 * 60_000;

/** Records that a signal can no longer be followed. It continues from its own exchange's candles when they return. */
async function markDataLost(signalId: string) {
  await markUnavailable(signalId, ["WAITING_ENTRY", "ACTIVE"], "No price from this signal's exchange for ten minutes");
}

async function markUnavailable(signalId: string, from: string[], reason: string, expectedSnapshotId?: string | null) {
  return withPaperAccount(async (tx) => {
    const [c] = await tx.select({ state: signalCandidates.state, snapshotId: signalCandidates.snapshotId }).from(signalCandidates).where(eq(signalCandidates.signalId, signalId)).for("update");
    if (!c || !from.includes(c.state) || (expectedSnapshotId !== undefined && c.snapshotId !== expectedSnapshotId)) return false;
    await advance(tx, signalId, ["DATA_UNAVAILABLE"], reason);
    return true;
  });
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
  const takenAt = Date.now();
  const ranges = takeRanges();
  const open = await db.select({ ...signalLight, revision: sql<string>`${signalsTable.lastUpdatedAt}::text` })
    .from(signalsTable).where(inArray(signalsTable.status, OPEN_SIGNAL_STATUSES));
  // The approved snapshot is immutable. Reuse its quote for every missed bar;
  // never reconstruct a historical trade with today's flow or settings.
  // The candidates LEFT JOIN keeps signals whose snapshot is missing (nullable
  // snapshot_id or a dangling reference) visible instead of failing every pass;
  // the snapshot query itself is isolated so a transient DB error cannot take
  // down the whole monitor pass.
  const snapshots = new Map<string, MonitorSnapshot>();
  const snapshotIds = new Map<string, string | null>();
  let snapshotQueryError: string | null = null;
  if (open.length) {
    try {
      const rows = await db
        .select({ signalId: signalCandidates.signalId, state: signalCandidates.state, snapshotId: signalCandidates.snapshotId,
          ownerSignalId: marketSnapshots.signalId, data: marketSnapshots.data })
        .from(signalCandidates)
        .leftJoin(marketSnapshots, eq(signalCandidates.snapshotId, marketSnapshots.id))
        .where(inArray(signalCandidates.signalId, open.map((o) => o.signalId)));
      for (const [id, snap] of indexMonitorSnapshots(rows)) snapshots.set(id, snap);
      for (const row of rows) snapshotIds.set(row.signalId, row.snapshotId);
    } catch (err) {
      snapshotQueryError = (err as Error).message;
      log("error", "monitor-snapshots-failed", { signals: open.length, error: snapshotQueryError });
    }
  }
  const counts = { checked: 0, changed: 0, noPrice: 0, errors: 0 };
  setUrgentSymbols(open.map((o) => o.symbol));
  await followElsewhere(open);
  for (const sig of open) {
    const now = Date.now();
    const quote = livePriceOn(sig.symbol, sig.provider);
    const lp = quote && now - quote.updatedAt <= LIVE_PRICE_MAX_AGE_MS && (!sig.provider || quote.provider === sig.provider) ? quote : null;
    // Costs are only ever taken from the immutable approved snapshot. A
    // transient snapshot-query failure skips the pass; a missing snapshot is
    // recorded once as DATA_UNAVAILABLE instead of failing every pass.
    const decision = decideMonitorSnapshot(snapshots.get(sig.signalId), snapshotQueryError, { expected: {
      signalId: sig.signalId, snapshotId: snapshotIds.get(sig.signalId), symbol: sig.symbol, exchange: sig.exchange,
      timeframe: sig.entryTf, direction: sig.direction, strategyVersion: sig.strategyVersion,
    } });
    if (decision.action === "SKIP_TRANSIENT") {
      counts.errors++;
      continue;
    }
    if (decision.action === "SKIP_UNAVAILABLE") continue;
    if (decision.action === "MARK_UNAVAILABLE") {
      try {
        const marked = decision.candidateState !== null && await markUnavailable(sig.signalId,
          [...SNAPSHOT_UNAVAILABLE_FROM], decision.reason, snapshotIds.get(sig.signalId) ?? null);
        if (marked) log("error", "monitor-invalid-basis", { signalId: sig.signalId, symbol: sig.symbol, reason: decision.reason });
      } catch (err) {
        log("error", "monitor-basis-mark-failed", { signalId: sig.signalId, error: (err as Error).message });
      }
      counts.errors++;
      continue;
    }
    try {
      const missed = await missedBars(sig, now);
      if (!lp && !missed.length) {
        counts.noPrice++; // left untouched, so the gap is filled from candles later
        if (now - sig.lastUpdatedAt.getTime() > DATA_LOST_AFTER_MS) await markDataLost(sig.signalId);
        continue;
      }
      counts.checked++;
      // Without a live price the signal has only been watched up to the last closed candle.
      // Prices since the ranges were taken belong to the next pass.
      const seenTo = lp ? Math.max(takenAt, sig.lastUpdatedAt.getTime()) : missed[missed.length - 1].closeMs + 1;
      const last = lp?.price ?? missed[missed.length - 1].close;
      const plan = planOf(sig, s);
      const cost = decision.quote;
      const before = stateOf(sig);
      let st = before;
      const hits: Partial<Record<"tp1HitAt" | "tp2HitAt" | "tp3HitAt" | "slHitAt", Date>> = {};
      // The high and low between two passes count too, once the signal has been watched for all of that time.
      const range = lp ? ranges.get(sig.symbol) : undefined;
      const seen = lp && range?.provider === lp.provider && range.since >= sig.lastUpdatedAt.getTime() ? range : { open: lp?.price ?? 0, high: lp?.price ?? 0, low: lp?.price ?? 0 };
      const live = lp ? [{ openMs: now, closeMs: now, open: seen.open, high: Math.max(seen.high, lp.price), low: Math.min(seen.low, lp.price), close: lp.price }] : [];
      for (const bar of [...missed, ...live]) {
        const next = stepTrade(plan, st, bar, cost);
        for (let k = st.tpHit; k < next.tpHit; k++) hits[(["tp1HitAt", "tp2HitAt", "tp3HitAt"] as const)[k as 0 | 1 | 2]] = new Date(bar.closeMs);
        if (next.status === "STOP_LOSS_HIT" && st.status !== next.status) hits.slHitAt = new Date(bar.closeMs);
        st = next;
      }
      const applied = await withPaperAccount(async (tx) => {
        // Candles were fetched outside the lock. Apply only to the exact signal
        // revision and approved snapshot they were evaluated against.
        const revision = and(eq(signalsTable.id, sig.id), eq(signalsTable.status, sig.status), sql`${signalsTable.lastUpdatedAt} = ${sig.revision}::timestamptz`);
        const [current] = await tx.select({ id: signalsTable.id }).from(signalsTable).where(revision);
        if (!current) return false;
        const [candidate] = await tx.select({ state: signalCandidates.state, snapshotId: signalCandidates.snapshotId })
          .from(signalCandidates).where(eq(signalCandidates.signalId, sig.signalId)).for("update");
        if ((candidate?.snapshotId ?? null) !== (snapshotIds.get(sig.signalId) ?? null)) return false;
        let riskReason: string | null = null;
        if (before.phase === "PENDING" && st.fill !== null) {
          const atMs = Date.now();
          const commitments = await readAccountCommitments(tx);
          const reservation = commitments.find((r) => r.id === sig.signalId);
          const sameSymbol = (symbol: string) => symbol.trim().toUpperCase() === sig.symbol.trim().toUpperCase();
          if (commitments.some((r) => r.id !== sig.signalId && (sameSymbol(r.symbol) || (r.paperSymbol != null && sameSymbol(r.paperSymbol))))) {
            riskReason = "One position per pair";
          } else if (reservation && reservation.paperStatus !== OVER_LIMIT && reservation.paperStatus !== null) {
            if (commitments.some(invalidPaperCommitment)) riskReason = "Invalid paper account commitment";
            else {
              const account = await accountState(s, tx, atMs, commitments, sig.signalId);
              riskReason = paperFillVeto(reservation, account, plan, st.fill, cost.totalPct, s);
              if (!riskReason) {
                const kill = await productionKillSwitchStore(tx).loadStrict();
                if (kill.active) riskReason = "Paper account kill switch active";
              }
            }
          }
          if (riskReason) {
            // Denial consumes no fill, including a catch-up bar that would fill
            // and close in one step. Close only the unfilled reservation.
            st = { ...before, phase: "CLOSED", status: "CANCELLED", closedMs: st.filledMs ?? atMs };
          }
        }
        const [updated] = await tx.update(signalsTable).set({
          entryStatus: st.status,
          status: st.phase === "PENDING" ? "SETUP_DETECTED" : st.status === "ACTIVE" ? "ACTIVE_SIGNAL" : st.status,
          entryPrice: st.fill,
          triggeredAt: st.filledMs === null ? null : new Date(st.filledMs),
          currentPrice: last,
          maxFavorableR: st.mfe,
          maxAdverseR: st.mae,
          exitAt: st.closedMs === null ? null : new Date(st.closedMs),
          exitPrice: st.exit,
          realizedR: st.r,
          exitReason: st.phase === "CLOSED" ? riskReason ?? statusReason(st.status) : null,
          lastUpdatedAt: new Date(seenTo),
          ...(!riskReason ? hits : {}),
        }).where(revision).returning({ id: signalsTable.id });
        if (!updated) return false;
        const moves = statesOf(before, st);
        if (candidate?.state === "DATA_UNAVAILABLE") moves.unshift(before.phase === "OPEN" ? "IN_POSITION" : "WAITING_ENTRY");
        if (candidate && moves.length) await advance(tx, sig.signalId, moves, riskReason ?? statusReason(st.status), { price: st.exit ?? st.fill ?? last, r: st.r, ambiguous: st.ambiguous }, new Date(st.closedMs ?? st.filledMs ?? now));
        await syncPaper(tx, sig.signalId, plan, st, s);
        return true;
      });
      if (!applied || (st.status === before.status && st.phase === before.phase)) continue;
      counts.changed++;
      forgetAnswers();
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
    } catch (err) {
      counts.errors++; // retried on the next pass from the candles since lastUpdatedAt
      log("error", "monitor-failed", { signalId: sig.signalId, error: (err as Error).message });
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

/** Pairs the scan in progress has not finished yet, most traded first. Empty between scans. */
export async function processingSymbols(): Promise<string[]> {
  if (!isScanRunning()) return [];
  const [job] = await db.select({ id: scanJobs.id }).from(scanJobs).orderBy(desc(scanJobs.id)).limit(1);
  if (!job) return [];
  const rows = await db.select({ symbol: scanTasks.symbol }).from(scanTasks).where(and(eq(scanTasks.scanJobId, job.id), eq(scanTasks.status, "PENDING"))).groupBy(scanTasks.symbol).orderBy(sql`min(${scanTasks.rank})`).limit(50);
  return rows.map((r) => r.symbol);
}

