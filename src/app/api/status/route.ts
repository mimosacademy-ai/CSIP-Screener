import { NextResponse } from "next/server";
import { desc, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts, instruments, scanRuns, signals } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { ensureScheduler, schedulerInfo } from "@/lib/engine/scheduler";
import { priceHubStats } from "@/lib/stream/priceHub";
import { isScanRunning } from "@/lib/engine/scanner";

export const dynamic = "force-dynamic";

export async function GET() {
  ensureScheduler();
  const settings = await getSettings();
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
      inArray(signals.status, [
        "SETUP_DETECTED",
        "WAITING_FOR_TRIGGER",
        "ENTRY_TRIGGERED",
        "ACTIVE_SIGNAL",
        "TP1_HIT",
        "TP2_HIT",
      ]),
    )
    .groupBy(signals.direction, signals.status);

  const highRated = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(signals)
    .where(
      sql`${signals.score} >= 80 and ${signals.status} in ('SETUP_DETECTED','WAITING_FOR_TRIGGER','ENTRY_TRIGGERED','ACTIVE_SIGNAL','TP1_HIT','TP2_HIT')`,
    );

  const [lastRun] = await db.select().from(scanRuns).orderBy(desc(scanRuns.startedAt)).limit(1);
  const unread = await db.select({ n: sql<number>`count(*)::int` }).from(alerts).where(sql`${alerts.readAt} is null`);
  const totalAlerts = await db.select({ n: sql<number>`count(*)::int` }).from(alerts);

  return NextResponse.json({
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
      weights: settings.weights,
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
      websocket: "wss://fstream.binance.com/ws/!miniTicker@arr",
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
  const settings = await getSettings();
  return NextResponse.json({
    ok: true,
    message: `Scheduler ensured. Scan interval ${settings.scanIntervalSeconds}s. Use POST /api/scan to force a scan.`,
  });
}
