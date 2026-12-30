import { NextResponse } from "next/server";
import { sharedAnswer } from "@/lib/answers";
import { boardRows } from "@/lib/engine/board";
import { getEffectiveSettings } from "@/lib/engine/presets";
import type { BoardResponse, BoardRow } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Latest checklist for every pair and timeframe, closest setups first. Without a limit every chart is sent. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const tf = url.searchParams.get("tf");
  const limit = Math.max(1, Number(url.searchParams.get("limit")) || Infinity);
  const [settings, rows] = await Promise.all([getEffectiveSettings(), sharedAnswer("board", boardRows)]);
  const all = rows.filter((r) => !tf || r.timeframe === tf);
  const passed = (r: BoardRow) => r.detail.gates.filter((g) => g.pass).length;
  const primaries = (r: BoardRow) => r.detail.gates.filter((g) => g.pass && (g.name === "Ultimate SMC" || g.name.startsWith("VuManChu"))).length;
  all.sort((a, b) => Number(b.detail.setup) - Number(a.detail.setup) || primaries(b) - primaries(a) || passed(b) - passed(a) || b.score - a.score);
  const body: BoardResponse = {
    rows: all.slice(0, limit),
    total: all.length,
    ready: all.filter((r) => r.detail.setup).length,
    bothPrimaries: all.filter((r) => primaries(r) === 2).length,
    minScore: settings.minScore,
    wtLevels: { overbought: settings.vuManChu.obLevel, oversold: settings.vuManChu.osLevel },
  };
  return NextResponse.json(body);
}
