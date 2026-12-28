import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { ensureScheduler, schedulerInfo } from "@/lib/engine/scheduler";
import { priceHubStats } from "@/lib/stream/priceHub";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  let dbOk = false;
  let dbError: string | null = null;
  try {
    await db.execute(sql`select 1`);
    dbOk = true;
  } catch (err) {
    dbError = (err as Error).message;
  }
  let provider: unknown = null;
  try {
    const reg = await getRegistry();
    ensureScheduler();
    provider = {
      active: reg.active.id,
      status: reg.activeStatus,
      failover: reg.failover,
      binance: getBinanceHealth(),
      turnoverSource: binanceTurnoverSource(),
      reports: reg.reports,
    };
  } catch (err) {
    dbError = dbError ?? (err as Error).message;
  }
  return NextResponse.json({
    status: dbOk ? "ok" : "degraded",
    database: { ok: dbOk, error: dbError },
    provider,
    scheduler: schedulerInfo(),
    priceHub: priceHubStats(),
    latencyMs: Date.now() - started,
    timestamp: new Date().toISOString(),
  });
}
