import { NextResponse } from "next/server";
import { runPriceTick, runScan } from "@/lib/engine/scanner";
import { ensureScheduler } from "@/lib/engine/scheduler";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  ensureScheduler();
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") ?? "scan";
  const refresh = url.searchParams.get("refresh") === "1";
  const settings = await getSettings();
  const limit = Number(url.searchParams.get("limit") ?? 0);
  if (limit > 0 && limit <= settings.universeSize) {
    settings.maxPairsPerScan = limit;
  }
  try {
    if (mode === "tick") {
      const res = await runPriceTick();
      return NextResponse.json({ mode, ...res });
    }
    const res = await runScan(mode === "manual" ? "manual-api" : mode, refresh);
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function GET() {
  ensureScheduler();
  const settings = await getSettings();
  return NextResponse.json({
    running: false,
    scanIntervalSeconds: settings.scanIntervalSeconds,
    maxPairsPerScan: settings.maxPairsPerScan,
    hint: "POST /api/scan?mode=scan|tick&refresh=0|1&limit=N",
  });
}
