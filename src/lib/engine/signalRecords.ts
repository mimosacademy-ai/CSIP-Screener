/** Every graded signal as it was written down, a page at a time: what was known when it was given, how it ended and when that was read. */
import { and, desc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { signalLedger } from "@/db/schema";
import { isSignalTimeframe, type SignalTimeframe } from "@/lib/config";
import type { SignalContext } from "./ledger";
import { type SignalStage, stageOf } from "./stage";
import { strategyLabel } from "./strategies";
import { grossRiskReward, type TradePlan, type TradeState } from "./trade";

export const PAGE = 40;
export const SHOWS = ["all", "open", "won", "lost", "unfilled"] as const;
export type RecordFilter = { tf: SignalTimeframe | null; show: (typeof SHOWS)[number]; symbol: string | null; before: [number, string] | null };
export function readRecordFilter(q: URLSearchParams): RecordFilter {
  const symbol = (q.get("symbol") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20), tf = q.get("tf"), cut = (q.get("before") ?? "").split("~");
  const at = Math.trunc(Number(cut[0])), id = (cut[1] ?? "").replace(/[^\x20-\x7e]/g, "").slice(0, 80);
  return { tf: isSignalTimeframe(tf) ? tf : null, show: SHOWS.find((x) => x === q.get("show")) ?? "all", symbol: symbol || null, before: cut.length === 2 && cut[0] && at > 0 && at < 4e12 ? [at, id] : null };
}

const LOST_MS = 2 * 86_400_000;
type Row = typeof signalLedger.$inferSelect;
export function recordOf(r: Row, now: number) {
  const plan = r.plan as TradePlan, st = r.state as TradeState, c = r.context as Partial<SignalContext> | null;
  const lost = !r.closedAt && plan.entryExpiresMs + plan.maxHoldMs + LOST_MS < now;
  const stage: SignalStage = stageOf(r.status, r.closedAt !== null, r.tpHit, lost);
  return {
    id: r.id, symbol: r.symbol, exchange: r.exchange, tf: r.tf, direction: r.direction, strategy: r.strategy, strategyLabel: strategyLabel(r.strategy), rules: r.strategyVersion, configId: r.configId, grade: r.grade, score: r.score, regime: r.regime,
    /** Close of the candle it was made from, and when the server wrote it down. */
    candleClosedAt: r.confirmedAt.getTime(), recordedAt: r.recordedAt.getTime(), late: r.late,
    entry: plan.entry, zone: [plan.zoneLow, plan.zoneHigh] as const, stop: plan.stop, targets: plan.tp, rr: grossRiskReward(plan.entry, plan.stop, plan.tp[2]), netRr: c?.netRr ?? null, costPct: r.costPct, trails: Boolean(plan.trail),
    expiresAt: plan.entryExpiresMs, longestMs: plan.maxHoldMs,
    stage, status: r.status, fill: st.fill, filledAt: st.filledMs, exit: st.exit, endedAt: r.closedAt?.getTime() ?? null, evaluatedTo: r.readTo, tpHit: r.tpHit, best: st.mfe, worst: st.mae, r: r.r, ambiguous: st.ambiguous,
    supports: c?.supports ?? [], against: c?.against ?? [], missing: c?.missing ?? [], conditions: c?.conditions ?? [], strategies: c?.strategies ?? [r.strategy], readings: c?.readings ?? null,
  };
}
export type SignalRecord = ReturnType<typeof recordOf>;

export async function signalRecords(f: RecordFilter, now = Date.now()) {
  const shown = { all: undefined, open: isNull(signalLedger.closedAt), won: sql`${signalLedger.r} > 0`, lost: sql`${signalLedger.r} <= 0`, unfilled: and(isNotNull(signalLedger.closedAt), isNull(signalLedger.r)) }[f.show];
  const rows = await db.select().from(signalLedger).where(and(
    f.tf ? eq(signalLedger.tf, f.tf) : undefined, f.symbol ? sql`${signalLedger.symbol} like ${`${f.symbol}%`}` : undefined, shown,
    f.before ? or(lt(signalLedger.confirmedAt, new Date(f.before[0])), and(eq(signalLedger.confirmedAt, new Date(f.before[0])), lt(signalLedger.id, f.before[1]))) : undefined,
  )).orderBy(desc(signalLedger.confirmedAt), desc(signalLedger.id)).limit(PAGE + 1);
  const page = rows.slice(0, PAGE).map((r) => recordOf(r, now)), last = page.at(-1);
  return { at: now, rows: page, next: rows.length > PAGE && last ? `${last.candleClosedAt}~${last.id}` : null };
}
export type SignalRecords = Awaited<ReturnType<typeof signalRecords>>;
