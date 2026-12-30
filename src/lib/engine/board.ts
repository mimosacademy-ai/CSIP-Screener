/** The newest checklist of every chart, as the board and the coverage page read it. */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { BoardRow } from "@/lib/types";
import { DETAIL_SCANS } from "./v3scanner";

/**
 * A checklist is only written when it changed, so it may be a few scans old, while `checkedAt` is the last time
 * the chart was read. Charts that were not read in the last two scans are left out.
 */
export async function boardRows(): Promise<BoardRow[]> {
  const res = await db.execute(sql`
    with recent as (
      select * from scan_tasks where status = 'COMPLETED' and scan_job_id > (select coalesce(max(id), 0) from scan_jobs) - ${DETAIL_SCANS + 2}::int
    ), seen as (
      select symbol, timeframe, max(completed_at) as at, max(scan_job_id) as job, (array_agg(entry_status order by scan_job_id desc))[1] as entry_status from recent group by symbol, timeframe
    )
    select t.symbol, t.timeframe, t.signal_action as action, t.score, seen.entry_status as "entryStatus",
           t.detail, seen.at as "checkedAt", i.price_change_pct_24h as "change24h", i.turnover_24h as "turnover24h"
    from (select distinct on (symbol, timeframe) * from recent where detail is not null order by symbol, timeframe, scan_job_id desc) t
    join seen on seen.symbol = t.symbol and seen.timeframe = t.timeframe
    join instruments i on i.symbol = t.symbol
    where i.rank < 9999
      and seen.job >= (select coalesce(max(id), 0) - 1 from scan_jobs)
      -- the scan before this one may be from before the server slept
      and seen.at > (select max(completed_at) from recent) - interval '30 minutes'
  `);
  return (res as unknown as { rows: BoardRow[] }).rows;
}
