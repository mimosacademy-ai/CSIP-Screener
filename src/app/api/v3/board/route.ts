import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getEffectiveSettings } from "@/lib/engine/presets";
import type { BoardResponse, BoardRow } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Latest checklist for every pair and timeframe, closest setups first. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const tf = url.searchParams.get("tf");
  const limit = Math.max(1, Math.min(450, Number(url.searchParams.get("limit")) || 60));
  const settings = await getEffectiveSettings();
  const res = await db.execute(sql`
    select t.symbol, t.timeframe, t.signal_action as action, t.score, t.entry_status as "entryStatus",
           t.detail, t.completed_at as "checkedAt", i.price_change_pct_24h as "change24h", i.turnover_24h as "turnover24h"
    from (
      select distinct on (symbol, timeframe) *
      from scan_tasks
      where status = 'COMPLETED' and detail is not null
        and scan_job_id >= (select coalesce(max(id), 0) - 1 from scan_jobs)
        -- the scan before this one may be from before the server slept
        and completed_at > (select max(completed_at) from scan_tasks where status = 'COMPLETED' and scan_job_id >= (select coalesce(max(id), 0) - 1 from scan_jobs)) - interval '30 minutes'
      order by symbol, timeframe, scan_job_id desc
    ) t
    join instruments i on i.symbol = t.symbol
    ${tf ? sql`where t.timeframe = ${tf}` : sql``}
  `);
  const all = (res as unknown as { rows: BoardRow[] }).rows;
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
