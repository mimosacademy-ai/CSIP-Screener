import { NextResponse } from "next/server";
import { ensureScheduler, requestManualScan } from "@/lib/engine/scheduler";
import { isScanRunning, monitorEntryValidity } from "@/lib/engine/v3scanner";
import { getEffectiveSettings } from "@/lib/engine/presets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** ?mode=tick re-checks open signals against live prices; anything else runs a full scan. */
export async function POST(req: Request) {
  ensureScheduler();
  const url = new URL(req.url);
  try {
    if (url.searchParams.get("mode") === "tick") {
      return NextResponse.json({ mode: "tick", ...(await monitorEntryValidity()) });
    }
    const limit = Number(url.searchParams.get("limit") ?? 0);
    const res = await requestManualScan(url.searchParams.get("refresh") === "1", limit > 0 ? limit : undefined);
    return NextResponse.json(res, { status: res.accepted ? 200 : 409 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function GET() {
  ensureScheduler();
  const settings = await getEffectiveSettings();
  return NextResponse.json({
    running: isScanRunning(),
    scanIntervalSeconds: settings.scanIntervalSeconds,
    maxPairsPerScan: settings.maxPairsPerScan,
    hint: "POST /api/scan?mode=scan|tick&refresh=0|1&limit=N",
  });
}
