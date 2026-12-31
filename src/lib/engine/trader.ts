/**
 * The simulated account of Trader Faez: a few of the graded signals, taken when they are seen, under fixed limits
 * (traderRules.ts, settings.trader). No order is sent anywhere, and no exchange key is read or needed.
 *
 * Each signal is decided once, right after the scan that found it, with what was known then. How a trade goes on is read
 * from signal_ledger, which follows every signal with the candles of its own exchange. This writes to trader_trades only:
 * the first paper account, the one of all signals and the signals themselves are never changed.
 */
import { and, desc, eq, gte, inArray, ne, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { signalLedger, traderTrades } from "@/db/schema";
import { forgetAnswers, sharedAnswer } from "@/lib/answers";
import type { Timeframe } from "@/lib/config";
import { log } from "@/lib/health";
import { getSettings } from "@/lib/settings";
import { livePriceOn } from "@/lib/stream/priceHub";
import { deepestFall } from "./signalResults";
import { blendedR, positionSize, stepTrade, stopNow, type TradePlan, type TradeState } from "./trade";
import { choose, dayLimitHit, REASONS, type Reason, standing, targetCosts, type TraderRules, utcDay } from "./traderRules";

/** Signals written in this time before a decision are looked at. Older ones were there before the account, or missed a restart. */
const LOOK_BACK_MS = 30 * 60_000;
const MAX_PRICE_AGE_MS = 60_000;
/** After the longest time a signal can last and this much more, its candles will not be read any more. */
const LOST_MS = 2 * 86_400_000;
const LISTED = 40;
const RUNNING = ["WAITING", "OPEN"];
const LOCK = sql`select pg_advisory_xact_lock(724003)`;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Trade = typeof traderTrades.$inferSelect;
type Signal = typeof signalLedger.$inferSelect;

/** Result of a trade at an exit price. Its own entry counts, which can be worse than the one the signal is followed with. */
export function moneyAt(t: Pick<Trade, "marketFill" | "quantity">, plan: TradePlan, st: TradeState, exit: number, costPct: number) {
  const fill = t.marketFill ?? (st.fill as number), quantity = t.quantity as number;
  const r = blendedR(plan, fill, st.tpHit, exit, costPct);
  return { fill, r, net: r * Math.abs(fill - plan.stop) * quantity, costs: (fill * quantity * costPct) / 100 };
}

/** Moves the running trades to where their signals stand. An ended trade is never read again. */
async function settle(tx: Tx, now: number) {
  const rows = await tx.select({ t: traderTrades, s: signalLedger }).from(traderTrades).leftJoin(signalLedger, eq(signalLedger.id, traderTrades.id)).where(inArray(traderTrades.status, RUNNING));
  for (const { t, s } of rows) {
    const change = outcomeOf(t, s, now);
    if (change) await tx.update(traderTrades).set(change).where(eq(traderTrades.id, t.id));
  }
}
function outcomeOf(t: Trade, s: Signal | null, now: number): Partial<Trade> | null {
  if (!s) return { status: "UNKNOWN", closedAt: new Date(now) };
  const plan = s.plan as TradePlan, st = s.state as TradeState;
  if (st.phase !== "CLOSED") {
    if (plan.entryExpiresMs + plan.maxHoldMs + LOST_MS < now) return { status: "UNKNOWN", closedAt: new Date(now) };
    return st.fill !== null && t.status === "WAITING" ? { status: "OPEN", fill: st.fill, openedAt: new Date(st.filledMs as number) } : null;
  }
  const closedAt = new Date(st.closedMs as number);
  if (st.fill === null || st.exit === null) return { status: "NOT_FILLED", outcome: st.status, fill: null, openedAt: null, closedAt };
  const { fill, r, net, costs } = moneyAt(t, plan, st, st.exit, s.costPct);
  return { status: "CLOSED", outcome: st.status, fill, r, net, costs, openedAt: t.marketFill === null ? new Date(st.filledMs as number) : t.openedAt, closedAt };
}

/** The balance after ended trades, now and when the UTC day began. */
async function balances(tx: Tx | typeof db, start: number, now: number) {
  const [x] = await tx.select({
    net: sql<number>`coalesce(sum(${traderTrades.net}), 0)::float8`,
    today: sql<number>`coalesce(sum(${traderTrades.net}) filter (where ${traderTrades.closedAt} >= ${new Date(utcDay(now)).toISOString()}::timestamptz), 0)::float8`,
  }).from(traderTrades).where(eq(traderTrades.status, "CLOSED"));
  return { equity: start + x.net, dayStart: start + x.net - x.today, dayNet: x.today };
}

/** Decides on the signals the last scan wrote down. A fault is logged and costs the scan nothing. */
export async function takeSignals(now = Date.now()): Promise<void> {
  try {
    const rules = (await getSettings()).trader;
    await db.transaction(async (tx) => {
      // During a deploy two copies of the app are open, and both may have found the same signals.
      await tx.execute(LOCK);
      await settle(tx, now);
      if (!rules.enabled) return;
      const fresh = await tx.select().from(signalLedger).where(and(
        gte(signalLedger.recordedAt, new Date(now - LOOK_BACK_MS)),
        notExists(tx.select({ id: traderTrades.id }).from(traderTrades).where(eq(traderTrades.id, signalLedger.id))),
      ));
      if (!fresh.length) return;
      const { equity, dayStart, dayNet } = await balances(tx, rules.startEquity, now);
      const running = await tx.select({ symbol: traderTrades.symbol }).from(traderTrades).where(inArray(traderTrades.status, RUNNING));
      const offers = fresh.map((s) => {
        const plan = s.plan as TradePlan, st = s.state as TradeState;
        const live = livePriceOn(s.symbol, s.exchange);
        const at = standing(plan, live && live.provider === s.exchange && now - live.updatedAt <= MAX_PRICE_AGE_MS ? live.price : null);
        // One that has already entered, or ended, in its candles was found too late to be taken at its price.
        return { s, plan, at: at.at, offer: { id: s.id, symbol: s.symbol, tf: s.tf, score: s.score, delayMs: st.phase === "PENDING" ? now - plan.confirmedMs : Infinity, targetCosts: targetCosts(plan.entry, plan.tp[0], s.costPct), price: at.price } };
      });
      const chosen = choose(offers.map((o) => o.offer), { pairs: running.map((r) => r.symbol), dayStart, dayNet }, rules);
      const rows = offers.map(({ s, plan, at }): typeof traderTrades.$inferInsert => {
        const row = { id: s.id, exchange: s.exchange, symbol: s.symbol, tf: s.tf, direction: s.direction, grade: s.grade, score: s.score, strategy: s.strategy, confirmedAt: s.confirmedAt, decidedAt: new Date(now) };
        const reason = chosen.get(s.id) ?? null;
        // Sized for the worst entry the zone allows, so that no entry risks more than planned.
        const size = reason ? null : positionSize(equity, rules.riskPct, plan.direction === "LONG" ? plan.zoneHigh : plan.zoneLow, plan.stop, s.costPct);
        if (!size) return { ...row, status: "SKIPPED", reason: reason ?? "DAY_LIMIT" };
        return { ...row, status: at === null ? "WAITING" : "OPEN", rules, equityBefore: equity, riskUsd: size.lossAtStop, quantity: size.quantity, marketFill: at, fill: at, openedAt: at === null ? null : new Date(now) };
      });
      for (let i = 0; i < rows.length; i += 200) await tx.insert(traderTrades).values(rows.slice(i, i + 200)).onConflictDoNothing();
    });
    forgetAnswers();
  } catch (err) {
    log("warn", "trader", { error: (err as Error).message });
  }
}

type Group = { key: string; trades: number; wins: number; net: number };
const stats = (l: Trade[]) => {
  const net = l.map((t) => t.net as number), up = net.filter((n) => n > 0).reduce((a, n) => a + n, 0), down = -net.filter((n) => n <= 0).reduce((a, n) => a + n, 0);
  const wins = net.filter((n) => n > 0).length;
  return { trades: l.length, wins, net: up - down, costs: l.reduce((a, t) => a + (t.costs ?? 0), 0), winRate: l.length ? wins / l.length : null, profitFactor: down > 0 ? up / down : null, averageR: l.length ? l.reduce((a, t) => a + (t.r as number), 0) / l.length : null };
};

async function read() {
  const now = Date.now();
  const rules = (await getSettings()).trader;
  const [rows, skips, [first], left] = await Promise.all([
    db.select({ t: traderTrades, s: signalLedger }).from(traderTrades).leftJoin(signalLedger, eq(signalLedger.id, traderTrades.id)).where(ne(traderTrades.status, "SKIPPED")).orderBy(desc(traderTrades.decidedAt), traderTrades.id),
    db.select({ reason: traderTrades.reason, n: sql<number>`count(*)::int` }).from(traderTrades).where(eq(traderTrades.status, "SKIPPED")).groupBy(traderTrades.reason),
    db.select({ at: sql<number | null>`(extract(epoch from min(${traderTrades.decidedAt})) * 1000)::float8` }).from(traderTrades),
    db.select({ id: traderTrades.id, symbol: traderTrades.symbol, tf: traderTrades.tf, direction: traderTrades.direction, grade: traderTrades.grade, score: traderTrades.score, reason: traderTrades.reason, at: sql<number>`(extract(epoch from ${traderTrades.decidedAt}) * 1000)::float8` }).from(traderTrades).where(eq(traderTrades.status, "SKIPPED")).orderBy(desc(traderTrades.decidedAt), desc(traderTrades.score), traderTrades.id).limit(LISTED),
  ]);
  // Between two scans the record of the signals may be ahead of the account, so its state is applied here too.
  const trades = rows.map(({ t, s }) => ({ t: RUNNING.includes(t.status) ? { ...t, ...outcomeOf(t, s, now) } : t, s }));
  const closed = trades.map((x) => x.t).filter((t) => t.status === "CLOSED").sort((a, b) => +(a.closedAt as Date) - +(b.closedAt as Date));
  const settled = stats(closed);
  const today = closed.filter((t) => +(t.closedAt as Date) >= utcDay(now)).reduce((a, t) => a + (t.net as number), 0);
  const equity = rules.startEquity + settled.net;
  const running = trades.filter((x) => RUNNING.includes(x.t.status)).map(({ t, s }) => {
    const plan = s?.plan as TradePlan, st = s?.state as TradeState;
    const live = livePriceOn(t.symbol, t.exchange);
    const price = live && live.provider === t.exchange && now - live.updatedAt <= MAX_PRICE_AGE_MS ? live.price : null;
    const inside = st.fill === null && t.marketFill !== null ? { ...st, phase: "OPEN" as const, status: "ACTIVE" as const, fill: t.marketFill, filledMs: +(t.openedAt as Date) } : st;
    let net: number | null = null;
    if (price !== null && inside.fill !== null) {
      // A price past the stop has closed it, even before its candle has.
      const next = stepTrade(plan, inside, { openMs: now, closeMs: now, open: price, high: price, low: price, close: price }, s?.costPct as number);
      net = moneyAt(t, plan, next, next.exit ?? price, s?.costPct as number).net;
    }
    return { id: t.id, symbol: t.symbol, exchange: t.exchange, tf: t.tf as Timeframe, direction: t.direction, grade: t.grade, score: t.score, waiting: t.status === "WAITING", at: +(t.openedAt ?? t.decidedAt), entry: t.fill ?? plan.entry, stop: stopNow(plan, inside), tp1: plan.tp[0], tpHit: inside.tpHit, riskUsd: t.riskUsd as number, notional: (t.fill ?? plan.entry) * (t.quantity as number), price, net };
  });
  const open = running.filter((x) => !x.waiting), priced = open.filter((x) => x.net !== null);
  const groups = (key: "tf" | "direction", names: string[]): Group[] => names.flatMap((k) => { const l = closed.filter((t) => t[key] === k); return l.length ? [{ key: k, ...stats(l) }] : []; });
  const openNet = priced.reduce((a, x) => a + (x.net as number), 0);
  const day = { dayStart: equity - today, dayNet: today };
  return {
    at: now, rules, firstAt: first?.at ?? null, startEquity: rules.startEquity, settled, balance: equity, deepestFall: deepestFall(closed.map((t) => t.net as number)),
    open: { count: open.length, waiting: running.length - open.length, priced: priced.length, net: openNet, notional: open.reduce((a, x) => a + x.notional, 0) }, equity: equity + openNet,
    today: { net: today, limit: (day.dayStart * rules.dailyLossPct) / 100, stopped: dayLimitHit(day, rules), resumesAt: utcDay(now) + 86_400_000 },
    decided: { taken: rows.length, notFilled: trades.filter((x) => x.t.status === "NOT_FILLED").length, unknown: trades.filter((x) => x.t.status === "UNKNOWN").length, skipped: skips.reduce((a, x) => a + x.n, 0), reasons: REASONS.flatMap((k) => skips.filter((x) => x.reason === k).map((x) => ({ key: k as Reason, n: x.n }))) },
    parts: { tf: groups("tf", ["15m", "1h", "4h"]), direction: groups("direction", ["LONG", "SHORT"]) },
    curve: closed.map((t) => ({ at: +(t.closedAt as Date), net: t.net as number })),
    running, left,
    closedTrades: closed.slice(-LISTED).reverse().map((t) => ({ id: t.id, symbol: t.symbol, tf: t.tf, direction: t.direction, grade: t.grade, fill: t.fill as number, status: t.outcome as string, closedAt: +(t.closedAt as Date), net: t.net as number, r: t.r as number })),
  };
}
export type TraderAccount = Awaited<ReturnType<typeof read>>;
export type { TraderRules };
export const traderAccount = (): Promise<TraderAccount> => sharedAnswer("trader", read);
