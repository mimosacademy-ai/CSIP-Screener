/**
 * The second paper account: one simulated trade for every signal the system gave, graded or published, with no limit on
 * how many are open. It is worked out from the record of the signals each time it is asked for, so it covers every new
 * signal by itself, writes nothing, and never touches the first paper account (paper.ts) or its history.
 */
import { inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";
import { sharedAnswer } from "@/lib/answers";
import { SIGNAL_TIMEFRAMES } from "@/lib/config";
import { getSettings } from "@/lib/settings";
import { livePriceOn } from "@/lib/stream/priceHub";
import { allSignals, type ResultFilter, STRICT } from "./signalResults";
import { blendedR, positionSize, roundTripCostPct, stepTrade, stopNow, type TradePlan, type TradeState } from "./trade";
import { planOf, stateOf } from "./validity";

export const START_EQUITY = 10_000;
/** Lost when a signal is stopped out, costs included: 0.1% of the start. Always the same amount, so that no signal weighs more than another. */
export const RISK_USD = 10;
const LISTED = 40;
const MAX_PRICE_AGE_MS = 60_000;
/** An open trade whose candles were not read for this long may have hit its stop unseen, so it is given no value. */
const behindMs = (tf: string) => (tf === "4h" ? 13 : 6) * 3_600_000;
/** Up to this long the running total has a point for every hour, beyond it one for every day. */
const HOURLY_DAYS = 14;

type Sums = { trades: number; wins: number; net: number; up: number; down: number; costs: number };
const statsFrom = ({ trades, wins, net, up, down, costs }: Sums) => ({ trades, wins, net, costs, winRate: trades ? wins / trades : null, profitFactor: down > 0 ? up / down : null });

/** What an open trade is worth at a price, with the part already sold at TP1 and the costs of leaving. A price past the stop has closed it. */
export function openMoney(plan: TradePlan, state: TradeState, costPct: number, price: number, now: number): number | null {
  const size = positionSize(START_EQUITY, (100 * RISK_USD) / START_EQUITY, plan.entry, plan.stop, costPct);
  if (!size || state.fill === null) return null;
  const st = stepTrade(plan, state, { openMs: now, closeMs: now, open: price, high: price, low: price, close: price }, costPct);
  const r = st.r ?? blendedR(plan, state.fill, st.tpHit, price, costPct);
  return r * Math.abs(state.fill - plan.stop) * size.quantity;
}

type Mark = { id: string; symbol: string; exchange: string; tf: string; direction: string; grade: string; openedAt: number; fill: number; stop: number; tpHit: number; behind: boolean; price: number | null; net: number | null };

async function read({ tf, days }: ResultFilter) {
  const now = Date.now();
  const settings = await getSettings();
  const fallbackCost = roundTripCostPct(settings);
  // The same size as positionSize() gives; `net` is the result in R turned into money.
  const trades = sql`${allSignals(now)}, t as (
    select *, fill * qty as notional, r * abs(fill - stop) * qty as net, fill * qty * cost / 100 as costs from (
      select id, symbol, exchange, tf, direction, grade, late, status, stop, r, ended_at, filled_at, entry as fill, c.cost,
        ${RISK_USD}::float8 / nullif(abs(planned - stop) + planned * c.cost / 100, 0) as qty
      from every, lateral (select coalesce(every.cost, ${fallbackCost}::float8) as cost) c
      where filled_at is not null and not lost and at >= ${new Date(days ? now - days * 86_400_000 : 0).toISOString()}::timestamptz ${tf ? sql`and tf = ${tf}` : sql``}
    ) x
  ), done as (select * from t where r is not null and ended_at is not null)`;
  const ask = async <T>(q: ReturnType<typeof sql>) => (await db.execute(sql`${trades} ${q}`)).rows as T[];
  const [sums, [path], [peak], [first], closed, open] = await Promise.all([
    ask<Sums & { tf: string | null; direction: string | null; late: boolean | null }>(sql`select tf, direction, late, count(*)::int as trades, (count(*) filter (where net > 0))::int as wins, coalesce(sum(net), 0)::float8 as net,
      coalesce(sum(net) filter (where net > 0), 0)::float8 as up, coalesce(-sum(net) filter (where net <= 0), 0)::float8 as down, coalesce(sum(costs), 0)::float8 as costs
      from done group by grouping sets ((), (tf), (direction), (late))`),
    ask<{ fall: number | null; brokeAt: number | null }>(sql`, steps as (select ended_at, sum(sum(net)) over (order by ended_at) as total from done group by ended_at),
      peaks as (select *, greatest(0, max(total) over (order by ended_at)) as top from steps)
      select max(top - total)::float8 as fall, (extract(epoch from min(ended_at) filter (where total <= ${-START_EQUITY}::float8)) * 1000)::float8 as "brokeAt" from peaks`),
    // Everything that was open at one moment, whatever the pair or side.
    ask<{ open: number | null; notional: number | null }>(sql`, moves as (select at, sum(d) as d, sum(v) as v from (
        select filled_at as at, 1 as d, notional as v from t union all select ended_at, -1, -notional from done) m group by at)
      select max(o)::int as open, max(v)::float8 as notional from (select sum(d) over (order by at) as o, sum(v) over (order by at) as v from moves) x`),
    ask<{ at: number | null }>(sql`select (extract(epoch from min(filled_at)) * 1000)::float8 as at from t`),
    ask<{ id: string; symbol: string; exchange: string; tf: string; direction: string; grade: string; status: string; fill: number; openedAt: number; closedAt: number; net: number; r: number }>(
      sql`select id, symbol, exchange, tf, direction, grade, status, fill, (extract(epoch from filled_at) * 1000)::float8 as "openedAt", (extract(epoch from ended_at) * 1000)::float8 as "closedAt", net, r from done order by ended_at desc, id limit ${LISTED}`),
    ask<{ id: string; symbol: string; exchange: string; tf: string; direction: string; grade: string; cost: number; readTo: number | null; plan: TradePlan | null; state: TradeState | null }>(
      sql`select t.id, t.symbol, t.exchange, t.tf, t.direction, t.grade, t.cost, l.read_to::float8 as "readTo", l.plan, l.state from t left join signal_ledger l on l.id = t.id where t.ended_at is null and t.r is null`),
  ]);
  const unit = sql.raw(first?.at && now - first.at > HOURLY_DAYS * 86_400_000 ? "'day'" : "'hour'");
  const curve = await ask<{ at: number; net: number; n: number }>(sql`select (extract(epoch from date_trunc(${unit}, ended_at at time zone 'UTC') at time zone 'UTC') * 1000)::float8 as at, sum(net)::float8 as net, count(*)::int as n from done group by 1 order by 1`);

  // Published signals keep their levels in their own table.
  const ids = open.filter((o) => o.grade === STRICT).map((o) => o.id);
  const published = new Map((ids.length ? await db.select().from(signals).where(inArray(signals.signalId, ids)) : []).map((x) => [x.signalId, x]));
  const marks = open.flatMap((o): Mark[] => {
    const own = published.get(o.id);
    const plan = own ? planOf(own, settings) : o.plan, state = own ? stateOf(own) : o.state;
    if (!plan || !state || state.fill === null) return [];
    // Only a price of the exchange the signal came from.
    const live = livePriceOn(o.symbol, o.exchange);
    const behind = !own && o.readTo !== null && now - o.readTo > behindMs(o.tf);
    const price = !behind && live && live.provider === o.exchange && now - live.updatedAt <= MAX_PRICE_AGE_MS ? live.price : null;
    return [{
      id: o.id, symbol: o.symbol, exchange: o.exchange, tf: o.tf, direction: o.direction, grade: o.grade, openedAt: state.filledMs as number, fill: state.fill, stop: stopNow(plan, state), tpHit: state.tpHit, behind,
      price, net: price === null ? null : openMoney(plan, state, o.cost, price, now),
    }];
  }).sort((a, b) => b.openedAt - a.openedAt);
  const priced = marks.filter((m) => m.net !== null);

  const total = sums.find((x) => x.tf === null && x.direction === null && x.late === null);
  const none: Sums = { trades: 0, wins: 0, net: 0, up: 0, down: 0, costs: 0 };
  const part = (key: string, x: Sums | undefined) => ({ key, ...statsFrom(x ?? none) });
  const settled = statsFrom(total ?? none);
  const openNet = priced.reduce((a, m) => a + (m.net as number), 0);
  return {
    filter: { tf, days }, at: now, startEquity: START_EQUITY, riskUsd: RISK_USD, firstAt: first?.at ?? null,
    /** Trades that have ended, after costs. */
    settled, balance: START_EQUITY + settled.net, deepestFall: path?.fall ?? 0, brokeAt: path?.brokeAt ?? null,
    /** Trades that run now, at the live price. Those without a fresh price, or whose candles are behind, are counted but have no value. */
    open: { count: marks.length, priced: priced.length, net: openNet, behind: marks.filter((m) => m.behind).length }, equity: START_EQUITY + settled.net + openNet,
    peakOpen: peak?.open ?? 0, peakNotional: peak?.notional ?? 0, peakLeverage: (peak?.notional ?? 0) / START_EQUITY,
    parts: {
      tf: SIGNAL_TIMEFRAMES.flatMap((k) => sums.filter((x) => x.tf === k).map((x) => part(k, x))),
      direction: ["LONG", "SHORT"].flatMap((k) => sums.filter((x) => x.direction === k).map((x) => part(k, x))),
      /** A late one was written down more than a candle after it formed, so nobody could have taken it at its time. */
      recorded: [false, true].flatMap((k) => sums.filter((x) => x.late === k).map((x) => part(k ? "LATE" : "ON_TIME", x))),
    },
    curve, openTrades: marks.slice(0, LISTED), closedTrades: closed,
  };
}
export type AllSignalsAccount = Awaited<ReturnType<typeof read>>;
export const allSignalsAccount = (f: ResultFilter): Promise<AllSignalsAccount> => sharedAnswer(`all-signals:${f.tf}:${f.days}`, () => read(f));
