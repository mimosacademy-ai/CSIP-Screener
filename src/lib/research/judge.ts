/** Decides what a finished search has shown. Pure. It can refuse a result; it can never publish one. */
import { compareWithChance, type ChanceDraws } from "@/lib/engine/chance";
import type { Check } from "@/lib/learning/validate";
import { atCost, beats, believe, metrics, monteCarlo, type Metrics, type T } from "./stats";
import { requiredBelief, type Split, within } from "./split";

export const FLOOR = { train: 100, validation: 40, final: 100 } as const;

/** Average over its standard error. It ranks a good average on many trades above a better one on a few. */
export function strength(list: T[]): number {
  const n = list.length;
  if (n < 2) return -Infinity;
  const m = list.reduce((a, t) => a + t.r, 0) / n;
  const sd = Math.sqrt(list.reduce((a, t) => a + (t.r - m) ** 2, 0) / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : -Infinity;
}

export type Ranked = { key: string; train: Metrics; validation: Metrics; strength: number };

/** Orders candidates by the training part only. */
export function rank(runs: Map<string, T[]>, split: Split, costPct: number): Ranked[] {
  return [...runs]
    .map(([key, trades]) => {
      const train = within(trades, split.train);
      return { key, train: metrics(train, costPct), validation: metrics(within(trades, split.validation), costPct), strength: train.length >= FLOOR.train ? strength(train) : -Infinity };
    })
    .sort((a, b) => b.strength - a.strength);
}

export type Choice = { key: string | null; reason: string };
/** One candidate, chosen on the training part and confirmed on the next. Without one the final part stays closed. */
export function choose(ranked: Ranked[]): Choice {
  const [best] = ranked;
  if (!best || best.strength === -Infinity) return { key: null, reason: `No candidate has ${FLOOR.train} trades in the training part` };
  const say = `${best.key} was best in training at ${sign(best.train.expectancy)}R per trade`;
  if (best.train.expectancy <= 0) return { key: null, reason: `${say}, which is still a loss` };
  if (best.validation.trades < FLOOR.validation) return { key: null, reason: `${say}, but has only ${best.validation.trades} trades in the validation part` };
  if (best.validation.expectancy <= 0) return { key: null, reason: `${say} and made ${sign(best.validation.expectancy)}R in validation` };
  return { key: best.key, reason: `${say} and made ${sign(best.validation.expectancy)}R in validation` };
}
const sign = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(3)}`;

export type Verdict = "CANDIDATE" | "INSUFFICIENT" | "REJECTED";
export type Judgement = {
  verdict: Verdict; checks: Check[]; looks: number;
  parts: { train: Metrics; validation: Metrics; final: Metrics }; baseline: Metrics;
  belief: ReturnType<typeof believe>; monteCarlo: ReturnType<typeof monteCarlo>;
  costs: Array<{ times: number; expectancy: number }>; regimes: Array<{ regime: string; trades: number; expectancy: number }>;
};

export type JudgeInput = {
  trades: T[]; baseline: T[]; split: Split; costPct: number;
  /** How many candidates were compared before this one was chosen. */
  looks: number;
  /** Random entry times over the final part. */
  chance: ChanceDraws | null;
  /** The candidate with one value moved by a step. Empty when it has none to move. */
  neighbours: T[][];
};

export function judge(q: JudgeInput): Judgement {
  const part = (p: keyof Split) => within(q.trades, q.split[p]);
  const last = part("final");
  const base = within(q.baseline, q.split.final);
  const parts = { train: metrics(part("train"), q.costPct), validation: metrics(part("validation"), q.costPct), final: metrics(last, q.costPct) };
  const belief = believe(last);
  const need = requiredBelief(q.looks);
  const ahead = beats(last, base);
  const luck = compareWithChance(parts.final.expectancy, q.chance);
  const near = q.neighbours.map((n) => metrics(within(n, q.split.validation), q.costPct)).filter((m) => m.trades > 0);
  const good = near.filter((m) => m.expectancy > 0).length;
  const costs = [1, 1.5, 2].map((times) => ({ times, expectancy: metrics(atCost(last, q.costPct, q.costPct * times), q.costPct * times).expectancy }));
  const pairs = new Map<string, number>();
  for (const t of last) pairs.set(t.symbol, (pairs.get(t.symbol) ?? 0) + t.r);
  const [top, topR] = [...pairs].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const without = parts.final.totalR - topR;
  const checks: Check[] = [
    { name: "Enough final trades", pass: last.length >= FLOOR.final, detail: `${last.length}, ${FLOOR.final} needed` },
    { name: "Above zero in every part", pass: Object.values(parts).every((m) => m.expectancy > 0), detail: `${sign(parts.train.expectancy)}, ${sign(parts.validation.expectancy)} and ${sign(parts.final.expectancy)}R per trade` },
    { name: "Unlikely to be luck", pass: (belief?.above ?? 0) >= need, detail: belief ? `Above zero in ${(belief.above * 100).toFixed(1)}% of resampled weeks, ${(need * 100).toFixed(1)}% needed after ${q.looks} comparisons` : "Too few weeks to tell" },
    { name: "Better than the running rules", pass: (ahead ?? 0) >= 0.9, detail: ahead === null ? "Cannot be compared" : `Ahead in ${(ahead * 100).toFixed(0)}% of resampled weeks, 90% needed` },
    { name: "Better than random entries", pass: luck !== null && luck.asGood <= 0.05, detail: luck ? `${(luck.asGood * 100).toFixed(0)}% of random timings did as well, 5% allowed` : "Not compared" },
    { name: "Neighbouring values", pass: near.length === 0 ? q.neighbours.length === 0 : good >= (near.length * 2) / 3, detail: near.length ? `${good} of ${near.length} stay above zero in validation` : "It has no values to move" },
    { name: "Costs 50% higher", pass: costs[1].expectancy > 0, detail: `${sign(costs[1].expectancy)}R per trade` },
    { name: "Not one pair", pass: last.length > 0 && without > 0, detail: last.length ? `${sign(without)}R in total without ${top}` : "No trades" },
  ];
  const regimes = [...new Set(q.trades.map((t) => t.regime))].map((regime) => {
    const m = metrics(q.trades.filter((t) => t.regime === regime), q.costPct);
    return { regime, trades: m.trades, expectancy: m.expectancy };
  }).sort((a, b) => b.trades - a.trades);
  // Too few trades is no proof either way, unless they already lose clearly.
  const verdict: Verdict = checks.every((c) => c.pass) ? "CANDIDATE" : !checks[0].pass && (belief?.high ?? 1) > 0 ? "INSUFFICIENT" : "REJECTED";
  return { verdict, checks, looks: q.looks, parts, baseline: metrics(base, q.costPct), belief, monteCarlo: monteCarlo(last), costs, regimes };
}
