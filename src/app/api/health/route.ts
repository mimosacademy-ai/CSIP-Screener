import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { ensureScheduler, schedulerInfo } from "@/lib/engine/scheduler";
import { isStale, lastGoodScan } from "@/lib/engine/watch";
import { getSettings } from "@/lib/settings";
import { priceHubStats } from "@/lib/stream/priceHub";

export const dynamic = "force-dynamic";

/** `?brief=1` only says that the server is awake. `?scan=1` answers 503 when scans have stopped, for an uptime monitor. The plain check does not, or the host would restart the app. */
export async function GET(req: Request) {
  if (new URL(req.url).searchParams.get("brief") === "1") {
    ensureScheduler();
    return new Response(null, { status: 204 });
  }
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
  let scan: { lastFinishedAt: string | null; stale: boolean } | null = null;
  try {
    const last = await lastGoodScan();
    scan = { lastFinishedAt: last ? new Date(last).toISOString() : null, stale: isStale(last, Date.now(), (await getSettings()).alerts.staleScanMinutes || 15) };
  } catch {
    /* reported as a database error */
  }
  const down = new URL(req.url).searchParams.get("scan") === "1" && (!scan?.lastFinishedAt || scan.stale);
  return NextResponse.json({
    scan,
    status: dbOk ? "ok" : "degraded",
    database: { ok: dbOk, error: dbError },
    provider,
    scheduler: schedulerInfo(),
    priceHub: priceHubStats(),
    latencyMs: Date.now() - started,
    timestamp: new Date().toISOString(),
  }, { status: down ? 503 : 200 });
}
