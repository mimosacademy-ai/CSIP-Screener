import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getRegistry, registryNow } from "@/lib/providers/registry";
import { ensureScheduler } from "@/lib/engine/scheduler";
import { isStale, lastGoodScan } from "@/lib/engine/watch";
import { getSettings } from "@/lib/settings";
import { databaseLayout } from "@/db/layout";
import { within } from "@/lib/within";

export const dynamic = "force-dynamic";

/** The host restarts the app when this takes 5 seconds, so a busy database or exchange may only delay it by less than that. */
const PATIENCE_MS = 1_500;

/** `?brief=1` only says that the server is awake. `?scan=1` answers 503 when scans have stopped, for an uptime monitor. The plain check does not, or the host would restart the app. Both answer 503 when the database lacks a table or column this version needs, so that the host keeps the version that works. */
export async function GET(req: Request) {
  if (new URL(req.url).searchParams.get("brief") === "1") {
    ensureScheduler();
    return new Response(null, { status: 204 });
  }
  const started = Date.now();
  const forMonitor = new URL(req.url).searchParams.get("scan") === "1";
  const patience = forMonitor ? 15_000 : PATIENCE_MS;
  let dbOk = false;
  // This answer needs no password, so it says that something is wrong and not what: details are on the System page.
  const [answered, reg, scan, layout] = await Promise.all([
    within(db.execute(sql`select 1`), patience).catch(() => null),
    // The last known exchange is enough here. Asking them again goes on in the background.
    (async () => {
      const asked = getRegistry();
      asked.catch(() => undefined);
      return registryNow() ?? (await within(asked, patience));
    })().catch(() => null),
    within(
      (async () => {
        const last = await lastGoodScan();
        return { lastFinishedAt: last ? new Date(last).toISOString() : null, stale: isStale(last, Date.now(), (await getSettings()).alerts.staleScanMinutes || 15) };
      })(),
      patience,
    ).catch(() => null), // reported as a database error
    // Null when the database did not say. Only a certain answer may hold back a new version.
    within(databaseLayout(db), patience).catch(() => null),
  ]);
  ensureScheduler();
  dbOk = answered !== null;
  const behind = layout?.state === "behind";
  const down = behind || (forMonitor && (!scan?.lastFinishedAt || scan.stale));
  return NextResponse.json({
    scan,
    status: dbOk && !behind ? "ok" : "degraded",
    database: { ok: dbOk, layout: layout?.state ?? null },
    marketData: reg ? (reg.activeStatus === "CONNECTED" ? "ok" : "degraded") : null,
    latencyMs: Date.now() - started,
    timestamp: new Date().toISOString(),
  }, { status: down ? 503 : 200 });
}
