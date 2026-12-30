/**
 * The live side of opportunity.ts: what was found on the pairs of the last scan on M15, H1 and H4, and where each one stands now.
 *
 * It is found again from closed candles after every candle, so nothing is lost while a free server sleeps. All three
 * timeframes are in one list and are ranked by the same measure. Kept in memory: never judged by the agent panel,
 * published, traded on paper or sent.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { sharedAnswer } from "@/lib/answers";
import { type AppSettings, type EntryStatus, OPEN_SIGNAL_STATUSES, TF_MS, type Timeframe } from "@/lib/config";
import type { CandleLike } from "@/lib/indicators/core";
import { candleStreamStats, formingCandle } from "@/lib/stream/candleStream";
import { livePriceOn, priceHubStats } from "@/lib/stream/priceHub";
import { heldQuarters } from "./candles";
import type { StrategySeries } from "./confluence";
import { barOf, findOpportunities, type Opportunity, sideOf } from "./opportunity";
import { contextOf, type Found } from "./ledger";
import { pastBook, pastOf } from "@/lib/lab/past";
import type { MarketRegime } from "@/lib/intel/regime";
import { byRank, leaning, neighboursOf, type OpportunityStatus, rankScore, STAGE } from "./ranking";
import { type PriceBar, stepTrade, type TradeState } from "./trade";

/** How far back ended ones are shown: about as many candles of each timeframe as one can look over. */
export const WINDOW_HOURS: Partial<Record<Timeframe, number>> = { "15m": 24, "1h": 48, "4h": 120 };
const windowMs = (tf: Timeframe) => (WINDOW_HOURS[tf] ?? 24) * 3_600_000;
/** A price older than this says nothing about an entry. */
const MAX_PRICE_AGE_MS = 60_000;
/** Ended ones of each timeframe sent to a page; they are all counted. */
const ENDED_SHOWN = 20;

export type { OpportunityStatus };

/** CLOSED is an entry that has ended, so that a stop loss is never shown as merely expired. */
export function statusOf(state: TradeState | null, expiresMs: number, now: number): OpportunityStatus {
  if (!state) return now < expiresMs ? "WATCHING" : "EXPIRED";
  if (state.phase === "OPEN") return "TRIGGERED";
  if (state.phase === "PENDING") return now < expiresMs ? "READY" : "EXPIRED";
  if (state.fill !== null) return "CLOSED";
  return state.status === "INVALIDATED" ? "INVALIDATED" : "EXPIRED";
}

type Row = { symbol: string; exchange: string };
/** `state` is null for one that is only forming. `readTo` is the end of the last candle it was read with. */
export type KeptOpportunity = Opportunity & Row & { regime: MarketRegime; id: string; tf: Timeframe; state: TradeState | null; readTo: number };

/** `found` is everything the chart gave, with the ones too old to show, so that the ledger can finish them. */
export type ChartRead = { shown: KeptOpportunity[]; found: Found[] };

/** Reads one chart. Callers pass complete, current candles of one exchange only. */
export function readChart(row: Row, tf: Timeframe, candles: CandleLike[], htf: Partial<Record<Timeframe, CandleLike[]>>, settings: AppSettings, now: number, series?: StrategySeries, configId: string | null = null): ChartRead {
  const from = now - windowMs(tf);
  // From one window earlier, so that one still running from before it holds back the same ones it did then.
  const run = findOpportunities({ tf, candles, htf, settings, fromMs: from - windowMs(tf), series });
  const readTo = (candles.at(-1)?.closeTimeMs ?? now) + 1;
  const id = (o: Opportunity, kind: string) => `${row.exchange}-${row.symbol}-${tf}-${o.direction}-${kind}-${o.plan.confirmedMs}`;
  const keep = (o: Opportunity & { regime: MarketRegime }, state: TradeState | null, kind: string): KeptOpportunity => ({ ...o, symbol: row.symbol, exchange: row.exchange, tf, state, readTo, id: id(o, kind) });
  const shown = [
    ...run.list.filter((o) => o.plan.confirmedMs >= from || o.state.phase === "OPEN").map((o) => keep(o, o.state, "OPP")),
    // What is forming is judged again on the next closed candle.
    ...run.watching.map((o) => keep({ ...o, plan: { ...o.plan, entryExpiresMs: o.plan.confirmedMs + TF_MS[tf] } }, null, "WATCH")),
  ];
  return { shown, found: run.list.map((o) => ({ symbol: row.symbol, exchange: row.exchange, tf, direction: o.direction, grade: o.grade, score: o.score, strategy: o.strategies[0], plan: o.plan, state: o.state, readTo, regime: o.regime, configId, context: contextOf(o), inWindow: o.plan.confirmedMs >= from })) };
}
export const readOpportunities = (...a: Parameters<typeof readChart>): KeptOpportunity[] => readChart(...a).shown;

type Batch = { at: number; pairs: number; onHold: number; unread: number; costPct: number; frames: Timeframe[]; list: KeptOpportunity[] };
const g = globalThis as typeof globalThis & { __opportunities?: Batch };
export const keepOpportunities = (b: Batch) => {
  g.__opportunities = b;
};

/**
 * What the price did since the last closed candle of a chart: the quarters that have closed, then the one still open.
 * An H4 stop that trades ten minutes after the candle opens is seen then, not four hours later.
 */
export function barsSince(o: Row & { readTo: number }, now: number): PriceBar[] {
  const open = formingCandle(o.exchange, o.symbol, now)?.candle;
  const bars = heldQuarters(o.exchange, o.symbol, o.readTo, now).map(barOf);
  if (open && open.openTimeMs >= o.readTo && !bars.some((b) => b.openMs === open.openTimeMs)) bars.push({ ...barOf(open), closeMs: now });
  return bars;
}

/** Three places are enough for a page, and a long list stays small. */
const short = (v: number) => Math.round(v * 1000) / 1000;

/** One opportunity as the page gets it, moved on with the candles since its last closed one and the live price. */
export function view(o: KeptOpportunity, costPct: number, now: number, live: { price: number | null; bars?: PriceBar[] }) {
  const { plan } = o;
  let state = o.state;
  if (state) {
    const { price } = live;
    const bars = live.bars?.length ? live.bars : price === null ? [] : [{ openMs: now, closeMs: now, open: price, high: price, low: price, close: price }];
    for (const b of bars) if (b.openMs >= plan.confirmedMs) state = stepTrade(plan, state, b, costPct);
  }
  const status = statusOf(state, plan.entryExpiresMs, now);
  const sign = plan.direction === "LONG" ? 1 : -1;
  const risk = state?.fill != null ? Math.abs(state.fill - plan.stop) : 0;
  // How much of the time to enter is gone. Only one that waits for its entry can grow old.
  const used = status === "READY" ? Math.min(1, Math.max(0, (now - plan.confirmedMs) / (plan.entryExpiresMs - plan.confirmedMs))) : 0;
  return {
    id: o.id, symbol: o.symbol, exchange: o.exchange, tf: o.tf, direction: o.direction, grade: o.grade, score: o.score, raw: o.raw, strategies: o.strategies, kind: o.kind, status,
    price: live.price, trigger: o.trigger, zoneLow: plan.zoneLow, zoneHigh: plan.zoneHigh, stop: plan.stop, tp: plan.tp,
    // Only this says that the price is where the plan enters. A status alone never does.
    inZone: status === "READY" && live.price !== null && live.price >= plan.zoneLow && live.price <= plan.zoneHigh,
    rr: short(o.rr), netRr: short(o.netRr), costShare: short(o.costShare), stopAtr: short(o.stopAtr), atrPct: short(o.atrPct), at: plan.confirmedMs, expiresAt: plan.entryExpiresMs, enteredAt: state?.filledMs ?? null,
    used: short(used), regime: o.regime, side: sideOf(o.regime, o.direction),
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

/** Pairs, timeframes and sides with a signal of the strict strategy open right now. */
async function confirmedNow(): Promise<Set<string>> {
  const open = await db.select({ exchange: signals.exchange, symbol: signals.symbol, tf: signals.entryTf, direction: signals.direction }).from(signals).where(inArray(signals.status, OPEN_SIGNAL_STATUSES));
  return new Set(open.map((s) => `${s.exchange}:${s.symbol}:${s.tf}:${s.direction}`));
}

async function read() {
  const b = g.__opportunities;
  const { opportunities } = await getSettings();
  const now = Date.now();
  const confirmed = b?.list.length ? await confirmedNow().catch(() => new Set<string>()) : new Set<string>();
  const bars = new Map<string, PriceBar[]>();
  const all = (b?.list ?? []).flatMap((o) => {
    const p = livePriceOn(o.symbol, o.exchange);
    const key = `${o.exchange}:${o.symbol}:${o.readTo}`;
    // An ended one does not move any more, and three timeframes of a pair often share the same candles.
    if (o.state && o.state.phase !== "CLOSED" && !bars.has(key)) bars.set(key, barsSince(o, now));
    const row = view(o, b!.costPct, now, { price: p && now - p.updatedAt <= MAX_PRICE_AGE_MS ? p.price : null, bars: bars.get(key) });
    // One that was only forming leaves no trace once its candle has closed.
    return !o.state && row.status === "EXPIRED" ? [] : [row];
  });
  // Without the research the ranking works as before.
  const book = await import("@/lib/lab/sync").then((m) => m.labState()).then(pastBook).catch(() => ({}));
  const near = neighboursOf(all);
  const ended = (r: OpportunityView) => STAGE[r.status] === 2;
  const ranked = all.map((r) => {
    const others = near(r);
    const lean = leaning(r, others);
    const past = pastOf(book, r.tf, { strategy: r.strategies[0], regime: r.regime, side: r.side });
    return { ...r, near: others, lean, past, rankScore: rankScore({ ...r, lean, past }) };
  });
  const active = ranked.filter((r) => !ended(r)).sort(byRank);
  const past = ranked.filter(ended).sort((x, y) => y.at - x.at);
  const frames = b?.frames ?? [];
  const shown = [...active, ...frames.flatMap((tf) => past.filter((r) => r.tf === tf).slice(0, ENDED_SHOWN)).sort((x, y) => y.at - x.at)];
  return {
    enabled: opportunities.enabled, at: now, ready: Boolean(b), readAt: b?.at ?? null, pairs: b?.pairs ?? 0, onHold: b?.onHold ?? 0, unread: b?.unread ?? 0,
    /** The last time the exchange sent anything at all. */
    marketAt: Math.max(priceHubStats().lastMessageAt ?? 0, candleStreamStats(now).lastMessageAt ?? 0) || null,
    grades: opportunities.grades, frames,
    rows: shown.map((r, i) => ({ ...r, rank: i < active.length ? i + 1 : null, confirmed: confirmed.has(`${r.exchange}:${r.symbol}:${r.tf}:${r.direction}`) })),
    ended: past.length,
    tally: frames.map((tf) => ({ tf, hours: WINDOW_HOURS[tf] ?? 24, grades: tally(all.filter((r) => r.tf === tf && r.at >= now - windowMs(tf))) })),
  };
}
export type Opportunities = Awaited<ReturnType<typeof read>>;
export const opportunitiesNow = (): Promise<Opportunities> => sharedAnswer("opportunities", read);
