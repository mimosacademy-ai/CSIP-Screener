/**
 * The strategy taken apart. Every combination of its parts trades with the same stop, targets, exits and costs,
 * so a difference in result comes from the entry alone. It reads the same indicator values as the live rules.
 */
import { type AppSettings, type Timeframe, TF_MS } from "@/lib/config";
import { chanceDraws, type ChanceDraws } from "@/lib/engine/chance";
import { buildSeries, HTF_CONFIRMATION, readLeg, type StrategySeries } from "@/lib/engine/confluence";
import { makeReplayCost } from "@/lib/engine/costing";
import { htfLookup, replay } from "@/lib/engine/replay";
import { newTrade, stepTradeWithOrdering, type TradePlan } from "@/lib/engine/trade";
import { INDICATORS, type IndicatorSet } from "@/lib/indicators/adapters";
import { type CandleLike, isNum } from "@/lib/indicators/core";
import { featureSeries } from "@/lib/indicators/features";
import { type MarketRegime, regimePath } from "@/lib/intel/regime";
import type { T } from "./stats";

export const PARTS = ["SMC", "VMC", "EMA", "MACD", "ASI", "HTF"] as const;
export type Part = (typeof PARTS)[number];
export type Combo = readonly Part[];
export const PART_LABEL: Record<Part, string> = { SMC: "Ultimate SMC", VMC: "Cipher B", EMA: "EMA200", MACD: "MACD", ASI: "ASI", HTF: "Higher frame" };

/** The combinations the study compares: each trigger alone, the usual pairs, everything, and everything but one. */
export const COMBOS: Combo[] = [
  ["SMC"], ["VMC"], ["SMC", "VMC"], ["SMC", "EMA"], ["VMC", "MACD"], ["EMA", "MACD"],
  ["SMC", "VMC", "EMA"], ["SMC", "VMC", "MACD"], ["SMC", "VMC", "ASI"], ["SMC", "VMC", "HTF"], PARTS,
  ...PARTS.map((p) => PARTS.filter((x) => x !== p)),
];
export const comboKey = (c: Combo) => PARTS.filter((p) => c.includes(p)).join("+");
const bits = (c: Combo) => c.reduce((a, p) => a | (1 << PARTS.indexOf(p)), 0);

/** One pair on one timeframe, with everything that is the same for all combinations. */
export type Bench = { symbol: string; tf: Timeframe; candles: CandleLike[]; series: StrategySeries; regimes: MarketRegime[]; long: Uint8Array; short: Uint8Array };
export type Frames = Partial<Record<Timeframe, CandleLike[]>>;

/** Runs a piece of work to its end at once. The runner walks through the same pieces with pauses in between. */
export function atOnce<R>(work: Generator<void, R>): R {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** The indicators one by one, so that a slow server can do something else between them. */
export function* seriesInSteps(candles: CandleLike[], s: AppSettings): Generator<void, StrategySeries> {
  const set: Record<string, unknown> = {};
  for (const [name, a] of Object.entries(INDICATORS)) {
    set[name] = a.compute(candles, s);
    yield;
  }
  const ready = set as unknown as IndicatorSet;
  const features = featureSeries(candles, ready.smc, s.featurePeriods);
  yield;
  return { candles, ...ready, features };
}

const SLICE = 1_000;
export function* prepareInSteps(symbol: string, tf: Timeframe, candles: CandleLike[], htf: Frames, s: AppSettings): Generator<void, Bench> {
  const series = yield* seriesInSteps(candles, s);
  const frames: Array<ReturnType<typeof htfLookup>> = [];
  for (const t of HTF_CONFIRMATION[tf]) {
    frames.push(htfLookup(htf[t] ?? [], s));
    yield;
  }
  const long = new Uint8Array(candles.length);
  const short = new Uint8Array(candles.length);
  for (let i = s.confluence.emaWarmupBars; i < candles.length; i++) {
    if (i % SLICE === 0) yield;
    const sides = frames.map((at) => at(candles[i].closeTimeMs).side);
    for (const direction of ["LONG", "SHORT"] as const) {
      const sign = direction === "LONG" ? 1 : -1;
      const leg = readLeg(series, i, direction, s);
      const { vmc } = leg;
      const yes: Record<Part, boolean> = {
        SMC: leg.smc.age !== null && leg.smc.trendAgrees,
        VMC: vmc.trigger !== null && vmc.momentum && !vmc.opposingDivergence && !(sign > 0 && vmc.goldDot),
        EMA: leg.ema.side === sign, MACD: leg.macd.agrees, ASI: leg.asi.agrees,
        HTF: sides.every((x) => x === sign),
      };
      (sign > 0 ? long : short)[i] = bits(PARTS.filter((p) => yes[p]));
    }
  }
  return { symbol, tf, candles, series, regimes: regimePath(series).path, long, short };
}
export const prepare = (symbol: string, tf: Timeframe, candles: CandleLike[], htf: Frames, s: AppSettings): Bench => atOnce(prepareInSteps(symbol, tf, candles, htf, s));

export type VariantRun = { trades: T[]; signals: number; chance: ChanceDraws | null };
const STOP_BARS = 10;

/** Trades of one combination: it acts on the first candle on which all its parts agree, one position at a time. */
export function runCombo(b: Bench, combo: Combo, s: AppSettings, fromMs = 0, shifts?: number[]): VariantRun {
  const need = bits(combo);
  const { candles, series } = b;
  const costFor = makeReplayCost({ settings: s, candles, atr: series.atr, symbol: b.symbol });
  const trades: T[] = [];
  const setups: Array<{ index: number; plan: TradePlan }> = [];
  let busy = -1;
  for (let i = s.confluence.emaWarmupBars + 1; i < candles.length - 1; i++) {
    if (i <= busy || candles[i].openTimeMs < fromMs) continue;
    for (const sign of [1, -1] as const) {
      const mask = sign > 0 ? b.long : b.short;
      if ((mask[i] & need) !== need || (mask[i - 1] & need) === need) continue;
      const plan = commonPlan(candles, i, series.atr[i], sign, b.tf, s);
      if (!plan) continue;
      let st = newTrade();
      let j = i;
      while (st.phase !== "CLOSED" && j + 1 < candles.length) {
        const c = candles[++j];
        st = stepTradeWithOrdering(
          plan,
          st,
          { openMs: c.openTimeMs, closeMs: c.closeTimeMs, open: c.open, high: c.high, low: c.low, close: c.close },
          (bar, state) => costFor(plan, bar, state, i),
          "STOP_FIRST",
        );
      }
      busy = j;
      setups.push({ index: i, plan });
      if (st.phase === "CLOSED" && st.fill !== null && st.r !== null) {
        trades.push({ symbol: b.symbol, long: sign > 0, at: plan.confirmedMs, exit: st.closedMs as number, r: st.r, risk: (Math.abs(st.fill - plan.stop) / st.fill) * 100, hold: j - i, regime: b.regimes[i] });
      }
      break;
    }
  }
  return {
    trades,
    signals: setups.length,
    chance: shifts ? chanceDraws(candles, series.atr, setups, fromMs, s, shifts, (plan, bar, state, signalIndex) => costFor(plan, bar, state, signalIndex)) : null,
  };
}

/** Stop beyond the extreme of the last ten candles, in the limits of the live rules; the rest as the live rules have it. */
function commonPlan(candles: CandleLike[], i: number, atr: number, sign: 1 | -1, tf: Timeframe, s: AppSettings): TradePlan | null {
  if (!isNum(atr) || atr <= 0) return null;
  const entry = candles[i].close;
  let extreme = entry;
  for (let k = Math.max(0, i - STOP_BARS + 1); k <= i; k++) extreme = sign > 0 ? Math.min(extreme, candles[k].low) : Math.max(extreme, candles[k].high);
  const distance = Math.max(sign * (entry - extreme) + s.slAtrBuffer * atr, s.minStopAtrMultiple * atr);
  if (distance > s.maxStopAtrMultiple * atr) return null;
  const stop = entry - sign * distance;
  const tp = s.tpR.map((m) => entry + sign * distance * m) as [number, number, number];
  if (stop <= 0 || tp[2] <= 0) return null;
  const tol = s.entryToleranceAtr * atr;
  const confirmedMs = candles[i].closeTimeMs + 1;
  return { direction: sign > 0 ? "LONG" : "SHORT", entry, zoneLow: entry - tol, zoneHigh: entry + tol, stop, tp, confirmedMs, entryExpiresMs: confirmedMs + s.entryExpiryCandles * TF_MS[tf], maxHoldMs: s.maxHoldBars * TF_MS[tf], trail: s.trailAtr > 0 ? s.trailAtr * atr : null };
}

/** The complete live rules, exactly as the scanner runs them. */
export function runRules(symbol: string, tf: Timeframe, candles: CandleLike[], htf: Frames, s: AppSettings, fromMs = 0, shifts?: number[], ready?: Pick<Bench, "series" | "regimes">): VariantRun {
  const series = ready?.series ?? buildSeries(candles, s);
  const costFor = makeReplayCost({ settings: s, candles, atr: series.atr, symbol });
  const run = replay({ symbol, tf, candles, htf, settings: s, fromMs, noChance: true, series });
  const regimes = ready?.regimes ?? regimePath(series).path;
  const index = new Map(candles.map((c, i) => [c.closeTimeMs + 1, i]));
  const at = (ms: number) => index.get(ms) as number;
  return {
    signals: run.signals,
    trades: run.trades.map((t) => ({
      symbol, long: t.direction === "LONG", at: t.signalMs, exit: t.exitMs, r: t.r, risk: (Math.abs(t.entry - t.stop) / t.entry) * 100, hold: t.holdBars, regime: regimes[at(t.signalMs)], score: t.score,
    })),
    chance: shifts ? chanceDraws(candles, series.atr, run.setups.map((x) => ({ index: at(x.plan.confirmedMs), plan: x.plan })), fromMs, s, shifts, (plan, bar, state, signalIndex) => costFor(plan, bar, state, signalIndex)) : null,
  };
}

/** Whole candles of a higher frame out of a lower one. A group with a candle missing is left out. */
export function aggregate(candles: CandleLike[], from: Timeframe, to: Timeframe): CandleLike[] {
  const size = TF_MS[to];
  const need = size / TF_MS[from];
  const out: CandleLike[] = [];
  let group: CandleLike[] = [];
  const close = () => {
    if (group.length === need) {
      const open = group[0].openTimeMs;
      out.push({
        ...group[0], openTimeMs: open, closeTimeMs: open + size - 1, close: group[need - 1].close,
        high: Math.max(...group.map((c) => c.high)), low: Math.min(...group.map((c) => c.low)), volume: group.reduce((a, c) => a + (c.volume ?? 0), 0),
      });
    }
    group = [];
  };
  for (const c of candles) {
    if (group.length && Math.floor(c.openTimeMs / size) !== Math.floor(group[0].openTimeMs / size)) close();
    group.push(c);
  }
  close();
  return out;
}
