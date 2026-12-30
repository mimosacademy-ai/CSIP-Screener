/**
 * Why signals lose. Pure: finished signals in, findings out. Every finding is one group of signals against all the
 * others, tested by whole weeks, and names the change that would remove it. That change is only a hypothesis; the
 * study (study.ts) has to show on later data that it helps.
 */
import { type OpportunityStrategy, OPPORTUNITY_STRATEGIES } from "@/lib/config";
import type { Observation } from "./evaluate";
import { familyOf, type Patch } from "./space";
import { addTrade, average, belief, cautious, count, summary, type Summary, type Tally } from "./tally";

export type Trade = Pick<Observation, "symbol" | "long" | "at" | "exit" | "status" | "tpHit" | "mfe" | "mae" | "hold" | "strategy" | "regime" | "side" | "grade" | "score" | "risk" | "costShare" | "stretch" | "atrRank"> & { r: number; /** Null where it was not recorded. */ stopAtr: number | null; htf: number | null; structure: number | null; momentum: number | null };

export const CAUSES = ["COSTS", "WRONG_DIRECTION", "COUNTER_TREND", "LATE_ENTRY", "EARLY_ENTRY", "WEAK_MOMENTUM", "TOO_PERMISSIVE", "HIGHER_TIMEFRAME", "WEAK_STRUCTURE", "STOP_TOO_NEAR", "STOP_TOO_FAR", "PROFIT_GIVEN_BACK", "TARGET_TOO_FAR", "LOW_VOLATILITY", "HIGH_VOLATILITY", "FALSE_BREAKOUT", "WEAK_STRATEGY", "REGIME_MISMATCH", "ONE_SIDE"] as const;
export type Cause = (typeof CAUSES)[number];
export type Finding = {
  cause: Cause; group: string; trades: number; share: number; average: number; rest: number;
  /** Share of resampled weeks in which the group did worse than the others. */
  belief: number;
  /** R this group cost in total. */
  cost: number;
  hypothesis: string; patch: Patch | null;
};
export type Group = { name: string } & Summary;
/** How trades moved, whatever made them start. */
export type Anatomy = {
  /** Share that reached the first target. With a target as far as the stop, chance alone gives half. */
  reachedFirst: number; firstTarget: number;
  /** Losers that were never more than 0.3R ahead, and losers that had been at least 0.8R ahead. */
  neverRight: number; nearlyThere: number;
  /** Trades that reached the first target and then came back to the entry. */
  gaveBack: number;
  /** Average best move of a trade in R, and what was kept of it. */
  bestMove: number; kept: number;
  /** Average loss that is costs alone. */
  costs: number; gross: number;
  neverFilled: number;
};
export type Diagnosis = {
  signals: number; total: Summary; anatomy: Anatomy | null; findings: Finding[]; groups: Record<string, Group[]>;
  /** The one strategy with the best cautious average in each market, when it has enough trades. */
  suited: Array<{ regime: string; strategy: string | null; trades: number; average: number | null; low: number | null }>;
};

/** Fewer trades than this say nothing about a group. */
export const MIN_GROUP = 60;
const SURE = 0.95;

const tallyOf = (list: Trade[]): Tally => { const t: Tally = {}; for (const x of list) addTrade(t, x.at, x.r, x.risk); return t; };
const bucket = (v: number | null, limits: number[], names: string[]) => (v === null ? "Not known" : names[limits.findIndex((l) => v < l) === -1 ? limits.length : limits.findIndex((l) => v < l)]);

const DIMENSIONS: Record<string, (t: Trade) => string> = {
  strategy: (t) => t.strategy,
  family: (t) => familyOf(t.strategy) ?? t.strategy,
  regime: (t) => t.regime,
  trend: (t) => t.side,
  side: (t) => (t.long ? "LONG" : "SHORT"),
  grade: (t) => t.grade,
  score: (t) => bucket(t.score, [60, 70, 80, 90], ["55–59", "60–69", "70–79", "80–89", "90–100"]),
  volatility: (t) => bucket(t.atrRank, [0.2, 0.5, 0.8, 0.95], ["Quietest fifth", "Below the middle", "Above the middle", "High", "Highest twentieth"]),
  timing: (t) => bucket(t.stretch, [0, 1, 2, 3], ["Behind the EMA", "0–1 ATR", "1–2 ATR", "2–3 ATR", "Over 3 ATR"]),
  stop: (t) => bucket(t.stopAtr, [1.75, 2.5, 3.5], ["Under 1.75 ATR", "1.75–2.5 ATR", "2.5–3.5 ATR", "Over 3.5 ATR"]),
  costs: (t) => bucket(t.costShare, [0.04, 0.06, 0.08], ["Under 4%", "4–6%", "6–8%", "Over 8%"]),
  htf: (t) => bucket(t.htf, [0.3, 0.6, 0.9], ["Against", "Mixed", "Mostly for", "All for"]),
  structure: (t) => bucket(t.structure, [0.3, 0.6], ["Against", "Mixed", "For"]),
  momentum: (t) => bucket(t.momentum, [0.4, 0.7], ["Weak", "Mixed", "Strong"]),
  duration: (t) => bucket(t.hold, [4, 16, 48], ["Under 4 candles", "4–15 candles", "16–47 candles", "48 candles or more"]),
  outcome: (t) => t.status,
};

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
const share = (list: Trade[], f: (t: Trade) => boolean) => (list.length ? list.filter(f).length / list.length : 0);

type Suspect = { cause: Cause; group: string; in: (t: Trade) => boolean; patch: Patch | null; hypothesis: string };
/** What the brief lists as possible causes, each as a group that can be counted and a change that would take it away. */
const SUSPECTS: Suspect[] = [
  { cause: "COUNTER_TREND", group: "Against the trend of the market", in: (t) => t.side === "AGAINST", patch: { skip: ["*|*|AGAINST"] }, hypothesis: "Start nothing against the trend" },
  { cause: "LATE_ENTRY", group: "More than 2 ATR from the fast EMA", in: (t) => t.stretch !== null && t.stretch >= 2, patch: { set: { notBeyond: 2 } }, hypothesis: "Refuse an entry more than 2 ATR from the fast EMA" },
  { cause: "LATE_ENTRY", group: "More than 1 ATR from the fast EMA", in: (t) => t.stretch !== null && t.stretch >= 1, patch: { set: { notBeyond: 1 } }, hypothesis: "Refuse an entry more than 1 ATR from the fast EMA" },
  { cause: "EARLY_ENTRY", group: "Still behind the fast EMA", in: (t) => t.stretch !== null && t.stretch < 0, patch: { set: { notBefore: 0 } }, hypothesis: "Wait until price has closed beyond the fast EMA" },
  { cause: "EARLY_ENTRY", group: "Less than 1 ATR beyond the fast EMA", in: (t) => t.stretch !== null && t.stretch < 1, patch: { set: { notBefore: 1 } }, hypothesis: "Wait until price has closed at least 1 ATR beyond the fast EMA" },
  { cause: "WEAK_MOMENTUM", group: "Momentum below 0.4", in: (t) => t.momentum !== null && t.momentum < 0.4, patch: { set: { needMomentum: 0.4 } }, hypothesis: "Ask for momentum of at least 0.4" },
  { cause: "TOO_PERMISSIVE", group: "Score under 70", in: (t) => t.score < 70, patch: { set: { minScore: 70 } }, hypothesis: "Show nothing with a score under 70" },
  { cause: "TOO_PERMISSIVE", group: "Score under 80", in: (t) => t.score < 80, patch: { set: { minScore: 80 } }, hypothesis: "Show nothing with a score under 80" },
  { cause: "HIGHER_TIMEFRAME", group: "Higher timeframes agree by less than 0.6", in: (t) => t.htf !== null && t.htf < 0.6, patch: { set: { needHtf: 0.6 } }, hypothesis: "Ask the higher timeframes to agree by 0.6" },
  { cause: "WEAK_STRUCTURE", group: "Structure below 0.4", in: (t) => t.structure !== null && t.structure < 0.4, patch: { set: { needStructure: 0.4 } }, hypothesis: "Ask structure to agree by 0.4" },
  { cause: "STOP_TOO_NEAR", group: "Stop under 2 ATR", in: (t) => t.stopAtr !== null && t.stopAtr < 2, patch: { set: { minStop: 2.5 } }, hypothesis: "Keep the stop at least 2.5 ATR away" },
  { cause: "STOP_TOO_FAR", group: "Stop over 4 ATR", in: (t) => t.stopAtr !== null && t.stopAtr > 4, patch: { set: { maxStop: 4 } }, hypothesis: "Refuse a stop further than 4 ATR" },
  { cause: "COSTS", group: "Costs over 6% of the risk", in: (t) => t.costShare > 0.06, patch: { set: { costShare: 0.06 } }, hypothesis: "Widen the stop until costs are at most 6% of the risk" },
  { cause: "LOW_VOLATILITY", group: "Quiet market", in: (t) => t.regime === "LOW_VOLATILITY", patch: { skip: ["*|LOW_VOLATILITY|*"] }, hypothesis: "Start nothing in a quiet market" },
  { cause: "HIGH_VOLATILITY", group: "Very volatile market", in: (t) => t.regime === "HIGH_VOLATILITY", patch: { skip: ["*|HIGH_VOLATILITY|*"] }, hypothesis: "Start nothing in a very volatile market" },
  { cause: "REGIME_MISMATCH", group: "Market without a clear state", in: (t) => t.regime === "UNCERTAIN", patch: { skip: ["*|UNCERTAIN|*"] }, hypothesis: "Start nothing while the market has no clear state" },
  { cause: "REGIME_MISMATCH", group: "Market that moves sideways", in: (t) => t.regime === "RANGING", patch: { skip: ["*|RANGING|*"] }, hypothesis: "Start nothing in a sideways market" },
  { cause: "FALSE_BREAKOUT", group: "Breakouts outside a strong trend", in: (t) => ["BREAKOUT", "VOLATILITY"].includes(t.strategy) && !t.regime.startsWith("STRONG"), patch: { skip: ["WEAK_BULL", "WEAK_BEAR", "RANGING", "LOW_VOLATILITY", "UNCERTAIN"].flatMap((r) => [`BREAKOUT|${r}|*`, `VOLATILITY|${r}|*`]) }, hypothesis: "Take breakouts only in a strong trend or high volatility" },
  // Measured, never turned into a rule: which side wins follows where the whole market went in that period.
  { cause: "ONE_SIDE", group: "Longs", in: (t) => t.long, patch: null, hypothesis: "Not a rule: it says where the market went, not what works" },
  { cause: "ONE_SIDE", group: "Shorts", in: (t) => !t.long, patch: null, hypothesis: "Not a rule: it says where the market went, not what works" },
];

export function anatomyOf(trades: Trade[], signals: number, costPct: number, firstTarget = 1): Anatomy | null {
  if (!trades.length) return null;
  const lost = trades.filter((t) => t.r <= 0), first = trades.filter((t) => t.tpHit >= 1);
  const costs = mean(trades.map((t) => costPct / t.risk));
  return {
    reachedFirst: first.length / trades.length, firstTarget, neverRight: share(lost, (t) => t.mfe < 0.3), nearlyThere: share(lost, (t) => t.tpHit === 0 && t.mfe >= 0.8 * firstTarget),
    gaveBack: share(first, (t) => t.status === "CLOSED_BE"), bestMove: mean(trades.map((t) => t.mfe)), kept: mean(trades.map((t) => t.r)), costs, gross: mean(trades.map((t) => t.r)) + costs, neverFilled: signals ? 1 - trades.length / signals : 0,
  };
}

/** Pairings of a strategy and a market that clearly lost, and those that did not clearly make money. */
export function cellRules(trades: Trade[]): { lose: string[]; unproven: string[] } {
  const cells = new Map<string, Trade[]>();
  for (const t of trades) { const k = `${t.strategy}|${t.regime}|${t.side}`; (cells.get(k) ?? cells.set(k, []).get(k))?.push(t); }
  const lose: string[] = [], unproven: string[] = [];
  // A loop, because four years of M15 are more numbers than a call takes as arguments.
  let from = Infinity, to = -Infinity;
  for (const t of trades) { from = Math.min(from, t.at); to = Math.max(to, t.at); }
  const step = (to + 1 - from) / 3;
  for (const [k, list] of cells) {
    const t = tallyOf(list);
    const thirds = [0, 1, 2].map((i) => list.filter((x) => x.at >= from + i * step && x.at < from + (i + 1) * step)).filter((x) => x.length >= 10).map((x) => mean(x.map((y) => y.r)));
    const under = belief(t);
    if (list.length >= MIN_GROUP && under !== null && under <= 1 - SURE && thirds.filter((m) => m < 0).length >= 2) lose.push(k);
    if (!(list.length >= MIN_GROUP && cautious(t) > 0 && thirds.filter((m) => m > 0).length >= 2)) unproven.push(k);
  }
  return { lose: lose.sort(), unproven: unproven.sort() };
}

export function diagnose(all: Array<Omit<Trade, "r"> & { r: number | null }>, costPct: number, firstTarget = 1): Diagnosis {
  const trades = all.filter((t): t is Trade => t.r !== null);
  const whole = tallyOf(trades);
  const groups: Diagnosis["groups"] = {};
  for (const [name, of] of Object.entries(DIMENSIONS)) {
    const by = new Map<string, Trade[]>();
    for (const t of trades) { const k = of(t); (by.get(k) ?? by.set(k, []).get(k))?.push(t); }
    groups[name] = [...by].map(([k, list]) => ({ name: k, ...summary(tallyOf(list), costPct) })).sort((a, b) => b.trades - a.trades);
  }
  const findings: Finding[] = [];
  const look = (s: Suspect) => {
    const mine = trades.filter(s.in);
    if (mine.length < MIN_GROUP || trades.length - mine.length < MIN_GROUP || mine.length < 0.02 * trades.length) return;
    const [a, b] = [tallyOf(mine), tallyOf(trades.filter((t) => !s.in(t)))];
    const worse = belief(b, a);
    if (worse === null || worse < SURE || average(a) >= 0) return;
    findings.push({ cause: s.cause, group: s.group, trades: mine.length, share: mine.length / trades.length, average: average(a), rest: average(b), belief: worse, cost: mine.reduce((x, t) => x + t.r, 0), hypothesis: s.hypothesis, patch: s.patch });
  };
  for (const s of SUSPECTS) look(s);
  const used = [...new Set(trades.map((t) => t.strategy))].filter((s) => OPPORTUNITY_STRATEGIES.includes(s as OpportunityStrategy)) as OpportunityStrategy[];
  for (const s of used) look({ cause: "WEAK_STRATEGY", group: s, in: (t) => t.strategy === s, patch: { skip: [`${s}|*|*`] }, hypothesis: `Do not let ${s} start a signal` });
  const { lose } = trades.length ? cellRules(trades) : { lose: [] as string[] };
  if (lose.length) {
    const mine = trades.filter((t) => lose.includes(`${t.strategy}|${t.regime}|${t.side}`)), rest = trades.filter((t) => !mine.includes(t));
    findings.push({ cause: "REGIME_MISMATCH", group: `${lose.length} pairings of a strategy and a market`, trades: mine.length, share: mine.length / trades.length, average: mean(mine.map((t) => t.r)), rest: mean(rest.map((t) => t.r)), belief: SURE, cost: mine.reduce((x, t) => x + t.r, 0), hypothesis: "Keep each strategy out of the markets in which it lost", patch: { skip: lose } });
  }
  const anatomy = anatomyOf(trades, all.length, costPct, firstTarget);
  if (anatomy && trades.length >= MIN_GROUP) {
    const total = average(whole);
    const add = (cause: Cause, group: string, hypothesis: string, patch: Patch | null) => findings.push({ cause, group, trades: trades.length, share: 1, average: total, rest: total, belief: 1, cost: total * trades.length, hypothesis, patch });
    if (total < 0 && anatomy.costs > Math.max(0, anatomy.gross)) add("COSTS", `Costs take ${anatomy.costs.toFixed(3)}R of every trade; before them it makes ${anatomy.gross >= 0 ? "+" : ""}${anatomy.gross.toFixed(3)}R`, "Take fewer trades with more room, so that costs weigh less", { set: { minStop: 3 } });
    // Only for a target as far as the stop does chance give one half.
    if (total < 0 && firstTarget === 1 && anatomy.reachedFirst <= 0.52) add("WRONG_DIRECTION", `The first target is reached in ${(anatomy.reachedFirst * 100).toFixed(1)}% of trades; a coin would reach it in about half`, "The entries say little about direction, so no exit rule can repair them alone", null);
    if (anatomy.gaveBack >= 0.4) add("PROFIT_GIVEN_BACK", `${Math.round(anatomy.gaveBack * 100)}% of the trades that reached the first target came back to the entry`, "Trail the rest closer", { set: { trail: 2 } });
    if (anatomy.nearlyThere >= 0.15) add("TARGET_TOO_FAR", `${Math.round(anatomy.nearlyThere * 100)}% of the losers had come within a fifth of the first target`, "Put the first target nearer", { set: { target: 0.6 } });
  }
  const regimes = [...new Set(trades.map((t) => t.regime))];
  const suited = regimes.map((regime) => {
    const best = used.map((s) => ({ s, t: tallyOf(trades.filter((t) => t.regime === regime && t.strategy === s)) })).filter((x) => count(x.t) >= MIN_GROUP).map((x) => ({ ...x, c: cautious(x.t) })).sort((a, b) => b.c - a.c)[0];
    if (!best) return { regime, strategy: null, trades: 0, average: null, low: null };
    return { regime, strategy: best.c > 0 ? best.s : null, trades: count(best.t), average: average(best.t), low: summary(best.t, costPct).low };
  });
  return { signals: all.length, total: summary(whole, costPct), anatomy, findings: findings.sort((a, b) => a.cost - b.cost), groups, suited };
}

/** The changes a diagnosis asks for, each once. */
export function hypotheses(d: Diagnosis, trades: Trade[]): Array<{ cause: Cause; text: string; patch: Patch }> {
  const out: Array<{ cause: Cause; text: string; patch: Patch }> = d.findings.flatMap((f) => (f.patch ? [{ cause: f.cause, text: `${f.group}: ${f.average.toFixed(3)}R against ${f.rest.toFixed(3)}R. ${f.hypothesis}`, patch: f.patch }] : []));
  const { unproven } = cellRules(trades);
  const cells = new Set(trades.map((t) => `${t.strategy}|${t.regime}|${t.side}`)).size;
  if (unproven.length && unproven.length < cells) out.push({ cause: "REGIME_MISMATCH", text: `Only ${cells - unproven.length} of ${cells} pairings of a strategy and a market made money so far. Allow only those`, patch: { skip: unproven } });
  return out;
}
