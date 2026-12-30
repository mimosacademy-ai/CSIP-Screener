/**
 * Does a market regime need its own settings? For every regime the best variant is chosen on the training part
 * and has to beat the running rules again, in the same regime, on the validation part. The answer may be no.
 */
import type { MarketRegime } from "@/lib/intel/regime";
import { strength } from "./judge";
import { requiredBelief, type Split, within } from "./split";
import { beats, metrics, type T } from "./stats";

export const REGIME_FLOOR = { train: 60, validation: 25 } as const;
export type RegimeFinding = {
  regime: MarketRegime;
  running: { trades: number; expectancy: number | null };
  best: { key: string; train: number; trades: number; expectancy: number } | null;
  /** PROFILE: worth a shadow test in this regime. SAME: nothing beat the running rules. TOO_FEW: cannot be said. */
  answer: "PROFILE" | "SAME" | "TOO_FEW"; note: string;
};
const f = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(3)}R`;

export function regimeProfiles(runs: Map<string, T[]>, baseKey: string, split: Split, costPct: number): RegimeFinding[] {
  const base = runs.get(baseKey) ?? [];
  const others = [...runs].filter(([k]) => k !== baseKey);
  const regimes = [...new Set([...runs.values()].flatMap((l) => l.map((t) => t.regime)))];
  return regimes.map((regime): RegimeFinding => {
    const only = (list: T[], p: keyof Split) => within(list, split[p]).filter((t) => t.regime === regime);
    const mine = metrics([...only(base, "train"), ...only(base, "validation")], costPct);
    const running = { trades: mine.trades, expectancy: mine.trades ? mine.expectancy : null };
    const ranked = others.map(([key, list]) => ({ key, list, train: only(list, "train") })).filter((x) => x.train.length >= REGIME_FLOOR.train).sort((a, b) => strength(b.train) - strength(a.train));
    const [top] = ranked;
    if (!top) return { regime, running, best: null, answer: "TOO_FEW", note: `No variant has ${REGIME_FLOOR.train} training trades in this regime` };
    const check = only(top.list, "validation");
    const m = metrics(check, costPct);
    const best = { key: top.key, train: metrics(top.train, costPct).expectancy, trades: m.trades, expectancy: m.expectancy };
    if (m.trades < REGIME_FLOOR.validation) return { regime, running, best, answer: "TOO_FEW", note: `${m.trades} validation trades, ${REGIME_FLOOR.validation} needed` };
    const baseCheck = only(base, "validation");
    const need = requiredBelief(ranked.length);
    const ahead = baseCheck.length >= REGIME_FLOOR.validation ? beats(check, baseCheck) : null;
    const good = best.train > 0 && best.expectancy > 0 && (ahead ?? 0) >= need;
    return {
      regime, running, best, answer: good ? "PROFILE" : ahead === null && best.expectancy > 0 ? "TOO_FEW" : "SAME",
      note: best.train <= 0 ? `The best of ${ranked.length} still lost ${f(best.train)} in training` : best.expectancy <= 0 ? `${f(best.train)} in training turned into ${f(best.expectancy)}` : ahead === null ? "The running rules have too few trades here to compare with" : `Ahead of the running rules in ${(ahead * 100).toFixed(0)}% of resampled weeks, ${(need * 100).toFixed(1)}% needed after ${ranked.length} comparisons`,
    };
  }).sort((a, b) => b.running.trades - a.running.trades);
}
