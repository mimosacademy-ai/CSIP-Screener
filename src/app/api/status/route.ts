import { NextResponse } from "next/server";
import { and, desc, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts, instruments, scanJobs, signals } from "@/db/schema";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { OPEN_SIGNAL_STATUSES } from "@/lib/config";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { ensureScheduler, schedulerInfo } from "@/lib/engine/scheduler";
import { isStale, lastGoodScan } from "@/lib/engine/watch";
import { priceHubStats } from "@/lib/stream/priceHub";
import { isScanRunning } from "@/lib/engine/v3scanner";

export const dynamic = "force-dynamic";

export async function GET() {
  ensureScheduler();
  const settings = await getEffectiveSettings();
  const reg = await getRegistry();

  const [counts] = await db
    .select({
      pairs: sql<number>`count(*)::int`,
      historyOk: sql<number>`count(*) filter (where ${instruments.historyOk})::int`,
    })
    .from(instruments);

  const signalCounts = await db
    .select({
      direction: signals.direction,
      status: signals.status,
      n: sql<number>`count(*)::int`,
      bestScore: sql<number>`max(${signals.score})::int`,
    })
    .from(signals)
    .where(
      inArray(signals.status, OPEN_SIGNAL_STATUSES),
    )
    .groupBy(signals.direction, signals.status);

  const highRated = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(signals)
    .where(
      and(gte(signals.score, 80), inArray(signals.status, OPEN_SIGNAL_STATUSES)),
    );

  const [lastRun] = await db.select().from(scanJobs).orderBy(desc(scanJobs.startedAt)).limit(1);
  const unread = await db.select({ n: sql<number>`count(*)::int` }).from(alerts).where(sql`${alerts.readAt} is null`);
  const totalAlerts = await db.select({ n: sql<number>`count(*)::int` }).from(alerts);

  const lastScan = await lastGoodScan();
  return NextResponse.json({
    scanStale: { lastFinishedAt: lastScan, stale: isStale(lastScan, Date.now(), settings.alerts.staleScanMinutes) },
    settings: {
      exchange: settings.exchange,
      universeSize: settings.universeSize,
      scanIntervalSeconds: settings.scanIntervalSeconds,
      universeRefreshSeconds: settings.universeRefreshSeconds,
      preferredTimeframe: settings.preferredTimeframe,
      backtestPeriodDays: settings.backtestPeriodDays,
      backtestEntryTf: settings.backtestEntryTf,
      minScore: settings.minScore,
      minRiskReward: settings.minRiskReward,
      slAtrBuffer: settings.slAtrBuffer,
      tpR: settings.tpR,
      weights: settings.scoreWeights,
    },
    provider: {
      primary: reg.primary.id,
      active: reg.active.id,
      label: reg.active.label,
      status: reg.activeStatus,
      failover: reg.failover,
      reports: reg.reports,
      binance: getBinanceHealth(),
      turnoverSource: binanceTurnoverSource(),
    },
    scheduler: schedulerInfo(),
    priceHub: priceHubStats(),
    scan: { running: isScanRunning(), lastRun: lastRun ?? null },
    universe: counts,
    signals: {
      long: signalCounts.filter((s) => s.direction === "LONG").reduce((a, b) => a + b.n, 0),
      short: signalCounts.filter((s) => s.direction === "SHORT").reduce((a, b) => a + b.n, 0),
      byStatus: signalCounts,
      highRated: highRated[0]?.n ?? 0,
    },
    alerts: { unread: unread[0]?.n ?? 0, total: totalAlerts[0]?.n ?? 0 },
    timestamp: new Date().toISOString(),
  });
}

export async function POST() {
  ensureScheduler();
  const settings = await getEffectiveSettings();
  return NextResponse.json({
    ok: true,
    message: `Scheduler ensured. Scan interval ${settings.scanIntervalSeconds}s. Use POST /api/scan to force a scan.`,
  });
}
