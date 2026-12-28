import { NextResponse } from "next/server";
import { getSettings } from "@/lib/settings";
import { getUniverse, refreshUniverse } from "@/lib/engine/universe";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const settings = await getSettings();
  const limit = Number(url.searchParams.get("limit") ?? settings.universeSize);
  const rows = await getUniverse(Number.isFinite(limit) ? limit : settings.universeSize);
  return NextResponse.json({ rows, count: rows.length });
}

/** Force a universe refresh straight from the exchange. */
export async function POST() {
  const settings = await getSettings();
  const res = await refreshUniverse(settings);
  return NextResponse.json({
    provider: res.provider,
    totalInstruments: res.totalInstruments,
    totalTickers: res.totalTickers,
    excluded: res.excluded,
    rows: res.rows,
    count: res.rows.length,
  });
}
