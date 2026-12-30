/**
 * The live side of opportunity.ts: what was found on the pairs of the last scan, and where each one stands now.
 *
 * It is found again from closed candles after every candle, 24 hours back, so nothing is lost while a free server
 * sleeps. Kept in memory: never judged by the agent panel, published, traded on paper or sent.
 */
import { getSettings } from "@/lib/settings";
import { sharedAnswer } from "@/lib/answers";
import { type AppSettings, type EntryStatus, TF_MS, type Timeframe } from "@/lib/config";
import type { CandleLike } from "@/lib/indicators/core";
import { formingCandle } from "@/lib/stream/candleStream";
import { livePriceOn } from "@/lib/stream/priceHub";
import type { StrategySeries } from "./confluence";
import { findOpportunities, type Grade, type Opportunity } from "./opportunity";
import { roundTripCostPct, stepTrade, type TradeState } from "./trade";

export const OPPORTUNITY_HOURS = 24;
const WINDOW_MS = OPPORTUNITY_HOURS * 3_600_000;
/** A price older than this says nothing about an entry. */
const MAX_PRICE_AGE_MS = 60_000;
/** Ended ones sent to a page; they are all counted. */
const ENDED_SHOWN = 40;

/** CLOSED is an entry that has ended, so that a stop loss is never shown as merely expired. */
export type OpportunityStatus = "WATCHING" | "READY" | "TRIGGERED" | "EXPIRED" | "INVALIDATED" | "CLOSED";

export function statusOf(state: TradeState | null, expiresMs: number, now: number): OpportunityStatus {
  if (!state) return now < expiresMs ? "WATCHING" : "EXPIRED";
  if (state.phase === "OPEN") return "TRIGGERED";
  if (state.phase === "PENDING") return now < expiresMs ? "READY" : "EXPIRED";
  if (state.fill !== null) return "CLOSED";
  return state.status === "INVALIDATED" ? "INVALIDATED" : "EXPIRED";
}

type Row = { symbol: string; exchange: string };
/** `state` is null for one that is only forming. */
export type KeptOpportunity = Opportunity & Row & { id: string; tf: Timeframe; state: TradeState | null };

/** Reads one chart. Callers pass complete, current candles of one exchange only. */
export function readOpportunities(row: Row, tf: Timeframe, candles: CandleLike[], htf: Partial<Record<Timeframe, CandleLike[]>>, settings: AppSettings, now: number, series?: StrategySeries): KeptOpportunity[] {
  const from = now - WINDOW_MS;
  // From a day earlier, so that one still running from before the window holds back the same ones it did then.
  const run = findOpportunities({ tf, candles, htf, settings, fromMs: from - WINDOW_MS, series });
  const id = (o: Opportunity, kind: string) => `${row.exchange}-${row.symbol}-${tf}-${o.direction}-${kind}-${o.plan.confirmedMs}`;
  const keep = (o: Opportunity, state: TradeState | null, kind: string): KeptOpportunity => ({ ...o, symbol: row.symbol, exchange: row.exchange, tf, state, id: id(o, kind) });
  return [
    ...run.list.filter((o) => o.plan.confirmedMs >= from || o.state.phase === "OPEN").map((o) => keep(o, o.state, "OPP")),
    // What is forming is judged again on the next closed candle.
    ...run.watching.map((o) => keep({ ...o, plan: { ...o.plan, entryExpiresMs: o.plan.confirmedMs + TF_MS[tf] } }, null, "WATCH")),
  ];
}

type Batch = { at: number; pairs: number; onHold: number; unread: number; costPct: number; list: KeptOpportunity[] };
const g = globalThis as typeof globalThis & { __opportunities?: Batch };
export const keepOpportunities = (b: Omit<Batch, "costPct">, settings: AppSettings) => {
  g.__opportunities = { ...b, costPct: roundTripCostPct(settings) };
};

/** An entry that is still ahead, one that has been made, one that has ended. */
const STAGE: Record<OpportunityStatus, number> = { READY: 0, WATCHING: 0, TRIGGERED: 1, CLOSED: 2, INVALIDATED: 2, EXPIRED: 2 };
const GRADE: Record<Grade, number> = { A: 0, B: 1, C: 2 };
type Sortable = { status: OpportunityStatus; grade: Grade; score: number; at: number };
/** Those that can still be acted on first: there are many more that already entered, and they would hide them. Then by grade, then the newest. */
export const byQuality = (a: Sortable, b: Sortable) => STAGE[a.status] - STAGE[b.status] || GRADE[a.grade] - GRADE[b.grade] || b.at - a.at || b.score - a.score;

/** Three places are enough for a page, and a long list stays small. */
const short = (v: number) => Math.round(v * 1000) / 1000;

/** One opportunity as the page gets it, moved on with the open candle and the live price. */
export function view(o: KeptOpportunity, costPct: number, now: number, live: { price: number | null; open?: CandleLike | null }) {
  const { plan } = o;
  let state = o.state;
  const step = (openMs: number, c: Pick<CandleLike, "open" | "high" | "low" | "close">) => stepTrade(plan, state as TradeState, { openMs, closeMs: now, open: c.open, high: c.high, low: c.low, close: c.close }, costPct);
  if (state && live.open && live.open.openTimeMs >= plan.confirmedMs) state = step(live.open.openTimeMs, live.open);
  else if (state && live.price !== null) state = step(now, { open: live.price, high: live.price, low: live.price, close: live.price });
  const status = statusOf(state, plan.entryExpiresMs, now);
  const sign = plan.direction === "LONG" ? 1 : -1;
  const risk = state?.fill != null ? Math.abs(state.fill - plan.stop) : 0;
  return {
    id: o.id, symbol: o.symbol, exchange: o.exchange, tf: o.tf, direction: o.direction, grade: o.grade, score: o.score, strategies: o.strategies, kind: o.kind, status,
    price: live.price, trigger: o.trigger, zoneLow: plan.zoneLow, zoneHigh: plan.zoneHigh, stop: plan.stop, tp: plan.tp,
    // Only this says that the price is where the plan enters. A status alone never does.
    inZone: status === "READY" && live.price !== null && live.price >= plan.zoneLow && live.price <= plan.zoneHigh,
    rr: short(o.rr), netRr: short(o.netRr), costShare: short(o.costShare), at: plan.confirmedMs, expiresAt: plan.entryExpiresMs, enteredAt: state?.filledMs ?? null,
    htf: o.htf, parts: o.parts.map((p) => ({ ...p, value: short(p.value) })), supports: o.supports, against: o.against, missing: o.missing,
    outcome: (state?.status ?? "WAITING_FOR_ENTRY") as EntryStatus, tpHit: state?.tpHit ?? 0, r: state?.r ?? null,
    openR: status === "TRIGGERED" && live.price !== null && risk > 0 ? (sign * (live.price - (state?.fill as number))) / risk : null,
  };
}
export type OpportunityView = ReturnType<typeof view>;

function tally(rows: OpportunityView[]) {
  return (["A", "B", "C"] as const).map((grade) => {
    const mine = rows.filter((r) => r.grade === grade && r.status !== "WATCHING");
    const done = mine.flatMap((r) => (r.r === null ? [] : [r.r]));
    return { grade, found: mine.length, closed: done.length, up: done.filter((r) => r > 0).length, averageR: done.length ? done.reduce((a, r) => a + r, 0) / done.length : null };
  });
}

async function read() {
  const b = g.__opportunities;
  const { opportunities } = await getSettings();
  const now = Date.now();
  const all = (b?.list ?? []).flatMap((o) => {
    const p = livePriceOn(o.symbol, o.exchange);
    const open = o.tf === "15m" ? formingCandle(o.exchange, o.symbol, now)?.candle : null;
    const row = view(o, b!.costPct, now, { price: p && now - p.updatedAt <= MAX_PRICE_AGE_MS ? p.price : null, open });
    // One that was only forming leaves no trace once its candle has closed.
    return !o.state && row.status === "EXPIRED" ? [] : [row];
  });
  all.sort(byQuality);
  const ended = (r: OpportunityView) => STAGE[r.status] === 2;
  return {
    enabled: opportunities.enabled, at: now, hours: OPPORTUNITY_HOURS, ready: Boolean(b), readAt: b?.at ?? null, pairs: b?.pairs ?? 0, onHold: b?.onHold ?? 0, unread: b?.unread ?? 0,
    rows: [...all.filter((r) => !ended(r)), ...all.filter(ended).sort((x, y) => y.at - x.at).slice(0, ENDED_SHOWN)],
    ended: all.filter(ended).length,
    tally: tally(all.filter((r) => r.at >= now - WINDOW_MS)),
  };
}
export type Opportunities = Awaited<ReturnType<typeof read>>;
export const opportunitiesNow = (): Promise<Opportunities> => sharedAnswer("opportunities", read);
