import { NextResponse } from "next/server";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { priceHubStats, tickPriceHub } from "@/lib/stream/priceHub";
import { ensureScheduler, schedulerInfo } from "@/lib/engine/scheduler";
import { db } from "@/db";
import { scanJobs } from "@/db/schema";
import { desc, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

/** Market-data diagnostics panel: REST/WS health, staleness, reconnection counts. */
export async function GET() {
  ensureScheduler();
  tickPriceHub();
  const reg = await getRegistry();
  const bin = getBinanceHealth();
  const hub = priceHubStats();
  const [lastRun] = await db.select().from(scanJobs).orderBy(desc(scanJobs.startedAt)).limit(1);
  const failures = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(scanJobs)
    .where(sql`${scanJobs.failedTasks} > 0`);
  const now = Date.now();
  return NextResponse.json({
    providers: reg.reports,
    active: reg.active.id,
    activeStatus: reg.activeStatus,
    binance: {
      restFapi: bin.restFapi,
      vision: bin.vision,
      spotDataApi: bin.spotDataApi,
      websocket: bin.websocket,
      mode: bin.mode,
      reason: bin.reason ?? null,
      checkedAt: bin.checkedAt,
      turnoverSource: binanceTurnoverSource(),
    },
    priceHub: { ...hub, stalePriceAgeMs: hub.lastMessageAt ? now - hub.lastMessageAt : null },
    scan: {
      scheduler: schedulerInfo(),
      lastRun: lastRun ?? null,
      runsWithFailures: failures[0]?.n ?? 0,
    },
    checks: {
      dataFreshnessMs: hub.lastMessageAt ? now - hub.lastMessageAt : null,
      stale: hub.lastMessageAt ? now - hub.lastMessageAt > hub.staleThresholdMs : true,
    },
  });
}
