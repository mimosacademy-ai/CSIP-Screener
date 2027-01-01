/**
 * Background scheduler — the AUTHORITATIVE source for the scan schedule.
 *
 * The frontend countdown is computed from `nextScanAt` exposed by
 * GET /api/schedule. No frontend-only timer pretends a scan is scheduled.
 *
 * Separate, independent schedules:
 *   - full scan        : every settings.scanIntervalSeconds (default 300s)
 *   - universe refresh : every settings.universeRefreshSeconds (default 900s)
 *   - price stream     : continuous WebSocket (separate module, no indicators)
 *   - candle stream    : continuous WebSocket with the 15-minute candles of every pair; the scan
 *                        that starts 5 seconds after a close reads them instead of asking again
 *   - lifecycle monitor: runs after each scan + on demand (event driven)
 *   - backtesting      : separate background job, never inside a live scan
 *
 * Overlapping full scans are prevented by a run lock.
 */
import { desc, inArray, lt } from "drizzle-orm";
import { db } from "@/db";
import { instruments, scanJobs, signals } from "@/db/schema";
import { OPEN_SIGNAL_STATUSES } from "@/lib/config";
import { getEffectiveSettings } from "./presets";
import { isScanRunning, monitorEntryValidity, runV3Scan } from "./v3scanner";
import { watchScans } from "./watch";
import { drainableTask } from "./drainableTask";

import { log, recordHealth } from "@/lib/health";
import { beat, emit, on } from "@/lib/intel/orchestrator";
import { adviseRollback } from "@/lib/intel/rollback";
import { reviewEnded } from "@/lib/learning/review";
import { closeInterrupted } from "@/lib/learning/validate";
import { tickLab } from "@/lib/lab/sync";
import { tickOperations } from "@/lib/ops/clock";
import { tickResearch } from "@/lib/research/runner";
import { startCandleStream, stopCandleStream, tickCandleStream } from "@/lib/stream/candleStream";
import { setUrgentSymbols, startPriceHub, stopPriceHub, priceHubStats, tickPriceHub } from "@/lib/stream/priceHub";

export type ScheduleInfo = {
  now: number;
  serverTime: number;
  scanning: boolean;
  scanIntervalSeconds: number;
  universeRefreshSeconds: number;
  tickIntervalSeconds: number;
  lastScanStartedAt: number | null;
  lastScanCompletedAt: number | null;
  lastScanStatus: string | null;
  lastScanDurationMs: number | null;
  lastScanRunId: number | null;
  lastScanError: string | null;
  lastUniverseRefreshAt: number | null;
  nextScanAt: number | null;
  nextUniverseRefreshAt: number | null;
  secondsUntilNextScan: number | null;
  universeRefreshPending: boolean;
  pairsSelected: number | null;
  pairsScanned: number | null;
  pairsFailed: number | null;
  pairsPending: number | null;
  signalsDetected: number | null;
  schedulerRunning: boolean;
  priceHub: ReturnType<typeof priceHubStats>;
};

type SchedState = {
  timer?: ReturnType<typeof setInterval>;
  stopping?: boolean;
  scanTask?: ReturnType<typeof drainableTask>;
  monitorTask?: ReturnType<typeof drainableTask>;
  watchTask?: ReturnType<typeof drainableTask>;
  startup?: Promise<unknown>;
  startedAt: number;
  lastScanStartedAt: number | null;
  lastScanCompletedAt: number | null;
  lastScanStatus: string | null;
  lastScanDurationMs: number | null;
  lastScanRunId: number | null;
  lastScanError: string | null;
  lastUniverseRefreshAt: number | null;
  lastScanCounterAt: number | null;
  nextScanAt: number | null;
  nextUniverseRefreshAt: number | null;
  busy: boolean;
  tickBusy: boolean;
  lastReviewAt: number;
};

const globalForScheduler = globalThis as typeof globalThis & { __schedulerState?: SchedState };

const LOOP_MS = 1000;
const REVIEW_EVERY_MS = 5 * 60_000;

/** Scans start just after a multiple of the interval, when candles have just closed. */
export function nextAlignedScan(now: number, intervalSeconds: number): number {
  const step = intervalSeconds * 1000;
  const settle = 5_000;
  return Math.floor((now - settle) / step) * step + step + settle;
}

function state(): SchedState {
  if (!globalForScheduler.__schedulerState) {
    globalForScheduler.__schedulerState = {
      startedAt: Date.now(),
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanStatus: null,
      lastScanDurationMs: null,
      lastScanRunId: null,
      lastScanError: null,
      lastUniverseRefreshAt: null,
      lastScanCounterAt: null,
      nextScanAt: null,
      nextUniverseRefreshAt: null,
      busy: false,
      tickBusy: false,
      lastReviewAt: 0,
    };
  }
  return globalForScheduler.__schedulerState;
}

async function loadSettings() {
  const mod = await import("@/lib/settings");
  return mod.getSettings();
}

async function refreshUniverseIfNeeded(s: SchedState, universeRefreshSeconds: number) {
  const now = Date.now();
  const due = s.lastUniverseRefreshAt === null || now - s.lastUniverseRefreshAt >= universeRefreshSeconds * 1000;
  if (!due) return;
  s.lastUniverseRefreshAt = now;
  s.nextUniverseRefreshAt = now + universeRefreshSeconds * 1000;
  try {
    const { refreshUniverse } = await import("./universe");
    const settings = await loadSettings();
    await refreshUniverse(settings);
    await follow(settings.universeSize);
    s.lastScanError = null;
  } catch (err) {
    s.lastScanError = `universe refresh: ${(err as Error).message}`;
  }
}

/** Pairs to stream prices for. Open signals come first: they need a price even after their pair left the scan. */
export async function streamedSymbols(limit: number): Promise<string[]> {
  const open = await openSymbols();
  const ranked = await rankedSymbols(limit);
  return [...new Set([...open, ...ranked])];
}

async function openSymbols(): Promise<string[]> {
  const rows = await db.selectDistinct({ symbol: signals.symbol }).from(signals).where(inArray(signals.status, OPEN_SIGNAL_STATUSES));
  return rows.map((r) => r.symbol);
}

/** The chosen pairs, most traded first. Pairs without a rank have left the list, and the exchange in use may not know them. */
async function rankedSymbols(limit: number): Promise<string[]> {
  const rows = await db.select({ symbol: instruments.symbol }).from(instruments).where(lt(instruments.rank, 9999)).orderBy(instruments.rank).limit(limit);
  return rows.map((r) => r.symbol);
}

/** Points both streams at the pairs of the list. */
async function follow(limit: number) {
  const ranked = await rankedSymbols(limit);
  const open = await openSymbols();
  setUrgentSymbols(open);
  startPriceHub([...new Set([...open, ...ranked])]);
  startCandleStream(["BTCUSDT", "ETHUSDT", ...ranked]);
}

async function loop(s: SchedState, load: ReturnType<typeof beat>) {
  if (s.stopping || s.busy) return;
  let settings;
  try {
    settings = await loadSettings();
    void recordHealth("database", "OK", "Reads and writes work");
  } catch (err) {
    // Nothing is evaluated without the database. Open signals continue from their candles afterwards.
    void recordHealth("database", "DOWN", (err as Error).message);
    return;
  }
  const now = Date.now();

  await refreshUniverseIfNeeded(s, settings.universeRefreshSeconds);

  // Last in line, and only in the quiet time between scans.
  if (!load.overloaded) {
    tickResearch(await getEffectiveSettings(), { scanning: isScanRunning(), nextScanAt: s.nextScanAt }, now);
    if (!isScanRunning()) tickLab(settings, now);
    // The first scan after waking gives the agents something to look at.
    tickOperations(settings, !isScanRunning() && s.lastScanCompletedAt !== null, now);
  }

  const scanDue = s.lastScanStartedAt === null || now >= (s.nextScanAt ?? 0);
  if (!s.stopping && !s.busy && scanDue && !isScanRunning()) {
    s.busy = true;
    s.lastScanStartedAt = now;
    s.nextScanAt = nextAlignedScan(now, settings.scanIntervalSeconds);
    try {
      const summary = await runV3Scan({ trigger: "scheduler", maxPairs: settings.maxPairsPerScan, forceRefresh: false });
      s.lastScanCompletedAt = Date.now();
      s.lastScanStatus = summary.status;
      s.lastScanDurationMs = summary.durationMs;
      s.lastScanRunId = summary.runId;
      s.lastScanError = summary.errors.length ? `${summary.errors.length} pair(s) failed` : null;
      s.nextScanAt = nextAlignedScan(Date.now(), settings.scanIntervalSeconds);
      // The scan may have chosen other pairs, or another exchange with other names.
      await follow(settings.universeSize);
    } catch (err) {
      s.lastScanStatus = "FAILED";
      s.lastScanCompletedAt = Date.now();
      s.lastScanError = (err as Error).message;
    } finally {
      s.busy = false;
    }
  }
}

/** Follows open signals, and reviews the ones that ended. */
async function tick(s: SchedState) {
  if (s.tickBusy) return;
  s.tickBusy = true;
  try {
    const now = Date.now();
    const settings = await loadSettings();
    const lastTickAge = s.lastScanCounterAt ? now - s.lastScanCounterAt : Infinity;
    if (lastTickAge >= settings.tickIntervalSeconds * 1000) {
      s.lastScanCounterAt = now;
      // Entry validity is re-evaluated from cached live prices — this never
      // re-runs the six-indicator analysis.
      const counts = await monitorEntryValidity();
      void recordHealth("monitor", counts.errors ? "DEGRADED" : "OK", counts.errors ? `${counts.errors} signals could not be updated` : "Open signals are followed");
      // Reviews may wait for Claude, and prices must not wait for them.
      // A signal ends here or in a scan. The second kind, and a review that failed, wait five minutes at most.
      if (counts.changed || now - s.lastReviewAt >= REVIEW_EVERY_MS) {
        s.lastReviewAt = now;
        emit("SIGNAL_ENDED", String(now));
      }
    }
  } finally {
    s.tickBusy = false;
  }
}

export function ensureScheduler() {
  const s = state();
  if (s.stopping || s.timer || process.env.DISABLE_SCHEDULER === "1") return s;
  on("SIGNAL_ENDED", reviewEnded);
  on("SIGNAL_REVIEWED", adviseRollback);
  const scan = s.scanTask = drainableTask();
  const monitor = s.monitorTask = drainableTask();
  const watch = s.watchTask = drainableTask();
  const report = (event: string, err: unknown) => log("error", event, { error: (err as Error).message });
  s.timer = setInterval(() => {
    if (s.stopping) return;
    try {
      tickPriceHub();
      tickCandleStream();
      const load = beat(LOOP_MS);
      // Monitor and watchdog stay independent while the scan is busy.
      void watch.run(async () => { await watchScans(); }).catch((err) => report("watch", err));
      void monitor.run(() => tick(s)).catch((err) => report("tick", err));
      void scan.run(() => loop(s, load)).catch((err) => report("scheduler-loop", err));
    } catch (err) { report("scheduler-loop", err); }
  }, LOOP_MS);
  if (s.nextScanAt === null) s.nextScanAt = Date.now() + 5000;
  s.startup = Promise.allSettled([
    closeInterrupted().catch((err) => report("scheduler-recovery", err)),
    follow(300).catch(() => { if (!s.stopping) startPriceHub(); }),
  ]);
  return s;
}

export async function stopScheduler() {
  const s = state();
  s.stopping = true;
  clearInterval(s.timer);
  s.timer = undefined;
  await Promise.allSettled([s.startup, s.scanTask?.stop(), s.monitorTask?.stop(), s.watchTask?.stop()]);
  stopCandleStream();
  stopPriceHub();
}

export function schedulerInfo() {
  const s = state();
  return {
    running: Boolean(s.timer),
    scanInProgress: isScanRunning(),
    uptimeMs: Date.now() - s.startedAt,
    lastScanStartedAt: s.lastScanStartedAt,
    lastScanCompletedAt: s.lastScanCompletedAt,
    lastScanStatus: s.lastScanStatus,
    lastScanDurationMs: s.lastScanDurationMs,
    lastScanRunId: s.lastScanRunId,
    nextScanAt: s.nextScanAt,
    nextUniverseRefreshAt: s.nextUniverseRefreshAt,
    lastUniverseRefreshAt: s.lastUniverseRefreshAt,
    lastError: s.lastScanError,
  };
}

/** Authoritative schedule payload for the dashboard countdown. */
export async function scheduleInfo(): Promise<ScheduleInfo> {
  ensureScheduler();
  const s = state();
  const settings = await loadSettings();
  const lastRun = await db.select().from(scanJobs).orderBy(desc(scanJobs.startedAt)).limit(1);
  const run = lastRun[0];
  const now = Date.now();
  const startedFromRun = run ? new Date(run.startedAt).getTime() : null;
  const lastScanStartedAt = s.lastScanStartedAt ?? startedFromRun;
  const completedFromRun = run?.completedAt ? new Date(run.completedAt).getTime() : null;
  const lastScanCompletedAt = s.lastScanCompletedAt ?? completedFromRun;
  const intervalMs = settings.scanIntervalSeconds * 1000;
  const anchor = lastScanCompletedAt ?? lastScanStartedAt ?? now;
  const nextScanAt = isScanRunning() ? null : s.nextScanAt ?? anchor + intervalMs;

  return {
    now,
    serverTime: now,
    scanning: isScanRunning(),
    scanIntervalSeconds: settings.scanIntervalSeconds,
    universeRefreshSeconds: settings.universeRefreshSeconds,
    tickIntervalSeconds: settings.tickIntervalSeconds,
    lastScanStartedAt,
    lastScanCompletedAt,
    lastScanStatus: run?.status ?? s.lastScanStatus,
    lastScanDurationMs: run?.durationMs ?? s.lastScanDurationMs,
    lastScanRunId: run?.id ?? s.lastScanRunId,
    lastScanError: s.lastScanError ?? run?.errorMessage ?? null,
    lastUniverseRefreshAt: s.lastUniverseRefreshAt,
    nextScanAt,
    nextUniverseRefreshAt: s.nextUniverseRefreshAt,
    secondsUntilNextScan: nextScanAt ? Math.max(0, Math.round((nextScanAt - now) / 1000)) : null,
    universeRefreshPending:
      s.lastUniverseRefreshAt === null || now - s.lastUniverseRefreshAt >= settings.universeRefreshSeconds * 1000,
    pairsSelected: run?.totalPairs ?? null,
    pairsScanned: run?.completedPairs ?? null,
    pairsFailed: run ? run.failedTasks : null,
    pairsPending: run ? Math.max(0, run.totalPairs - run.completedPairs) : null,
    signalsDetected: run?.signalsDetected ?? null,
    schedulerRunning: Boolean(s.timer),
    priceHub: priceHubStats(),
  };
}

/** Manual scan request. Does not disturb the automatic schedule beyond the run lock. */
export async function requestManualScan(refresh = false, limit?: number) {
  const s = state();
  if (s.busy || isScanRunning()) {
    return { accepted: false, reason: "A scan is already running." as string | null, runId: s.lastScanRunId };
  }
  s.busy = true;
  s.lastScanStartedAt = Date.now();
  try {
    const settings = await loadSettings();
    const maxPairs = limit && limit > 0 ? Math.min(limit, settings.universeSize) : settings.maxPairsPerScan;
    const summary = await runV3Scan({ trigger: "manual", maxPairs, forceRefresh: refresh });
    s.lastScanCompletedAt = Date.now();
    s.lastScanStatus = summary.status;
    s.lastScanDurationMs = summary.durationMs;
    s.lastScanRunId = summary.runId;
    s.nextScanAt = nextAlignedScan(Date.now(), settings.scanIntervalSeconds);
    return { accepted: true, reason: null, runId: summary.runId, summary };
  } catch (err) {
    s.lastScanError = (err as Error).message;
    return { accepted: false, reason: (err as Error).message, runId: null };
  } finally {
    s.busy = false;
  }
}
