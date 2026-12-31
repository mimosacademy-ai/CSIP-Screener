/**
 * Every setup of the last 24 hours, found again from closed candles after the server woke up.
 *
 * A scan judges only the newest closed candle, so whatever formed while a free server slept was lost. Here
 * the same rules (replay.ts) read the candles of that time once more, and each setup is followed to where it
 * stands now. No rule is looser. It is a look back for the page: kept in memory, never judged by the agent
 * panel (the order book of that moment is gone), never published, never traded and never sent.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { signals } from "@/db/schema";
import { sharedAnswer } from "@/lib/answers";
import { type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import { log } from "@/lib/health";
import type { CandleLike } from "@/lib/indicators/core";
import { livePriceOn } from "@/lib/stream/priceHub";
import { getCandles, latestClosedOpenTime } from "./candles";
import { buildSeries, ENTRY_FRAME, HTF_CONTEXT, type StrategySeries } from "./confluence";
import { barsSince, keepOpportunities, type ChartRead, readChart } from "./opportunityFeed";
import { type Found, recordFound } from "./ledger";
import { takeSignals } from "./trader";
import { presetForTimeframe } from "./presets";
import { replay, type ReplaySetup } from "./replay";
import { roundTripCostPct, stepTrade, type TradeState } from "./trade";

export const RECENT_HOURS = 24;
const WINDOW_MS = RECENT_HOURS * 3_600_000;

/** The id a setup has as a signal: one for each SMC signal of a pair, timeframe, side and preset. */
export const setupId = (row: { exchange: string; symbol: string }, tf: Timeframe, direction: Direction, anchorMs: number | null) => `${row.exchange}-${row.symbol}-${tf}-${direction}-${presetForTimeframe(tf).id}-${anchorMs}`;

/** Setups confirmed in the last 24 hours before `now`, by the same rules as a live scan. */
export function recentSetups(input: { symbol: string; tf: Timeframe; candles: CandleLike[]; htf: Partial<Record<Timeframe, CandleLike[]>>; settings: AppSettings; now: number; series?: StrategySeries }): ReplaySetup[] {
  const from = input.now - WINDOW_MS;
  // Read from a day earlier, so that a trade or a used SMC signal from before the window blocks the same ones it blocked then.
  return replay({ ...input, fromMs: from - WINDOW_MS, noChance: true }).setups.filter((s) => s.plan.confirmedMs >= from);
}

/** Where a setup stands for someone who looks at it now. */
export type Standing = "IN_ZONE" | "AWAY" | "NO_PRICE" | "RUNNING" | "ENDED";
export function standingOf(s: Pick<ReplaySetup, "plan"> & { state: TradeState }, price: number | null, now: number): Standing {
  if (s.state.phase === "CLOSED" || (s.state.phase === "PENDING" && now >= s.plan.entryExpiresMs)) return "ENDED";
  if (s.state.tpHit > 0 || now >= s.plan.entryExpiresMs) return "RUNNING";
  if (price === null) return "NO_PRICE";
  return price >= s.plan.zoneLow && price <= s.plan.zoneHigh ? "IN_ZONE" : "AWAY";
}

export type RecentRow = { symbol: string; exchange: string; hold: string | null };
type Kept = ReplaySetup & RecentRow & { id: string; tf: Timeframe; readTo: number };
/** What one chart gave at its newest closed candle. Kept until the next one closes, so H1 and H4 are not computed again every quarter. */
type Reading = { key: string; hold: boolean; setups: Kept[]; opportunities: ChartRead };
type State = { key: string; at: number; busy: boolean; pairs: number; unread: number; costPct: number; list: Kept[]; charts: Map<string, Reading> };
const g = globalThis as typeof globalThis & { __recentSetups?: State };
const state = () => (g.__recentSetups ??= { key: "", at: 0, busy: false, pairs: 0, unread: 0, costPct: 0, list: [], charts: new Map() });

/** The settings of each timeframe that finds signals. */
/** `signals` holds what the graded signals run with; without it they use the same settings as the strict strategy. */
export type RulesOf = Partial<Record<Timeframe, { settings: AppSettings; signals?: { settings: AppSettings; configId: string } }>>;
/** Do two sets of settings give the same indicator values? Then the values are computed once. */
const sameIndicators = (a: AppSettings, b: AppSettings) => a === b || (["featurePeriods", "emaPeriod", "macd", "vuManChu", "smc", "atrPeriod", "asi"] as const).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/** Reads the last hours again, once for every closed candle of each timeframe. Call it after a scan: the candles are in memory then. */
export async function renewRecent(rows: RecentRow[], rules: RulesOf, now = Date.now()): Promise<void> {
  const st = state();
  const frames = Object.entries(rules).map(([tf, r]) => ({ tf: tf as Timeframe, settings: r.settings, own: r.signals?.settings ?? r.settings, configId: r.signals?.configId ?? null, key: [rows[0]?.exchange, presetForTimeframe(tf as Timeframe).id, JSON.stringify(r.settings), JSON.stringify(r.signals ?? null), latestClosedOpenTime(tf as Timeframe, now)].join("|") }));
  const key = [rows.length, ...frames.map((f) => f.key)].join("|");
  if (st.busy || !rows.length || !frames.length || st.key === key) return;
  st.busy = true;
  try {
    const charts = new Map<string, Reading>();
    let unread = 0;
    for (const row of rows) {
      for (const { tf, settings, own: signalRules, configId, key: wanted } of frames) {
        const id = `${row.exchange}:${row.symbol}:${tf}`;
        const known = st.charts.get(id);
        if (known?.key === wanted && known.hold === Boolean(row.hold)) {
          charts.set(id, known);
          continue;
        }
        try {
          const read = async (t: Timeframe) => {
            const r = await getCandles(row.symbol, t, settings.candlesPerTimeframe[t]);
            // The exchange may change while this runs. A setup is never read from the candles of two.
            if (r.provider !== row.exchange) throw new Error("the exchange changed");
            if (r.stale || r.gaps > 0) throw new Error("candles are missing");
            return r;
          };
          const own = await read(tf);
          const others: Partial<Record<Timeframe, CandleLike[]>> = {};
          for (const t of HTF_CONTEXT[tf]) others[t] = (await read(t)).candles;
          // Only a finer reading of the entry, so a hole in it costs that reading and nothing else.
          const below = ENTRY_FRAME[tf];
          if (below) others[below] = await read(below).then((r) => r.candles, () => undefined);
          const series = buildSeries(own.candles, settings);
          const readTo = own.candles[own.candles.length - 1].closeTimeMs + 1;
          charts.set(id, {
            key: wanted, hold: Boolean(row.hold),
            opportunities: !row.hold && settings.opportunities.enabled ? readChart(row, tf, own.candles, others, signalRules, now, sameIndicators(settings, signalRules) ? series : undefined, configId) : { shown: [], found: [] },
            setups: recentSetups({ symbol: row.symbol, tf, candles: own.candles, htf: others, settings, now, series }).map((s) => ({ ...s, ...row, tf, readTo, id: setupId(row, tf, s.plan.direction, s.anchorMs) })),
          });
        } catch {
          unread++;
        }
        await new Promise((r) => setTimeout(r, 5)); // prices, visitors and the host's health check go first
      }
    }
    const all = [...charts.values()];
    const costPct = roundTripCostPct(frames[0].settings);
    keepOpportunities({ at: Date.now(), pairs: rows.length, onHold: rows.filter((r) => r.hold).length, unread, costPct, frames: frames.map((f) => f.tf), list: all.flatMap((c) => c.opportunities.shown) });
    Object.assign(st, { key, at: Date.now(), pairs: rows.length, unread, costPct, charts, list: all.flatMap((c) => c.setups) });
    await recordFound(all.flatMap((c): Found[] => c.opportunities.found), { exchange: rows[0].exchange, costPct, version: frames[0].settings.strategyVersion, limits: frames[0].settings.candlesPerTimeframe, now });
    // The simulated account of Trader Faez decides here, while the signals are fresh.
    await takeSignals();
  } catch (err) {
    log("warn", "recent-setups", { error: (err as Error).message });
  } finally {
    st.busy = false;
  }
}

async function read() {
  const st = state();
  const now = Date.now();
  const published = st.list.length ? new Set((await db.select({ id: signals.signalId }).from(signals).where(inArray(signals.signalId, st.list.map((s) => s.id)))).map((r) => r.id)) : new Set<string>();
  const order: Record<Standing, number> = { IN_ZONE: 0, AWAY: 1, NO_PRICE: 1, RUNNING: 2, ENDED: 3 };
  const rows = st.list
    .filter((s) => s.plan.confirmedMs >= now - WINDOW_MS)
    .map((s) => {
      // The minutes since its last closed candle may already have reached the stop or the target.
      const seen = barsSince(s, now).reduce((a, bar) => stepTrade(s.plan, a, bar, st.costPct), s.state);
      const p = livePriceOn(s.symbol, s.exchange);
      const price = p && now - p.updatedAt <= 60_000 ? p.price : null;
      const { plan } = s;
      const risk = seen.fill === null ? 0 : Math.abs(seen.fill - plan.stop);
      return {
        id: s.id, symbol: s.symbol, exchange: s.exchange, tf: s.tf, direction: plan.direction, score: s.score, hold: s.hold, published: published.has(s.id),
        confirmedAt: plan.confirmedMs, expiresAt: plan.entryExpiresMs, zoneLow: plan.zoneLow, zoneHigh: plan.zoneHigh, stop: plan.stop, tp1: plan.tp[0],
        price, standing: standingOf({ plan, state: seen }, price, now), status: seen.status, tpHit: seen.tpHit, r: seen.r,
        openR: seen.phase === "OPEN" && price !== null && risk > 0 ? ((plan.direction === "LONG" ? 1 : -1) * (price - (seen.fill as number))) / risk : null,
      };
    })
    .sort((a, b) => order[a.standing] - order[b.standing] || b.confirmedAt - a.confirmedAt);
  const done = rows.flatMap((r) => (r.r === null ? [] : [r.r]));
  return {
    at: now, hours: RECENT_HOURS, ready: st.at > 0, pairs: st.pairs, unread: st.unread, rows,
    ended: { trades: done.length, up: done.filter((r) => r > 0).length, averageR: done.length ? done.reduce((a, r) => a + r, 0) / done.length : null },
  };
}
export type Recent = Awaited<ReturnType<typeof read>>;
export const recentNow = (): Promise<Recent> => sharedAnswer("recent", read);
