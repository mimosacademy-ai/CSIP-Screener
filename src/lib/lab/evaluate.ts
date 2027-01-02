/** Runs configurations over the history of one pair with the same finder the live board uses. */
import { type AppSettings, type SignalTimeframe, type Timeframe, TF_MS } from "@/lib/config";
import { buildSeries, ENTRY_FRAME, HTF_CONTEXT, type StrategySeries } from "@/lib/engine/confluence";
import { findOpportunities, type FollowedOpportunity, regimesOf, sideOf } from "@/lib/engine/opportunity";
import { htfLookup } from "@/lib/engine/replay";
import type { CandleLike } from "@/lib/indicators/core";
import type { MarketRegime } from "@/lib/intel/regime";
import { aggregate } from "@/lib/research/variants";
import { unbroken } from "./archive";
import { applyPatch, baseSettings, type Patch, patchKey } from "./space";
import { addTrade, type Tally } from "./tally";

/** One finished or expired signal, with what was known when it was given. */
export type Observation = {
  symbol: string; long: boolean; at: number; exit: number;
  /** Null for one that never filled. */
  r: number | null;
  status: string; tpHit: number; mfe: number; mae: number; hold: number;
  strategy: string; regime: MarketRegime; side: "WITH" | "AGAINST" | "NONE"; grade: string; score: number;
  /** Distance to the stop in percent, and costs as a share of it. */
  risk: number; stopAtr: number; costShare: number;
  htf: number; structure: number; momentum: number; timing: number;
  stretch: number | null; atrRank: number | null;
};

export type PairHistory = { symbol: string; m15: CandleLike[]; daily: CandleLike[]; /** Months in which it was among the most traded, as periods. */ member: Array<[number, number]> };
export type Job = {
  tf: SignalTimeframe; patches: Patch[];
  fromMs: number; toMs: number;
  /** A trade that is still running at one of these times belongs to neither side of it and is left out. */
  borders: number[];
  /** Keep every signal, not only the weekly sums. */
  detail: boolean;
};
export type JobResult = Record<string, { tally: Tally; list?: Observation[]; signals: number }>;

/** Candles the indicators need before their first signal counts. */
export const WARMUP_BARS = 700;
/** Signals this near to the end of the data could not all have ended; counting the ones that did would favour quick losers. */
export const TAIL_BARS = 200;

/** Everything of the settings that changes an indicator. Configurations that share it share the computed series. */
const indicatorKey = (s: AppSettings) => JSON.stringify([s.featurePeriods, s.emaPeriod, s.macd, s.vuManChu, s.smc, s.atrPeriod, s.asi]);

export function observe(o: FollowedOpportunity, symbol: string, tf: Timeframe): Observation {
  const { state: st, plan } = o;
  const part = (k: string) => o.parts.find((p) => p.key === k)?.value ?? 0;
  return {
    symbol, long: o.direction === "LONG", at: plan.confirmedMs, exit: st.closedMs as number, r: st.fill === null ? null : st.r, status: st.status, tpHit: st.tpHit, mfe: st.mfe, mae: st.mae,
    hold: st.filledMs === null ? 0 : ((st.closedMs as number) - st.filledMs) / TF_MS[tf], strategy: o.strategies[0], regime: o.regime, side: sideOf(o.regime, o.direction), grade: o.grade, score: o.score,
    risk: (Math.abs(o.trigger - plan.stop) / o.trigger) * 100, stopAtr: o.stopAtr, costShare: o.costShare, htf: part("htf"), structure: part("structure"), momentum: part("momentum"), timing: part("timing"),
    stretch: o.readings.stretch === null ? null : (o.direction === "LONG" ? 1 : -1) * o.readings.stretch, atrRank: o.readings.atrRank,
  };
}

/** Sees every counted signal with the candles it came from. For studies that need more than its result. */
export type Visit = (o: FollowedOpportunity, on: { candles: CandleLike[]; series: StrategySeries; settings: AppSettings; /** Whether a signal at this time would be counted. */ inside: (ms: number) => boolean }) => void;

export function runJob(pair: PairHistory, job: Job, visit?: Visit): JobResult {
  const { tf } = job;
  const base = baseSettings(tf);
  const out: JobResult = Object.fromEntries(job.patches.map((p) => [patchKey(p), { tally: {}, signals: 0, ...(job.detail ? { list: [] } : {}) }]));
  const todo = job.patches.map((patch) => ({ key: patchKey(patch), s: applyPatch(base, patch) })).map((x) => ({ ...x, set: indicatorKey(x.s) })).sort((a, b) => (a.set < b.set ? -1 : a.set > b.set ? 1 : 0));
  const inside = (ms: number) => ms >= job.fromMs && ms < job.toMs && pair.member.some(([a, b]) => ms >= a && ms < b);
  const start = Math.max(job.fromMs, pair.member[0][0]) - WARMUP_BARS * TF_MS[tf];
  const end = Math.min(job.toMs, pair.member[pair.member.length - 1][1]) + TAIL_BARS * TF_MS[tf];
  const up = (t: Timeframe) => (t === "15m" ? pair.m15 : t === "1d" ? pair.daily : aggregate(pair.m15, "15m", t));
  const frames: Partial<Record<Timeframe, CandleLike[]>> = {};
  for (const t of [...HTF_CONTEXT[tf], ...(ENTRY_FRAME[tf] ? [ENTRY_FRAME[tf]] : [])]) frames[t] = up(t);
  for (const candles of unbroken(up(tf).filter((c) => c.openTimeMs >= start && c.openTimeMs < end), TF_MS[tf])) {
    if (candles.length < 300) continue;
    let held = "";
    let ready: Pick<Parameters<typeof findOpportunities>[0], "series" | "lookups" | "regimes"> = {};
    for (const { key, s, set } of todo) {
      if (set !== held) {
        const series = buildSeries(candles, s);
        ready = { series, regimes: regimesOf(series, s), lookups: Object.fromEntries(Object.entries(frames).map(([t, c]) => [t, htfLookup(c, s)])) };
        held = set;
      }
      const mine = out[key];
      for (const o of findOpportunities({ tf, candles, htf: frames, settings: s, fromMs: Math.max(job.fromMs, pair.member[0][0]) - 100 * TF_MS[tf], ...ready }).list) {
        const at = o.plan.confirmedMs;
        if (!inside(at) || o.state.phase !== "CLOSED") continue;
        const exit = o.state.closedMs as number;
        if (job.borders.some((b) => at < b && exit >= b)) continue;
        mine.signals++;
        if (o.state.fill !== null && o.state.r !== null) addTrade(mine.tally, at, o.state.r, (Math.abs(o.trigger - o.plan.stop) / o.trigger) * 100);
        mine.list?.push(observe(o, pair.symbol, tf));
        if (visit && ready.series) visit(o, { candles, series: ready.series, settings: s, inside });
      }
    }
  }
  return out;
}
