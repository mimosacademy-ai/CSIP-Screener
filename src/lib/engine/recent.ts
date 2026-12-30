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
import { formingCandle } from "@/lib/stream/candleStream";
import { livePriceOn } from "@/lib/stream/priceHub";
import { getCandles, latestClosedOpenTime } from "./candles";
import { buildSeries, HTF_CONTEXT, type StrategySeries } from "./confluence";
import { keepOpportunities, type KeptOpportunity, readOpportunities } from "./opportunityFeed";
import { activePresetId } from "./presets";
import { replay, type ReplaySetup } from "./replay";
import { roundTripCostPct, stepTrade, type TradeState } from "./trade";

export const RECENT_HOURS = 24;
const WINDOW_MS = RECENT_HOURS * 3_600_000;

/** The id a setup has as a signal: one for each SMC signal of a pair, timeframe, side and preset. */
export const setupId = (row: { exchange: string; symbol: string }, tf: Timeframe, direction: Direction, anchorMs: number | null) => `${row.exchange}-${row.symbol}-${tf}-${direction}-${activePresetId()}-${anchorMs}`;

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
type Kept = ReplaySetup & RecentRow & { id: string; tf: Timeframe };
type State = { key: string; at: number; busy: boolean; pairs: number; unread: number; costPct: number; list: Kept[] };
const g = globalThis as typeof globalThis & { __recentSetups?: State };
const state = () => (g.__recentSetups ??= { key: "", at: 0, busy: false, pairs: 0, unread: 0, costPct: 0, list: [] });

/** Reads the last 24 hours again, once for every closed candle. Call it after a scan: the candles are in memory then. */
export async function renewRecent(rows: RecentRow[], tfs: Timeframe[], settings: AppSettings, now = Date.now()): Promise<void> {
  const st = state();
  const key = [rows[0]?.exchange, activePresetId(), JSON.stringify(settings), rows.length, ...tfs.map((tf) => latestClosedOpenTime(tf, now))].join("|");
  if (st.busy || !rows.length || st.key === key) return;
  st.busy = true;
  try {
    const list: Kept[] = [];
    const opportunities: KeptOpportunity[] = [];
    let unread = 0;
    for (const row of rows) {
      for (const tf of tfs) {
        try {
          const read = async (t: Timeframe) => {
            const r = await getCandles(row.symbol, t, settings.candlesPerTimeframe[t]);
            // The exchange may change while this runs. A setup is never read from the candles of two.
            if (r.provider !== row.exchange) throw new Error("the exchange changed");
            if (r.stale || r.gaps > 0) throw new Error("candles are missing");
            return r;
          };
          const own = await read(tf);
          const htf: Partial<Record<Timeframe, CandleLike[]>> = {};
          for (const t of HTF_CONTEXT[tf]) htf[t] = (await read(t)).candles;
          const series = buildSeries(own.candles, settings);
          if (!row.hold && settings.opportunities.enabled) opportunities.push(...readOpportunities(row, tf, own.candles, htf, settings, now, series));
          for (const s of recentSetups({ symbol: row.symbol, tf, candles: own.candles, htf, settings, now, series })) list.push({ ...s, ...row, tf, id: setupId(row, tf, s.plan.direction, s.anchorMs) });
        } catch {
          unread++;
        }
        await new Promise((r) => setTimeout(r, 5)); // prices, visitors and the host's health check go first
      }
    }
    keepOpportunities({ at: Date.now(), pairs: rows.length, onHold: rows.filter((r) => r.hold).length, unread, list: opportunities }, settings);
    Object.assign(st, { key, at: Date.now(), pairs: rows.length, unread, costPct: roundTripCostPct(settings), list });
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
      // The candle that is still open may already have reached the stop or the target.
      const open = formingCandle(s.exchange, s.symbol, now)?.candle;
      const seen = open && s.tf === "15m" && open.openTimeMs >= s.plan.confirmedMs ? stepTrade(s.plan, s.state, { openMs: open.openTimeMs, closeMs: now, open: open.open, high: open.high, low: open.low, close: open.close }, st.costPct) : s.state;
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
