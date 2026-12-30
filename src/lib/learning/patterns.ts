/** What closed trades have in common, and the change each pattern suggests testing. Pure. */
import type { Snapshot } from "@/lib/agents/types";
import { type Params, readParam, TUNABLE, type TunableKey } from "./versions";
import type { AppSettings } from "@/lib/config";

/** Conditions are known at the entry; outcomes only afterwards. They need different proof. */
export const PATTERNS = {
  LOW_SCORE: { kind: "CONDITION", label: "Score below 80" },
  LATE_ENTRY: { kind: "CONDITION", label: "Entry more than 1.5 ATR from EMA20" },
  COUNTERTREND: { kind: "CONDITION", label: "Against the 1D trend" },
  LOW_VOLUME: { kind: "CONDITION", label: "Volume below its average" },
  RANGING: { kind: "CONDITION", label: "Ranging market" },
  VOLATILE: { kind: "CONDITION", label: "Disorderly volatility" },
  WIDE_STOP: { kind: "CONDITION", label: "Stop wider than 2 ATR" },
  TIGHT_STOP: { kind: "OUTCOME", label: "Stopped out with a stop under 1.2 ATR" },
  NO_FOLLOW_THROUGH: { kind: "OUTCOME", label: "Stopped out before moving 0.3R our way" },
  GAVE_BACK: { kind: "OUTCOME", label: "Kept less than half of a move of 1.5R or more" },
  TIME_EXIT: { kind: "OUTCOME", label: "Closed by the time limit" },
  NOT_FILLED: { kind: "OUTCOME", label: "Price never came to the entry zone" },
} as const;
export type Pattern = keyof typeof PATTERNS;

export type Result = { filled: boolean; status: string; r: number | null; mfe: number; mae: number };

export function patternsOf(snap: Snapshot, res: Result): Pattern[] {
  const out: Pattern[] = [];
  const f = snap.frames[snap.tf];
  const sign = snap.direction === "LONG" ? 1 : -1;
  if (snap.setup.score < 80) out.push("LOW_SCORE");
  if (Math.abs(f?.features.stretchAtr ?? 0) > 1.5) out.push("LATE_ENTRY");
  if (sign * (snap.frames["1d"]?.emaSide ?? 0) < 0) out.push("COUNTERTREND");
  if ((f?.features.relVolume ?? 1) < 1) out.push("LOW_VOLUME");
  if (f?.regime === "RANGING") out.push("RANGING");
  if (f?.regime === "VOLATILE") out.push("VOLATILE");
  if ((snap.setup.stopAtr ?? 0) > 2) out.push("WIDE_STOP");
  if (!res.filled) return [...out, "NOT_FILLED"];
  if (res.status === "STOP_LOSS_HIT" && (snap.setup.stopAtr ?? 9) < 1.2) out.push("TIGHT_STOP");
  if (res.status === "STOP_LOSS_HIT" && res.mfe < 0.3) out.push("NO_FOLLOW_THROUGH");
  if (res.mfe >= 1.5 && (res.r ?? 0) < res.mfe / 2) out.push("GAVE_BACK");
  if (res.status === "CLOSED_TIME") out.push("TIME_EXIT");
  return out;
}

export type ReviewedTrade = { filled: boolean; r: number | null; patterns: string[] };
export type PatternStat = { pattern: Pattern; label: string; kind: "CONDITION" | "OUTCOME"; count: number; share: number; avgR: number | null; avgROthers: number | null; worse: number | null };

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** Fixed-seed generator, so the same trades always give the same figure. */
export function seeded(seed = 7) {
  let x = seed;
  return () => (x = (x * 48271) % 2147483647) / 2147483647;
}

/** Share of resamples in which group `a` averages below group `b`. */
export function chanceLower(a: number[], b: number[], rounds = 2000): number | null {
  if (a.length < 5 || b.length < 5) return null;
  const rnd = seeded();
  const draw = (v: number[]) => { let s = 0; for (let i = 0; i < v.length; i++) s += v[Math.floor(rnd() * v.length)]; return s / v.length; };
  let n = 0;
  for (let k = 0; k < rounds; k++) if (draw(a) < draw(b)) n++;
  return n / rounds;
}

export function patternStats(trades: ReviewedTrade[]): PatternStat[] {
  const closed = trades.filter((t) => t.filled && t.r !== null);
  return (Object.keys(PATTERNS) as Pattern[])
    .map((pattern) => {
      const { kind, label } = PATTERNS[pattern];
      const pool = pattern === "NOT_FILLED" ? trades : closed;
      const has = pool.filter((t) => t.patterns.includes(pattern));
      const [a, b] = [closed.filter((t) => t.patterns.includes(pattern)), closed.filter((t) => !t.patterns.includes(pattern))].map((l) => l.map((t) => t.r as number));
      return { pattern, label, kind, count: has.length, share: pool.length ? has.length / pool.length : 0, avgR: mean(a), avgROthers: mean(b), worse: kind === "CONDITION" ? chanceLower(a, b) : null };
    })
    .filter((p) => p.count > 0)
    .sort((x, y) => y.count - x.count);
}

type Idea = { key: TunableKey; steps: number; hypothesis: string; benefit: string; cost: string };
/** Patterns without an entry are reported but no parameter addresses them yet. */
const IDEAS: Partial<Record<Pattern, Idea>> = {
  LOW_SCORE: { key: "minScore", steps: 2, hypothesis: "Setups that score below 80 lose more than the rest, so leaving them out raises the average result.", benefit: "Fewer weak trades", cost: "Fewer signals, and the score may not separate good from bad on new data" },
  WIDE_STOP: { key: "maxStopAtrMultiple", steps: -1, hypothesis: "Setups with a wide stop come too long after the sweep, so a tighter limit removes late trades.", benefit: "Trades closer to the level that proves them wrong", cost: "Fewer signals in fast markets" },
  LATE_ENTRY: { key: "smcWindowBars", steps: -1, hypothesis: "Entries far from EMA20 chase the move, so acting on fresher SMC signals gives better prices.", benefit: "Earlier entries", cost: "Less time for the other conditions to line up, so fewer signals" },
  TIGHT_STOP: { key: "slAtrBuffer", steps: 1, hypothesis: "Stops this close sit inside normal noise, so more room survives it.", benefit: "Fewer stops hit by noise", cost: "Targets move further away and winners take longer" },
  NO_FOLLOW_THROUGH: { key: "vmcWindowBars", steps: -2, hypothesis: "Old momentum triggers no longer carry the trade, so requiring a fresher one avoids immediate losers.", benefit: "Momentum still present at the entry", cost: "Fewer signals" },
  GAVE_BACK: { key: "trailAtr", steps: -1, hypothesis: "The trailing stop is too loose for these moves, so a closer one keeps more profit.", benefit: "Keeps more of each move", cost: "Large trends are cut short" },
  TIME_EXIT: { key: "maxHoldBars", steps: -2, hypothesis: "Trades that run to the time limit go nowhere, so closing them sooner frees the place.", benefit: "Places free up sooner", cost: "Slow winners are closed early" },
  NOT_FILLED: { key: "entryToleranceAtr", steps: 1, hypothesis: "Price often leaves without returning to the zone, so a slightly wider one catches more of the moves.", benefit: "More setups are filled", cost: "Worse average entry price" },
};

/** What each pattern suggests testing, in words. */
export const IDEA_OF = Object.fromEntries(Object.entries(IDEAS).map(([k, v]) => [k, `${TUNABLE[v.key].label} ${v.steps > 0 ? "higher" : "lower"}: ${v.hypothesis}`])) as Partial<Record<Pattern, string>>;

/** Shares above which an outcome counts as recurring. */
const RECURRING: Partial<Record<Pattern, number>> = { NOT_FILLED: 0.6, TIGHT_STOP: 0.3, NO_FOLLOW_THROUGH: 0.35, GAVE_BACK: 0.3, TIME_EXIT: 0.4 };

export type Suggestion = { pattern: Pattern; params: Params; hypothesis: string; affected: string; benefit: string; cost: string; change: { label: string; from: number; to: number }; stat: PatternStat };

/** One change at most, for the strongest pattern. Never from fewer closed trades than `minTrades`. */
export function suggest(trades: ReviewedTrade[], s: AppSettings, minTrades: number, tried: (p: Params) => boolean): Suggestion | null {
  if (trades.filter((t) => t.filled && t.r !== null).length < minTrades) return null;
  const strong = patternStats(trades).filter((p) => (p.kind === "CONDITION" ? p.count >= 8 && (p.worse ?? 0) >= 0.9 : p.count >= 8 && p.share >= (RECURRING[p.pattern] ?? 1)));
  for (const stat of strong.sort((a, b) => (b.worse ?? b.share) - (a.worse ?? a.share))) {
    const idea = IDEAS[stat.pattern];
    if (!idea) continue;
    const spec = TUNABLE[idea.key];
    const from = readParam(s, idea.key);
    const to = Number(Math.max(spec.min, Math.min(spec.max, from + idea.steps * spec.step)).toFixed(4));
    if (to === from || tried({ [idea.key]: to })) continue;
    return { pattern: stat.pattern, params: { [idea.key]: to }, hypothesis: idea.hypothesis, affected: spec.affected, benefit: idea.benefit, cost: idea.cost, change: { label: spec.label, from, to }, stat };
  }
  return null;
}
