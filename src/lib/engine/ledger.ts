/**
 * The permanent record of every graded signal and how it ended. The board itself lives in memory and forgets a signal
 * after a day or two; this is what a win rate can be counted from.
 *
 * Written after every closed candle. A row that has ended is never changed again.
 */
import { and, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { signalLedger } from "@/db/schema";
import { type Direction, TF_MS, type Timeframe } from "@/lib/config";
import { log } from "@/lib/health";
import type { CandleLike } from "@/lib/indicators/core";
import { closedCandles } from "@/lib/providers/types";
import { providerById } from "@/lib/providers/registry";
import { countGaps, getCandles } from "./candles";
import { type FollowedOpportunity, type Grade, sideOf } from "./opportunity";
import { stepTrade, type TradePlan, type TradeState } from "./trade";

/** `inWindow` is false for one too old to be on the board: it may finish a row but never starts one. */
export type Found = { symbol: string; exchange: string; tf: Timeframe; direction: Direction; grade: Grade; score: number; strategy: string; plan: TradePlan; state: TradeState; readTo: number; inWindow: boolean; regime?: string; configId?: string | null; context?: SignalContext };

const round = (v: number) => Number(v.toPrecision(4));
/** Everything that was known when the signal was given and is not in its plan. It is written once, so a later version of the rules can never rewrite why it was given. */
export const contextOf = (o: FollowedOpportunity) => ({
  strategies: o.strategies, kind: o.kind, side: sideOf(o.regime, o.direction), raw: o.raw, parts: Object.fromEntries(o.parts.map((p) => [p.key, round(p.value)])), supports: o.supports, against: o.against, missing: o.missing,
  conditions: o.conditions, htf: o.htf, stopAtr: round(o.stopAtr), costShare: round(o.costShare), netRr: round(o.netRr), atrPct: round(o.atrPct), readings: o.readings,
});
export type SignalContext = ReturnType<typeof contextOf>;
type Context = { exchange: string; costPct: number; version: string; limits: Record<Timeframe, number>; now: number };
type Row = typeof signalLedger.$inferInsert;

export const ledgerId = (f: Pick<Found, "symbol" | "tf" | "direction" | "plan">) => `${f.symbol}-${f.tf}-${f.direction}-${f.plan.confirmedMs}`;
const BATCH = 200;
/** Signals of pairs that left the list, followed to their end this many at a time. */
const LEFT_PER_ROUND = 20;
const RETRY_MS = 6 * 3_600_000;
/** After a change of exchange the open signals of the one before are followed there: this many charts at a time, each once an hour. */
const ELSEWHERE_PER_ROUND = 40;
const ELSEWHERE_RETRY_MS = 3_600_000;
const MOST_BARS = 1000;
/** A signal that stands still is still written this often, so that the time it was read to stays true. */
const TOUCH_MS = 3 * 3_600_000;

const g = globalThis as typeof globalThis & { __ledger?: { done: Set<string>; tried: Map<string, number> } };
const memory = () => (g.__ledger ??= { done: new Set(), tried: new Map() });

const outcome = (st: TradeState) => ({ state: st, status: st.status as string, tpHit: st.tpHit, r: st.r, closedAt: st.phase === "CLOSED" && st.closedMs !== null ? new Date(st.closedMs) : null });
const same = (a: TradeState, b: TradeState) => a.phase === b.phase && a.status === b.status && a.tpHit === b.tpHit && a.fill === b.fill && a.mfe === b.mfe && a.mae === b.mae;

/** Moves a signal on with candles it has not seen. Null when they do not reach back to where it stands. */
export function follow(plan: TradePlan, state: TradeState, readTo: number, candles: CandleLike[], costPct: number): { state: TradeState; readTo: number } | null {
  if (!candles.length || candles[0].openTimeMs > readTo) return null;
  let st = state;
  let to = readTo;
  for (const c of candles) {
    if (c.openTimeMs < readTo) continue;
    st = stepTrade(plan, st, { openMs: c.openTimeMs, closeMs: c.closeTimeMs, open: c.open, high: c.high, low: c.low, close: c.close }, costPct);
    to = c.closeTimeMs + 1;
  }
  return { state: st, readTo: to };
}

async function write(rows: Row[]) {
  for (let i = 0; i < rows.length; i += BATCH) {
    await db.insert(signalLedger).values(rows.slice(i, i + BATCH)).onConflictDoUpdate({
      target: signalLedger.id,
      set: { state: sql`excluded.state`, status: sql`excluded.status`, tpHit: sql`excluded.tp_hit`, r: sql`excluded.r`, closedAt: sql`excluded.closed_at`, readTo: sql`excluded.read_to` },
      // An ended signal stays as it ended, and one is never followed with the prices of another exchange.
      setWhere: sql`${signalLedger.closedAt} is null and ${signalLedger.exchange} = excluded.exchange`,
    });
  }
}

async function moveOn(r: typeof signalLedger.$inferSelect, candles: CandleLike[]): Promise<void> {
  const next = follow(r.plan as TradePlan, r.state as TradeState, r.readTo, candles, r.costPct);
  if (!next) return;
  await db.update(signalLedger).set({ ...outcome(next.state), readTo: next.readTo }).where(and(eq(signalLedger.id, r.id), isNull(signalLedger.closedAt)));
}

/**
 * Follows the open signals of exchanges that are not in use now, each with the candles of its own exchange. Without this
 * a change of exchange left them open for good. Returns the ids that are still open there.
 */
export async function followElsewhere(active: string, tried: Map<string, number>, now: number): Promise<Set<string>> {
  const rows = await db.select().from(signalLedger).where(and(isNull(signalLedger.closedAt), ne(signalLedger.exchange, active)));
  const charts = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.readTo + TF_MS[r.tf as Timeframe] > now || now - (tried.get(r.id) ?? 0) <= ELSEWHERE_RETRY_MS) continue;
    const key = `${r.exchange}:${r.symbol}:${r.tf}`;
    charts.set(key, [...(charts.get(key) ?? []), r]);
  }
  const from = (l: typeof rows) => Math.min(...l.map((r) => r.readTo));
  const failures = new Map<string, number>();
  for (const list of [...charts.values()].sort((a, b) => from(a) - from(b)).slice(0, ELSEWHERE_PER_ROUND)) {
    const { exchange, symbol } = list[0], tf = list[0].tf as Timeframe;
    const provider = providerById(exchange);
    // One that does not answer is left alone until the next round.
    if (!provider || (failures.get(exchange) ?? 0) >= 2) continue;
    for (const r of list) tried.set(r.id, now);
    try {
      const startMs = from(list);
      const limit = Math.min(MOST_BARS, Math.ceil((now - startMs) / TF_MS[tf]) + 1);
      const candles = closedCandles(await provider.getKlines({ symbol, tf, startMs, limit }), now);
      failures.delete(exchange);
      if (countGaps(candles, tf) > 0) continue;
      for (const r of list) await moveOn(r, candles);
    } catch {
      failures.set(exchange, (failures.get(exchange) ?? 0) + 1);
    }
  }
  return new Set(rows.map((r) => r.id));
}

type Span = { id: string; symbol: string; tf: string; direction: string; confirmedAt: Date; closedAt: Date | null };

/**
 * The rules keep one signal at a time on a chart and side. They are worked out again from the candles held, so after a
 * restart or a change of exchange they can place one over another that is already recorded. The recorded one counts;
 * `known` has to hold every row that was open at some time since the first of `rows` was given.
 */
export function withoutOverlaps<T extends Span>(rows: T[], known: Span[]): T[] {
  const ids = new Set(known.map((k) => k.id));
  const side = (s: Span) => `${s.symbol}:${s.tf}:${s.direction}`;
  const end = (s: Span) => s.closedAt?.getTime() ?? Infinity;
  const taken = new Map<string, Span[]>();
  for (const k of known) taken.set(side(k), [...(taken.get(side(k)) ?? []), k]);
  return rows.filter((r) => ids.has(r.id) || !(taken.get(side(r)) ?? []).some((k) => r.confirmedAt.getTime() < end(k) && k.confirmedAt.getTime() < end(r)));
}

async function dropOverlaps(rows: Row[], open: Map<string, unknown>): Promise<Row[]> {
  const starts = rows.filter((r) => !open.has(r.id));
  if (!starts.length) return rows;
  const first = new Date(Math.min(...starts.map((r) => r.confirmedAt.getTime())));
  const known = await db.select({ id: signalLedger.id, symbol: signalLedger.symbol, tf: signalLedger.tf, direction: signalLedger.direction, confirmedAt: signalLedger.confirmedAt, closedAt: signalLedger.closedAt })
    .from(signalLedger).where(or(isNull(signalLedger.closedAt), gt(signalLedger.closedAt, first)));
  // One that ends in this very round stands as it ended.
  const ending = new Map(rows.filter((r) => open.has(r.id)).map((r) => [r.id, r.closedAt ?? null]));
  return withoutOverlaps(rows.map((r) => ({ ...r, closedAt: r.closedAt ?? null })), known.map((k) => ({ ...k, closedAt: k.closedAt ?? ending.get(k.id) ?? null })));
}

/** Stores what the scan found. A fault here is logged and costs the board nothing: the next candle writes it again. */
export async function recordFound(found: Found[], ctx: Context): Promise<void> {
  if (!found.length) return;
  try {
    const { done, tried } = memory();
    const open = new Map((await db.select().from(signalLedger).where(and(isNull(signalLedger.closedAt), eq(signalLedger.exchange, ctx.exchange)))).map((r) => [r.id, r]));
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (const f of found) {
      const id = ledgerId(f);
      if (seen.has(id)) continue;
      seen.add(id);
      const known = open.get(id);
      if (done.has(id) || (!known && !f.inWindow) || (known && same(known.state as TradeState, f.state) && f.readTo - known.readTo < Math.max(TOUCH_MS, TF_MS[f.tf]))) continue;
      rows.push({
        id, exchange: f.exchange, symbol: f.symbol, tf: f.tf, direction: f.direction, grade: f.grade, score: Math.round(f.score), strategy: f.strategy, strategyVersion: ctx.version,
        confirmedAt: new Date(f.plan.confirmedMs), plan: f.plan, readTo: f.readTo, costPct: ctx.costPct, regime: f.regime ?? null, configId: f.configId ?? null, context: f.context ?? null, late: ctx.now - f.plan.confirmedMs > TF_MS[f.tf], ...outcome(f.state),
      });
    }
    // A pair that left the most traded ones, or is on hold, is not read any more. Leaving its signals open would hide how they ended.
    const left = [...open.values()].filter((r) => !seen.has(r.id) && r.readTo + TF_MS[r.tf as Timeframe] <= ctx.now && ctx.now - (tried.get(r.id) ?? 0) > RETRY_MS).sort((a, b) => a.readTo - b.readTo);
    for (const r of left.slice(0, LEFT_PER_ROUND)) {
      const tf = r.tf as Timeframe;
      tried.set(r.id, ctx.now);
      const c = await getCandles(r.symbol, tf, ctx.limits[tf]).catch(() => null);
      if (!c || c.provider !== r.exchange || c.gaps > 0) continue;
      await moveOn(r, c.candles);
    }
    // After those, so that one of them that has ended does not hold back the next signal of its chart.
    const kept = await dropOverlaps(rows, open);
    await write(kept);
    for (const r of kept) if (r.closedAt) done.add(r.id);
    for (const id of done) if (!seen.has(id)) done.delete(id);

    const elsewhere = await followElsewhere(ctx.exchange, tried, ctx.now);
    for (const id of tried.keys()) if (!open.has(id) && !elsewhere.has(id)) tried.delete(id);
  } catch (err) {
    log("warn", "signal-ledger", { error: (err as Error).message });
  }
}
