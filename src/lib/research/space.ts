/**
 * What the optimizer may try, and in what order. Every value has limits. Values a version may carry
 * (versions.TUNABLE) can become a proposal; the inner settings of an indicator can only be reported, because
 * changing them changes the ported script and needs new rules.
 */
import type { AppSettings } from "@/lib/config";
import { seeded } from "@/lib/learning/patterns";
import { type Params, readParam, TUNABLE, type TunableKey } from "@/lib/learning/versions";

type Axis = { label: string; group: string; values: number[]; read: (s: AppSettings) => number; write: (s: AppSettings, v: number) => void; tunable?: TunableKey };

const range = (min: number, max: number, step: number) => Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => Number((min + i * step).toFixed(4)));
const WEIGHTS = ["mtf", "structure", "momentum", "flow", "entry", "risk"] as const;

/** Six weights always add up to 100: one is set, and the others keep their proportions. */
function setWeight(s: AppSettings, key: (typeof WEIGHTS)[number], v: number) {
  const rest = 100 - s.scoreWeights[key];
  const next = { ...s.scoreWeights };
  for (const k of WEIGHTS) next[k] = k === key ? v : (s.scoreWeights[k] * (100 - v)) / rest;
  s.scoreWeights = next;
}

const tuned = (key: TunableKey, values: number[]): Axis => ({
  label: TUNABLE[key].label, group: TUNABLE[key].affected, values, tunable: key, read: (s) => readParam(s, key),
  write: (s, v) => { if (key === "smcWindowBars" || key === "vmcWindowBars" || key === "minConfirmations") s.confluence[key] = v; else s[key] = v; },
});

export const AXES = {
  minScore: tuned("minScore", range(50, 90, 5)),
  slAtrBuffer: tuned("slAtrBuffer", range(0.25, 1.5, 0.25)),
  trailAtr: tuned("trailAtr", range(1.5, 6, 0.5)),
  entryToleranceAtr: tuned("entryToleranceAtr", range(0.15, 0.75, 0.1)),
  entryExpiryCandles: tuned("entryExpiryCandles", range(2, 10, 2)),
  maxStopAtrMultiple: tuned("maxStopAtrMultiple", range(1.5, 5, 0.5)),
  maxHoldBars: tuned("maxHoldBars", range(24, 168, 24)),
  smcWindowBars: tuned("smcWindowBars", range(1, 8, 1)),
  vmcWindowBars: tuned("vmcWindowBars", range(4, 20, 2)),
  minConfirmations: tuned("minConfirmations", range(1, 3, 1)),
  smcSwing: { label: "SMC swing length", group: "Ultimate SMC", values: range(3, 10, 1), read: (s) => s.smc.swingLen, write: (s, v) => { s.smc.swingLen = v; } },
  smcSweep: { label: "SMC sweep window", group: "Ultimate SMC", values: range(8, 26, 3), read: (s) => s.smc.sweepWindow, write: (s, v) => { s.smc.sweepWindow = v; } },
  smcBody: { label: "SMC displacement body in ATR", group: "Ultimate SMC", values: range(0.4, 1.4, 0.2), read: (s) => s.smc.minBodyATR, write: (s, v) => { s.smc.minBodyATR = v; } },
  wtChannel: { label: "WaveTrend channel", group: "Cipher B", values: range(6, 15, 1), read: (s) => s.vuManChu.wtChannelLen, write: (s, v) => { s.vuManChu.wtChannelLen = v; } },
  wtAverage: { label: "WaveTrend average", group: "Cipher B", values: range(8, 21, 1), read: (s) => s.vuManChu.wtAverageLen, write: (s, v) => { s.vuManChu.wtAverageLen = v; } },
  wtLevel: { label: "Overbought and oversold level", group: "Cipher B", values: range(38, 68, 5), read: (s) => s.vuManChu.obLevel, write: (s, v) => { s.vuManChu.obLevel = v; s.vuManChu.osLevel = -v; } },
  emaPeriod: { label: "Long EMA", group: "EMA", values: range(100, 250, 25), read: (s) => s.emaPeriod, write: (s, v) => { s.emaPeriod = v; } },
  macdFast: { label: "MACD fast", group: "MACD", values: range(8, 16, 2), read: (s) => s.macd.fast, write: (s, v) => { s.macd.fast = v; } },
  macdSlow: { label: "MACD slow", group: "MACD", values: range(20, 38, 3), read: (s) => s.macd.slow, write: (s, v) => { s.macd.slow = v; } },
  asiPeriod: { label: "ASI period", group: "ASI", values: range(6, 20, 2), read: (s) => s.asi.period, write: (s, v) => { s.asi.period = v; } },
  atrPeriod: { label: "ATR period", group: "ATR risk", values: range(8, 22, 2), read: (s) => s.atrPeriod, write: (s, v) => { s.atrPeriod = v; } },
  weightStructure: { label: "Score weight of structure", group: "Score weights", values: range(10, 40, 5), read: (s) => s.scoreWeights.structure, write: (s, v) => setWeight(s, "structure", v) },
  weightMomentum: { label: "Score weight of momentum", group: "Score weights", values: range(5, 35, 5), read: (s) => s.scoreWeights.momentum, write: (s, v) => setWeight(s, "momentum", v) },
} satisfies Record<string, Axis>;
export type AxisKey = keyof typeof AXES;
export type Point = Partial<Record<AxisKey, number>>;
const KEYS = Object.keys(AXES) as AxisKey[];
const axis = (k: AxisKey): Axis => AXES[k];

/** Settings with a point applied. The given settings are never changed. */
export function applyPoint(s: AppSettings, p: Point): AppSettings {
  const out = structuredClone(s);
  for (const k of KEYS) if (p[k] !== undefined) axis(k).write(out, p[k]);
  return out;
}

export const pointKey = (p: Point) => KEYS.filter((k) => p[k] !== undefined).map((k) => `${k}=${p[k]}`).join(" ") || "unchanged";
export const describePoint = (p: Point, s: AppSettings) => KEYS.filter((k) => p[k] !== undefined).map((k) => ({ label: axis(k).label, group: axis(k).group, from: axis(k).read(s), to: p[k] as number }));

/** Null when the point is inside the limits. Stored experiments are read back through this. */
export function pointProblem(p: unknown): string | null {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return "A point must be an object";
  for (const [k, v] of Object.entries(p)) {
    if (!Object.hasOwn(AXES, k)) return `${k} is not a parameter of the optimizer`;
    if (!axis(k as AxisKey).values.includes(v as number)) return `${axis(k as AxisKey).label} cannot be ${String(v)}`;
  }
  return null;
}

/** The version parameters of a point, or null when it changes something a version may not carry. */
export function asVersionParams(p: Point): Params | null {
  const keys = KEYS.filter((k) => p[k] !== undefined);
  if (!keys.length || keys.some((k) => !axis(k).tunable)) return null;
  return Object.fromEntries(keys.map((k) => [axis(k).tunable as TunableKey, p[k]]));
}

const clean = (p: Point, s: AppSettings): Point => Object.fromEntries(Object.entries(p).filter(([k, v]) => axis(k as AxisKey).read(s) !== v));

/** Coarse search: seeded points that change one to three values each, spread over the parameters. */
export function coarse(s: AppSettings, count: number, seed = 7): Point[] {
  const rnd = seeded(seed);
  for (let i = 0; i < 5; i++) rnd();
  const out = new Map<string, Point>();
  let turn = 0;
  for (let tries = 0; out.size < count && tries < count * 50; tries++) {
    const p: Point = {};
    const changes = 1 + Math.floor(rnd() * 3);
    for (let c = 0; c < changes; c++) {
      // The first change goes round all parameters, so none is left out by luck.
      const k = c === 0 ? KEYS[turn++ % KEYS.length] : KEYS[Math.floor(rnd() * KEYS.length)];
      const v = axis(k).values;
      p[k] = v[Math.floor(rnd() * v.length)];
    }
    const q = clean(p, s);
    if (Object.keys(q).length) out.set(pointKey(q), q);
  }
  return [...out.values()];
}

/** The values next to a point, one parameter at a time. The fine search and the stability test both use it. */
export function around(p: Point, s: AppSettings): Point[] {
  const out: Point[] = [];
  for (const k of KEYS) {
    if (p[k] === undefined) continue;
    const { values } = axis(k);
    const at = values.indexOf(p[k]);
    for (const d of [-1, 1]) {
      const v = values[at + d];
      if (v !== undefined) out.push(clean({ ...p, [k]: v }, s));
    }
  }
  return [...new Map(out.filter((q) => Object.keys(q).length).map((q) => [pointKey(q), q])).values()];
}
