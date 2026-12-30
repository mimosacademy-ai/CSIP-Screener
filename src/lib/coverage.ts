/** One answer to "is every pair really being watched, and what became of it?". Everything comes from the last scan and the live connections. */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { paperTrades, scanJobs, signalCandidates, signals } from "@/db/schema";
import { OPEN_SIGNAL_STATUSES } from "@/lib/config";
import { boardRows } from "@/lib/engine/board";
import type { ScanReport } from "@/lib/engine/diagnostics";
import { OVER_LIMIT } from "@/lib/engine/paper";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { type Preview, previewOf, renewPreviews } from "@/lib/engine/preview";
import { scheduleInfo } from "@/lib/engine/scheduler";
import { byCloseness, classify, type SetupView } from "@/lib/engine/setups";
import { lastChosenAt } from "@/lib/engine/universe";
import { primaryTrouble, registryNow } from "@/lib/providers/registry";
import { candleStreamStats } from "@/lib/stream/candleStream";
import { priceHubStats } from "@/lib/stream/priceHub";
import { sharedAnswer } from "@/lib/answers";

export type SetupRow = SetupView & { preview: Preview | null };

/** What the panel or the risk manager said about the full setups that did not become a signal. */
async function verdicts(setups: SetupView[]) {
  const ready = setups.filter((s) => s.ready);
  if (!ready.length) return setups;
  const rows = await db.select({ symbol: signalCandidates.symbol, tf: signalCandidates.tf, direction: signalCandidates.direction, reasons: signalCandidates.reasons, updatedAt: signalCandidates.updatedAt })
    .from(signalCandidates).where(and(inArray(signalCandidates.symbol, ready.map((s) => s.symbol)), gte(signalCandidates.updatedAt, new Date(Math.min(...ready.map((s) => s.candleCloseMs ?? Date.now())))))).orderBy(desc(signalCandidates.updatedAt));
  return setups.map((s) => {
    const mine = s.ready ? rows.find((r) => r.symbol === s.symbol && r.tf === s.timeframe && r.direction === s.direction && r.updatedAt.getTime() >= (s.candleCloseMs ?? 0)) : undefined;
    const reason = (mine?.reasons as string[] | null | undefined)?.join("; ");
    return reason ? { ...s, missing: s.missing.map((m) => (m.name === "Approval" ? { ...m, reason } : m)) } : s;
  });
}

async function read() {
  const now = Date.now();
  const day = new Date(now - 86_400_000);
  const [settings, [job], rows, open, ended, [over], schedule] = await Promise.all([
    getEffectiveSettings(),
    db.select({ id: scanJobs.id, status: scanJobs.status, completedAt: scanJobs.completedAt, durationMs: scanJobs.durationMs, provider: scanJobs.provider, market: scanJobs.market }).from(scanJobs).where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"])).orderBy(desc(scanJobs.id)).limit(1),
    sharedAnswer("board", boardRows),
    db.select({ symbol: signals.symbol, tf: signals.entryTf, direction: signals.direction, status: signals.status }).from(signals).where(inArray(signals.status, OPEN_SIGNAL_STATUSES)),
    db.select({ status: signals.entryStatus, n: sql<number>`count(*)::int` }).from(signals).where(gte(signals.exitAt, day)).groupBy(signals.entryStatus),
    db.select({ n: sql<number>`count(*)::int` }).from(signals).innerJoin(paperTrades, eq(paperTrades.signalId, signals.signalId)).where(and(inArray(signals.status, OPEN_SIGNAL_STATUSES), eq(paperTrades.status, OVER_LIMIT))),
    scheduleInfo(),
  ]);
  const market = job?.market as { report?: ScanReport; holds?: Record<string, string> } | null | undefined;
  const report = market?.report ?? null;
  const setups = rows.flatMap((r) => classify(r, market?.holds, new Set(open.map((o) => `${o.symbol}:${o.tf}:${o.direction}`))) ?? []).sort(byCloseness);
  const developing = await verdicts(setups.filter((s) => s.level === "DEVELOPING"));
  const watchlist = setups.filter((s) => s.level === "WATCHLIST");
  renewPreviews(developing);
  const scanAgeMs = job?.completedAt ? now - job.completedAt.getTime() : null;
  const reg = registryNow();
  const prices = priceHubStats();
  const outcome = (...names: string[]) => ended.filter((e) => names.includes(e.status ?? "")).reduce((a, e) => a + e.n, 0);
  return {
    at: now,
    target: settings.universeSize,
    provider: { active: reg?.active.id ?? job?.provider ?? null, primary: reg?.primary.id ?? null, status: reg?.activeStatus ?? "DISCONNECTED", failover: reg?.failover ?? false, trouble: primaryTrouble() },
    stream: candleStreamStats(now),
    prices: { transport: prices.transport, state: prices.state, followed: prices.desired, current: Math.max(0, prices.symbols - prices.staleSymbols), stale: prices.staleSymbols, lastMessageAt: prices.lastMessageAt },
    lastScan: job ? { id: job.id, status: job.status, at: job.completedAt?.toISOString() ?? null, ageMs: scanAgeMs, durationMs: job.durationMs } : null,
    /** False while the last scan is too old to say anything about now, as after the server slept. */
    current: scanAgeMs !== null && scanAgeMs <= 3 * settings.scanIntervalSeconds * 1000,
    listChosenAt: lastChosenAt(), nextScanAt: schedule.nextScanAt, scanning: schedule.scanning,
    report,
    signals: {
      open: open.length, waiting: open.filter((o) => o.status === "SETUP_DETECTED").length, running: open.filter((o) => o.status !== "SETUP_DETECTED").length, overLimit: over?.n ?? 0,
      expired24h: outcome("EXPIRED", "MISSED_ENTRY"), invalidated24h: outcome("INVALIDATED", "CANCELLED"), ended24h: ended.reduce((a, e) => a + e.n, 0),
    },
    levels: { developing: developing.length, watchlist: watchlist.length, none: setups.length - developing.length - watchlist.length, charts: rows.length },
    developing: developing.map((s): SetupRow => ({ ...s, preview: previewOf(s, now) })),
    watchlist,
  };
}

export type Coverage = Awaited<ReturnType<typeof read>>;
export const coverageNow = (): Promise<Coverage> => sharedAnswer("coverage", read);
/** Without the lists, for a page that asks every few seconds. */
export type CoverageBrief = Omit<Coverage, "developing" | "watchlist">;
export async function coverageBrief(): Promise<CoverageBrief> {
  const { developing: _d, watchlist: _w, report, ...rest } = await coverageNow();
  void _d;
  void _w;
  return { ...rest, report: report && { ...report, problems: [] } };
}
