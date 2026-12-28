import { NextResponse } from "next/server";
import { scheduleInfo, requestManualScan, ensureScheduler } from "@/lib/engine/scheduler";
import { getBinanceHealth, binanceTurnoverSource, getRegistry } from "@/lib/providers/registry";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Authoritative schedule payload — the frontend countdown is computed from this. */
export async function GET() {
  ensureScheduler();
  const [info, settings, reg] = await Promise.all([scheduleInfo(), getSettings(), getRegistry()]);
  return NextResponse.json({
    ...info,
    provider: {
      active: reg.active.id,
      status: reg.activeStatus,
      turnoverSource: binanceTurnoverSource(),
      binanceMode: getBinanceHealth().mode,
    },
    serverTimeIso: new Date(info.serverTime).toISOString(),
  });
}

/** SCAN NOW: starts a real backend scan (run-lock protected, never duplicated). */
export async function POST(req: Request) {
  ensureScheduler();
  const url = new URL(req.url);
  const refresh = url.searchParams.get("refresh") === "1";
  const limit = Number(url.searchParams.get("limit") ?? 0);
  const res = await requestManualScan(refresh, limit > 0 ? limit : undefined);
  return NextResponse.json(res, { status: res.accepted ? 202 : 409 });
}
