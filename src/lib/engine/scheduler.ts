/**
 * Background scheduler — the AUTHORITATIVE source for the scan schedule.
 *
 * The frontend countdown is computed from `nextScanAt` exposed by
 * GET /api/schedule. No frontend-only timer pretends a scan is scheduled.
 *
 * Separate, independent schedules:
 *   - full scan        : every settings.scanIntervalSeconds (default 300s)
 *   - universe refresh : every settings.universeRefreshSeconds (default 1800s)
 *   - price stream     : continuous WebSocket (separate module, no indicators)
 *   - lifecycle monitor: runs after each scan + on demand (event driven)
 *   - backtesting      : separate background job, never inside a live scan
 *
 * Overlapping full scans are prevented by a run lock.
 */
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { instruments, scanRuns } from "@/db/schema";
import { runPriceTick, isScanRunning } from "./scanner";
import { runV3Scan, monitorEntryValidity } from "./v3scanner";
import { activePresetConfig, applyPresetToSettings } from "./presets";
import type { AppSettings } from "@/lib/config";

/** Effective settings = base settings overridden by the active preset. */
async function effectiveSettings(): Promise<AppSettings> {
  const { getSettings } = await import("@/lib/settings");
  const base = await getSettings();
  const preset = await activePresetConfig();
  return applyPresetToSettings(preset, base);
}
import { startPriceHub, priceHubStats, setDesiredSymbols } from "@/lib/stream/priceHub";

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
};

const globalForScheduler = globalThis as typeof globalThis & { __schedulerState?: SchedState };

const LOOP_MS = 1000;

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
    const { getRegistry, getBinanceHealth, binanceTurnoverSource } = await import("@/lib/providers/registry");
    const reg = await getRegistry();
    const settings = await loadSettings();
    await refreshUniverse(settings);
    const rows = await db.select({ symbol: instruments.symbol }).from(instruments).orderBy(instruments.rank).limit(settings.universeSize);
    setDesiredSymbols(rows.map((r) => r.symbol));
    startPriceHub(rows.map((r) => r.symbol));
    s.lastScanError = null;
    void reg;
    void getBinanceHealth;
    void binanceTurnoverSource;
  } catch (err) {
    s.lastScanError = `universe refresh: ${(err as Error).message}`;
  }
}

async function loop() {
  const s = state();
  if (s.busy) return;
  let settings;
  try {
    settings = await loadSettings();
  } catch {
    return; // DB not ready yet
  }
  const now = Date.now();

  await refreshUniverseIfNeeded(s, settings.universeRefreshSeconds);

  const scanDue = s.lastScanStartedAt === null || now >= (s.nextScanAt ?? 0);
  if (scanDue && !isScanRunning()) {
    s.busy = true;
    s.lastScanStartedAt = now;
    s.nextScanAt = now + settings.scanIntervalSeconds * 1000;
    try {
      const eff = await effectiveSettings();
      const summary = await runV3Scan({ trigger: "scheduler", maxPairs: eff.maxPairsPerScan, forceRefresh: false });
      s.lastScanCompletedAt = Date.now();
      s.lastScanStatus = summary.status;
      s.lastScanDurationMs = summary.durationMs;
      s.lastScanRunId = summary.runId;
      s.lastScanCounterAt = Date.now();
      s.lastScanError = summary.errors.length ? `${summary.errors.length} pair(s) failed` : null;
      // keep the interval anchored to the completion time so back-to-back scans
      // never overlap, but never push the next run further than one interval
      s.nextScanAt = Math.min(Date.now() + settings.scanIntervalSeconds * 1000, s.nextScanAt);
    } catch (err) {
      s.lastScanStatus = "FAILED";
      s.lastScanCompletedAt = Date.now();
      s.lastScanError = (err as Error).message;
    } finally {
      s.busy = false;
    }
    return;
  }

  if (s.tickBusy) return;
  s.tickBusy = true;
  try {
    const lastTickAge = s.lastScanCounterAt ? now - s.lastScanCounterAt : Infinity;
    if (lastTickAge >= settings.tickIntervalSeconds * 1000) {
      s.lastScanCounterAt = now;
      // Entry validity is re-evaluated from cached live prices — this never
      // re-runs the six-indicator analysis.
      await monitorEntryValidity(settings, await activePresetConfig());
    }
  } catch {
    /* price tick failures are non-fatal */
  } finally {
    s.tickBusy = false;
  }
}

export function ensureScheduler() {
  const s = state();
  if (s.timer) return s;
  s.timer = setInterval(() => {
    void loop();
  }, LOOP_MS);
  if (s.nextScanAt === null) s.nextScanAt = Date.now() + 5000;
  // Start the price hub immediately (it does not wait for the first scan).
  void (async () => {
    try {
      const rows = await db.select({ symbol: instruments.symbol }).from(instruments).orderBy(instruments.rank).limit(300);
      startPriceHub(rows.map((r) => r.symbol));
    } catch {
      startPriceHub();
    }
  })();
  return s;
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
  const lastRun = await db.select().from(scanRuns).orderBy(desc(scanRuns.startedAt)).limit(1);
  const run = lastRun[0];
  const now = Date.now();
  const startedFromRun = run ? new Date(run.startedAt).getTime() : null;
  const lastScanStartedAt = s.lastScanStartedAt ?? startedFromRun;
  const completedFromRun = run?.finishedAt ? new Date(run.finishedAt).getTime() : null;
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
    pairsSelected: run?.pairsSelected ?? null,
    pairsScanned: run?.pairsScanned ?? null,
    pairsFailed: run?.pairsFailed ?? null,
    pairsPending: run?.pairsPending ?? null,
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
    if (limit && limit > 0) settings.maxPairsPerScan = Math.min(limit, settings.universeSize);
    const eff = await effectiveSettings();
    const summary = await runV3Scan({ trigger: "manual", maxPairs: eff.maxPairsPerScan, forceRefresh: refresh });
    s.lastScanCompletedAt = Date.now();
    s.lastScanStatus = summary.status;
    s.lastScanDurationMs = summary.durationMs;
    s.lastScanRunId = summary.runId;
    s.nextScanAt = Date.now() + settings.scanIntervalSeconds * 1000;
    return { accepted: true, reason: null, runId: summary.runId, summary };
  } catch (err) {
    s.lastScanError = (err as Error).message;
    return { accepted: false, reason: (err as Error).message, runId: null };
  } finally {
    s.busy = false;
  }
}

export function scanProgressFromDb(runId: number | null) {
  if (!runId) return null;
  return db
    .select({
      pairsSelected: scanRuns.pairsSelected,
      pairsScanned: scanRuns.pairsScanned,
      pairsFailed: scanRuns.pairsFailed,
      pairsPending: scanRuns.pairsPending,
      status: scanRuns.status,
      startedAt: scanRuns.startedAt,
      finishedAt: scanRuns.finishedAt,
      durationMs: scanRuns.durationMs,
    })
    .from(scanRuns)
    .where(eq(scanRuns.id, runId))
    .limit(1);
}
