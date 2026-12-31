/**
 * What a configuration of the graded signals may change, and by how much. A configuration is data: a few values from
 * these lists, the strategies that may start a signal, and the markets in which they may not. Anything else is
 * refused, so nothing that arrives from outside can put a rule on the server that was not written here.
 *
 * Costs, risk limits and the paper account are not in it.
 */
import { createHash } from "node:crypto";
import { type AppSettings, OPPORTUNITY_STRATEGIES, type OpportunityStrategy, PRESETS, PRESET_FOR, DEFAULT_SETTINGS, type SignalTimeframe } from "@/lib/config";
import { REGIMES } from "@/lib/intel/regime";
import { seeded } from "@/lib/learning/patterns";

type Axis = { label: string; group: string; values: readonly number[]; read: (s: AppSettings) => number; write: (s: AppSettings, v: number) => void };
const opp = (key: "breakoutBars" | "breakoutVolume" | "stopLookback" | "stopBufferAtr" | "maxStopAtr" | "maxCostShare" | "trailAtr" | "maxHoldBars" | "validityCandles" | "cooldownCandles" | "entryToleranceAtr" | "rsiLow", label: string, group: string, values: number[]): Axis => ({
  label, group, values, read: (s) => s.opportunities[key], write: (s, v) => { s.opportunities[key] = v; },
});
const need = (key: keyof AppSettings["opportunities"]["needs"], label: string, group: string, values: number[]): Axis => ({ label, group, values, read: (s) => s.opportunities.needs[key], write: (s, v) => { s.opportunities.needs[key] = v; } });
type Part = keyof AppSettings["opportunities"]["weights"];
/** One weight is set and the others keep their proportions, so they always add up to 100. */
const weight = (key: Part, label: string): Axis => ({
  label, group: "Weights", values: [5, 15, 20, 25, 35, 45], read: (s) => s.opportunities.weights[key],
  write: (s, v) => {
    const old = s.opportunities.weights;
    s.opportunities.weights = Object.fromEntries((Object.keys(old) as Part[]).map((k) => [k, k === key ? v : (old[k] * (100 - v)) / (100 - old[key])])) as typeof old;
  },
});

export const AXES = {
  emaFast: { label: "Fast EMA", group: "EMA", values: [10, 15, 20, 30], read: (s) => s.featurePeriods.emaFast, write: (s, v) => { s.featurePeriods.emaFast = v; } },
  emaMid: { label: "Middle EMA", group: "EMA", values: [35, 50, 75, 100], read: (s) => s.featurePeriods.emaMid, write: (s, v) => { s.featurePeriods.emaMid = v; } },
  emaSlow: { label: "Long EMA, also on the higher timeframes", group: "EMA", values: [100, 150, 200, 250], read: (s) => s.emaPeriod, write: (s, v) => { s.emaPeriod = v; s.featurePeriods.emaSlow = v; } },
  rsi: { label: "RSI period", group: "RSI", values: [7, 10, 14, 21], read: (s) => s.featurePeriods.rsi, write: (s, v) => { s.featurePeriods.rsi = v; } },
  rsiLow: opp("rsiLow", "RSI recovery level", "RSI", [20, 25, 30, 35, 40]),
  macdFast: { label: "MACD fast", group: "MACD", values: [6, 8, 12, 16], read: (s) => s.macd.fast, write: (s, v) => { s.macd.fast = v; } },
  macdSlow: { label: "MACD slow", group: "MACD", values: [19, 26, 35, 50], read: (s) => s.macd.slow, write: (s, v) => { s.macd.slow = v; } },
  wtChannel: { label: "WaveTrend channel", group: "Momentum", values: [6, 9, 12, 15], read: (s) => s.vuManChu.wtChannelLen, write: (s, v) => { s.vuManChu.wtChannelLen = v; } },
  wtAverage: { label: "WaveTrend average", group: "Momentum", values: [8, 12, 16, 21], read: (s) => s.vuManChu.wtAverageLen, write: (s, v) => { s.vuManChu.wtAverageLen = v; } },
  swing: { label: "Swing length", group: "Market structure", values: [3, 5, 8, 12], read: (s) => s.smc.swingLen, write: (s, v) => { s.smc.swingLen = v; } },
  body: { label: "Candle body of a break, in ATR", group: "Market structure", values: [0.4, 0.6, 0.8, 1, 1.2], read: (s) => s.smc.minBodyATR, write: (s, v) => { s.smc.minBodyATR = v; } },
  breakoutBars: opp("breakoutBars", "Candles a breakout leaves behind", "Market structure", [10, 20, 40, 60]),
  breakoutVolume: opp("breakoutVolume", "Volume of a breakout", "Volume", [1, 1.5, 2, 3]),
  atrPeriod: { label: "ATR period", group: "ATR", values: [7, 10, 14, 21], read: (s) => s.atrPeriod, write: (s, v) => { s.atrPeriod = v; } },
  minStop: { label: "Nearest stop, in ATR", group: "Stop loss", values: [1, 1.5, 2, 2.5, 3, 4, 6], read: (s) => s.opportunities.minStopAtr, write: (s, v) => { s.opportunities.minStopAtr = v; s.opportunities.maxStopAtr = Math.max(s.opportunities.maxStopAtr, v + 1); } },
  maxStop: opp("maxStopAtr", "Furthest stop, in ATR", "Stop loss", [3, 4, 5, 7, 9]),
  stopLookback: opp("stopLookback", "Candles behind the stop", "Stop loss", [4, 8, 12, 20]),
  stopBuffer: opp("stopBufferAtr", "Room behind the stop, in ATR", "Stop loss", [0, 0.25, 0.5, 1]),
  target: { label: "First target, in R", group: "Take profit", values: [0.6, 1, 1.5, 2, 3], read: (s) => s.opportunities.tpR[0], write: (s, v) => { s.opportunities.tpR = [v, 2 * v, 3 * v]; } },
  trail: opp("trailAtr", "Trailing stop after the first target, in ATR", "Take profit", [1.5, 2, 3, 4, 6]),
  hold: opp("maxHoldBars", "Longest time in a trade, in candles", "Take profit", [24, 48, 96, 192]),
  atClose: { label: "Enter at the close (1) or on a break of the candle (0)", group: "Entry", values: [0, 1], read: (s) => (s.opportunities.entry === "CLOSE" ? 1 : 0), write: (s, v) => { s.opportunities.entry = v ? "CLOSE" : "BREAK"; } },
  expiry: opp("validityCandles", "Candles until a signal expires", "Entry", [1, 2, 4, 8]),
  cooldown: opp("cooldownCandles", "Candles between two signals", "Entry", [1, 4, 8, 16, 32]),
  notBefore: { label: "Least distance beyond the fast EMA, in ATR", group: "Entry", values: [-99, 0, 0.5, 1, 1.5], read: (s) => s.opportunities.reach.min, write: (s, v) => { s.opportunities.reach.min = v; } },
  notBeyond: { label: "Greatest distance beyond the fast EMA, in ATR", group: "Entry", values: [1, 1.5, 2, 3, 99], read: (s) => s.opportunities.reach.max, write: (s, v) => { s.opportunities.reach.max = v; } },
  costShare: opp("maxCostShare", "Highest share of the risk that costs may take", "Costs", [0.04, 0.06, 0.08, 0.1]),
  minScore: {
    label: "Lowest score", group: "Confirmation", values: [55, 60, 65, 70, 75, 80, 85], read: (s) => s.opportunities.grades.C,
    // The grades keep their meaning; a floor above B only leaves the lower ones out.
    write: (s, v) => { s.opportunities.grades = { ...s.opportunities.grades, C: v, B: Math.max(v, s.opportunities.grades.B), A: Math.max(v, s.opportunities.grades.A) }; },
  },
  needHtf: need("htf", "Higher timeframes must agree by", "Confirmation", [0, 0.4, 0.6, 0.8, 1]),
  needStructure: need("structure", "Structure must agree by", "Confirmation", [0, 0.4, 0.6, 0.8]),
  needMomentum: need("momentum", "Momentum must agree by", "Confirmation", [0, 0.4, 0.6, 0.8]),
  weightHtf: weight("htf", "Weight of the higher timeframes"),
  weightStructure: weight("structure", "Weight of structure"),
  weightMomentum: weight("momentum", "Weight of momentum"),
  weightTiming: weight("timing", "Weight of timing"),
} satisfies Record<string, Axis>;
export type AxisKey = keyof typeof AXES;
export const AXIS_KEYS = Object.keys(AXES) as AxisKey[];
export const axisOf = (k: AxisKey): Axis => AXES[k];

export type Family = "TREND_FOLLOWING" | "MOMENTUM_BREAKOUT" | "PULLBACK" | "MEAN_REVERSION" | "STRUCTURE_REVERSAL" | "BREAKOUT_RETEST" | "DIVERGENCE" | "SMC_ENTRY";
/** Kinds of strategy that are compared with each other. Agreement of several timeframes is an axis (needHtf), because any of them can ask for it. */
export const FAMILIES: Record<Family, readonly OpportunityStrategy[]> = {
  TREND_FOLLOWING: ["TREND", "EMA_TREND"],
  MOMENTUM_BREAKOUT: ["BREAKOUT", "VOLATILITY"],
  PULLBACK: ["PULLBACK"],
  MEAN_REVERSION: ["RSI_RECOVERY", "SR_REACTION", "RANGE_FADE"],
  STRUCTURE_REVERSAL: ["STRUCTURE_SHIFT", "EARLY_REVERSAL", "MACD_SHIFT"],
  BREAKOUT_RETEST: ["RETEST"],
  DIVERGENCE: ["RSI_DIVERGENCE"],
  SMC_ENTRY: ["FVG_RETURN"],
};
export const familyOf = (s: string): Family | null => (Object.keys(FAMILIES) as Family[]).find((f) => FAMILIES[f].includes(s as OpportunityStrategy)) ?? null;

/** `only` and `skip` are left out when they change nothing. */
export type Patch = { set?: Partial<Record<AxisKey, number>>; only?: OpportunityStrategy[]; skip?: string[] };
const MAX_SKIP = 160;

const settle = (p: Patch): Patch => {
  const set = Object.fromEntries(AXIS_KEYS.filter((k) => p.set?.[k] !== undefined).map((k) => [k, p.set?.[k]]));
  const only = p.only ? OPPORTUNITY_STRATEGIES.filter((s) => p.only?.includes(s)) : [];
  const skip = [...new Set(p.skip ?? [])].sort();
  return { ...(Object.keys(set).length ? { set } : {}), ...(only.length ? { only } : {}), ...(skip.length ? { skip } : {}) };
};
/** Reads a configuration from anywhere. What is not on the lists above makes the whole of it invalid. */
export function readPatch(input: unknown): { patch: Patch; error: string | null } {
  const bad = (error: string) => ({ patch: {}, error });
  if (typeof input !== "object" || input === null || Array.isArray(input)) return bad("A configuration must be an object");
  const p = input as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!["set", "only", "skip"].includes(k)) return bad(`${k} is not part of a configuration`);
  if (p.set !== undefined) {
    if (typeof p.set !== "object" || p.set === null || Array.isArray(p.set)) return bad("The values must be an object");
    for (const [k, v] of Object.entries(p.set)) {
      if (!Object.hasOwn(AXES, k)) return bad(`${k} cannot be changed by a configuration`);
      if (!axisOf(k as AxisKey).values.includes(v as number)) return bad(`${axisOf(k as AxisKey).label} cannot be ${String(v)}`);
    }
  }
  if (p.only !== undefined && !(Array.isArray(p.only) && p.only.length && p.only.every((s) => OPPORTUNITY_STRATEGIES.includes(s)))) return bad("An unknown strategy");
  if (p.skip !== undefined) {
    if (!Array.isArray(p.skip) || p.skip.length > MAX_SKIP) return bad("Too many exclusions");
    for (const r of p.skip) {
      const [a, b, c, rest] = String(r).split("|");
      if (rest !== undefined || !(a === "*" || OPPORTUNITY_STRATEGIES.includes(a as OpportunityStrategy)) || !(b === "*" || (REGIMES as readonly string[]).includes(b)) || !["*", "WITH", "AGAINST", "NONE"].includes(c)) return bad(`${String(r)} is not an exclusion`);
    }
  }
  return { patch: settle(p as Patch), error: null };
}

export const patchKey = (p: Patch): string => {
  const q = settle(p);
  return [...AXIS_KEYS.filter((k) => q.set?.[k] !== undefined).map((k) => `${k}=${q.set?.[k]}`), ...(q.only ? [`only ${q.only.join("+")}`] : []), ...(q.skip ? [`skip ${q.skip.join(" ")}`] : [])].join("; ") || "unchanged";
};
export const patchHash = (p: Patch): string => createHash("sha256").update(patchKey(p)).digest("hex").slice(0, 10);

/** Settings as this configuration runs them. The given settings are never changed. */
export function applyPatch(s: AppSettings, p: Patch): AppSettings {
  const out = structuredClone(s);
  for (const k of AXIS_KEYS) if (p.set?.[k] !== undefined) axisOf(k).write(out, p.set[k]);
  if (p.only) out.opportunities.strategies = Object.fromEntries(OPPORTUNITY_STRATEGIES.map((k) => [k, p.only?.includes(k)])) as typeof out.opportunities.strategies;
  if (p.skip) out.opportunities.skip = [...new Set([...out.opportunities.skip, ...p.skip])];
  return out;
}
/** Values that already are what they would become are left out, so that one configuration has one name. */
export const clean = (p: Patch, base: AppSettings): Patch => settle({ ...p, set: Object.fromEntries(Object.entries(p.set ?? {}).filter(([k, v]) => axisOf(k as AxisKey).read(base) !== v)) });
export const describe = (p: Patch, base: AppSettings) => AXIS_KEYS.filter((k) => p.set?.[k] !== undefined).map((k) => ({ label: axisOf(k).label, group: axisOf(k).group, from: axisOf(k).read(base), to: p.set?.[k] as number }));

/** The rules in the code for one timeframe, before any configuration. The same as getEffectiveSettings gives with untouched settings. */
export function baseSettings(tf: SignalTimeframe): AppSettings {
  const p = PRESETS[PRESET_FOR[tf]];
  return { ...DEFAULT_SETTINGS, preferredTimeframe: p.preferredTimeframe, opportunities: { ...DEFAULT_SETTINGS.opportunities, ...p.opportunities }, minAtrPctOfPrice: p.atrIdeal.min / 2, maxAtrPctOfPrice: p.atrIdeal.max * 2 };
}

/** Joins two configurations. The second one wins where both set a value. */
export const join = (a: Patch, b: Patch): Patch => settle({ set: { ...a.set, ...b.set }, only: a.only && b.only ? a.only.filter((s) => b.only?.includes(s)) : a.only ?? b.only, skip: [...(a.skip ?? []), ...(b.skip ?? [])] });

/** Seeded random points that change one to four values, spread so that every axis gets its turn. */
export function scatter(base: AppSettings, count: number, seed: number): Patch[] {
  const rnd = seeded(seed);
  for (let i = 0; i < 5; i++) rnd();
  const out = new Map<string, Patch>();
  let turn = Math.floor(rnd() * AXIS_KEYS.length);
  for (let tries = 0; out.size < count && tries < count * 50; tries++) {
    const set: Patch["set"] = {};
    const changes = 1 + Math.floor(rnd() * 4);
    for (let c = 0; c < changes; c++) {
      const k = c === 0 ? AXIS_KEYS[turn++ % AXIS_KEYS.length] : AXIS_KEYS[Math.floor(rnd() * AXIS_KEYS.length)];
      const { values } = axisOf(k);
      set[k] = values[Math.floor(rnd() * values.length)];
    }
    const p = clean({ set }, base);
    if (p.set) out.set(patchKey(p), p);
  }
  return [...out.values()];
}

/** The same configuration with one value one step away, or with one exclusion fewer. A result that dies there was luck. */
export function around(p: Patch, base: AppSettings): Patch[] {
  const out = new Map<string, Patch>();
  const add = (q: Patch) => { const c = clean(q, base); if (patchKey(c) !== patchKey(p) && patchKey(c) !== "unchanged") out.set(patchKey(c), c); };
  for (const k of AXIS_KEYS) {
    const at = p.set?.[k] === undefined ? -1 : axisOf(k).values.indexOf(p.set[k] as number);
    if (at < 0) continue;
    for (const d of [-1, 1]) if (axisOf(k).values[at + d] !== undefined) add({ ...p, set: { ...p.set, [k]: axisOf(k).values[at + d] } });
  }
  if ((p.skip?.length ?? 0) > 1) for (const r of p.skip as string[]) add({ ...p, skip: p.skip?.filter((x) => x !== r) });
  return [...out.values()];
}
