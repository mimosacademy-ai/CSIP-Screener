/**
 * One round of learning for one timeframe. Pure: it is given a function that runs configurations and never sees a candle.
 *
 *   1. A pool of configurations that nobody chose for their results: each family of strategies alone, and seeded random points.
 *   2. Walk-forward. For every fold the running rules are diagnosed on the past of that fold only, the diagnosis adds
 *      hypotheses, the best few are refined, and one configuration is chosen, or none. Only then is the next half year read.
 *      A configuration that was thought of in one fold cannot be chosen in an earlier one.
 *   3. The same choice is made once more on everything before the sealed period, and that one configuration is judged on it.
 *
 * Without a clear winner the running rules stay. That is a result, not a failure.
 */
import { type PastWorth, pastWorth } from "./past";
import type { AppSettings } from "@/lib/config";
import { calibrate } from "@/lib/research/stats";
import { type Diagnosis, diagnose, hypotheses } from "./diagnose";
import type { JobResult, Observation } from "./evaluate";
import { around, clean, describe, FAMILIES, type Family, join, type Patch, patchHash, patchKey, scatter } from "./space";
import { addTrade, average, belief, cautious, count, cut, errorOf, mergeTally, rankCorrelation, type Span, summary, type Summary, type Tally, weekFloor } from "./tally";

export type Origin = "FAMILY" | "RANDOM" | "DIAGNOSIS" | "REFINED" | "TRIAL";
export type Plan = { startMs: number; sealMs: number; endMs: number; firstTrainMs: number; foldMs: number; random: number; refine: number; seed: number; costPct: number; base: AppSettings };
export type Evaluate = (patches: Patch[], span: Span, borders: number[], detail: boolean) => Promise<JobResult>;
export type Candidate = { patch: Patch; key: string; origin: Origin; reason: string; /** First fold in which it may be chosen. */ born: number; /** Thought of after looking at candles of the sealed period, so that period cannot prove it. */ late?: boolean };

export type Fold = {
  train: Span; test: Span; compared: number;
  chosen: { key: string; origin: Origin; reason: string } | null; why: string;
  /** Results after the choice, on data that came later. */
  after: { chosen: Summary; running: Summary };
  /** Order of all configurations in training against their order afterwards. Near zero: the past did not say which would do well. */
  carriesOver: number | null;
};
export type Check = { name: string; pass: boolean; detail: string };
export type Verdict = "VALIDATED" | "LOSES_LESS" | "REJECTED" | "INSUFFICIENT" | "KEEP_CURRENT";
export type StudyResult = {
  span: Span; seal: Span; compared: number; origins: Record<Origin, number>;
  diagnosis: Diagnosis; folds: Fold[];
  /** How each strategy did in each market under the running rules, before the sealed period: name, trades, average, standard error. */
  cells: PastCell[];
  /** Whether those averages told later trades apart. */
  past?: PastWorth;
  /** Whether the score may be read as a chance of winning. */
  calibration: Omit<ReturnType<typeof calibrate>, "buckets">;
  families: Array<{ family: Family; searched: Summary }>;
  walkForward: { learned: Summary; running: Summary; ahead: number | null };
  candidate: (Candidate & { hash: string; changes: ReturnType<typeof describe> }) | null;
  verdict: Verdict; reason: string; checks: Check[];
  before: { running: Summary; candidate: Summary | null };
  sealed: { running: Summary; candidate: Summary | null; regimes: Array<{ regime: string; running: Summary; candidate: Summary | null }> } | null;
  runnersUp: Array<{ key: string; hash: string; patch: Patch; origin: Origin; reason: string; searched: Summary; ahead: number | null }>;
};

export type PastCell = [name: string, trades: number, average: number, error: number];
/** Strategy, market and side with the trend, for those with enough trades to say something. */
export function cellsOf(list: Observation[]): PastCell[] {
  const by = new Map<string, Tally>();
  for (const o of list) if (o.r !== null) { const k = `${o.strategy}|${o.regime}|${o.side}`; addTrade(by.get(k) ?? by.set(k, {}).get(k) as Tally, o.at, o.r, o.risk); }
  return [...by].map(([k, t]): PastCell => [k, count(t), Number(average(t).toFixed(4)), Number((errorOf(t) ?? 9).toFixed(4))]).filter((c) => c[1] >= 30).sort((a, b) => b[2] - a[2]);
}

export const FLOOR = { train: 100, sealed: 100 } as const;
const HALF = 0.5;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const signed = (v: number | null) => (v === null ? "no trades" : `${v >= 0 ? "+" : ""}${v.toFixed(3)}R`);

export function foldsOf(p: Pick<Plan, "startMs" | "sealMs" | "firstTrainMs" | "foldMs">): Array<{ train: Span; test: Span }> {
  const out: Array<{ train: Span; test: Span }> = [];
  for (let a = p.startMs + p.firstTrainMs; a + p.foldMs * HALF <= p.sealMs; a += p.foldMs) out.push({ train: { fromMs: p.startMs, toMs: weekFloor(a) }, test: { fromMs: weekFloor(a), toMs: weekFloor(Math.min(a + p.foldMs, p.sealMs)) } });
  return out;
}

/** The best configuration on `span`, or null when none is clearly ahead of the running rules there. */
export function choose(pool: Candidate[], results: JobResult, span: Span, fold: number): { best: Candidate | null; why: string } {
  const running = cut(results.unchanged.tally, span);
  const mid = weekFloor((span.fromMs + span.toMs) / 2);
  const halves = [{ fromMs: span.fromMs, toMs: mid }, { fromMs: mid, toMs: span.toMs }];
  const ranked = pool.filter((c) => c.born <= fold).map((c) => { const t = cut(results[c.key].tally, span); return { c, t, score: count(t) >= FLOOR.train ? cautious(t) : -Infinity }; }).filter((x) => x.score > cautious(running)).sort((a, b) => b.score - a.score);
  for (const x of ranked.slice(0, 5)) {
    if (!halves.every((h) => average(cut(x.t, h)) > average(cut(running, h)))) continue;
    const ahead = belief(x.t, running);
    if (ahead !== null && ahead >= 0.95) return { best: x.c, why: `${signed(average(x.t))} against ${signed(average(running))} for the running rules, ahead in both halves and in ${pct(ahead)} of resampled weeks` };
  }
  return { best: null, why: ranked.length ? "The best ones were not ahead in both halves of the past, or not clearly" : "Nothing did better than the running rules by its average less its uncertainty" };
}

const tallyOf = (list: Observation[]): Tally => { const t: Tally = {}; for (const x of list) if (x.r !== null) addTrade(t, x.at, x.r, x.risk); return t; };

export async function study(p: Plan, evaluate: Evaluate, tell: (text: string) => void = () => undefined, priorLooks = 0, trials: Array<{ patch: Patch; reason: string }> = []): Promise<StudyResult> {
  const { base, costPct } = p;
  const folds = foldsOf(p);
  const past: Span = { fromMs: p.startMs, toMs: weekFloor(p.sealMs) };
  const seal: Span = { fromMs: weekFloor(p.sealMs), toMs: p.endMs };
  const borders = [...folds.map((f) => f.test.fromMs), past.toMs];
  const last = folds.length;
  const pool = new Map<string, Candidate>();
  const results: JobResult = {};
  const add = (patch: Patch, origin: Origin, reason: string, born: number, late = false) => {
    const q = clean(patch, base), key = patchKey(q);
    if (key === "unchanged" || (q.only && !q.only.length)) return;
    const known = pool.get(key);
    // Found by two ways: it may be chosen from the earlier of the two.
    if (!known || born < known.born || (known.late && !late && born === known.born)) pool.set(key, { patch: q, key, origin, reason, born, ...(late ? { late } : {}) });
  };
  const run = async (what: string) => {
    const todo = [...pool.values()].filter((c) => !results[c.key]).map((c) => c.patch);
    if (!todo.length) return;
    tell(`${what}: ${todo.length} configurations`);
    Object.assign(results, await evaluate(todo, past, borders, false));
  };

  tell("The running rules on the past");
  const champion = (await evaluate([{}], past, borders, true)).unchanged;
  results.unchanged = { tally: champion.tally, signals: champion.signals };
  const seen = champion.list ?? [];

  for (const f of Object.keys(FAMILIES) as Family[]) add({ only: [...FAMILIES[f]] }, "FAMILY", `${f} alone`, 0);
  for (const q of scatter(base, p.random, p.seed)) add(q, "RANDOM", "A random point of the search space", 0);
  await run("Families and random points");

  // What each fold could have thought of, from its own past only.
  const spans = [...folds.map((f) => f.train), past];
  spans.forEach((span, k) => {
    const known = seen.filter((o) => o.at < span.toMs && o.exit < span.toMs);
    for (const h of hypotheses(diagnose(known, costPct, base.opportunities.tpR[0]), known.filter((o): o is Observation & { r: number } => o.r !== null))) add(h.patch, "DIAGNOSIS", h.text, k);
  });
  // Ideas of the weekly trials came from the newest candles, so no fold but the last could have had them.
  for (const t of trials) add(t.patch, "TRIAL", t.reason, last, true);
  await run("Hypotheses from the diagnosis");
  spans.forEach((span, k) => {
    const top = [...pool.values()].filter((c) => c.born <= k && results[c.key]).map((c) => ({ c, s: count(cut(results[c.key].tally, span)) >= FLOOR.train ? cautious(cut(results[c.key].tally, span)) : -Infinity })).sort((a, b) => b.s - a.s).slice(0, 4).map((x) => x.c);
    let left = p.refine;
    const next = (patch: Patch, reason: string, late = false) => { if (left-- > 0) add(patch, "REFINED", reason, k, late); };
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) next(join(top[j].patch, top[i].patch), `${top[i].key} together with ${top[j].key}`.slice(0, 300), top[i].late || top[j].late);
    for (const c of top.slice(0, 2)) for (const q of around(c.patch, base).slice(0, 4)) next(q, `One step away from ${c.key}`.slice(0, 300), c.late);
  });
  await run("Refined");

  const all = [...pool.values()];
  const learned: Tally = {}, stayed: Tally = {};
  const reports: Fold[] = folds.map((f, k) => {
    const { best, why } = choose(all, results, f.train, k);
    const mine = cut(results[best?.key ?? "unchanged"].tally, f.test), running = cut(results.unchanged.tally, f.test);
    mergeTally(learned, mine);
    mergeTally(stayed, running);
    const both = all.filter((c) => c.born <= k && count(cut(results[c.key].tally, f.train)) >= FLOOR.train && count(cut(results[c.key].tally, f.test)) >= 30);
    return {
      ...f, compared: all.filter((c) => c.born <= k).length, chosen: best && { key: best.key, origin: best.origin, reason: best.reason }, why, after: { chosen: summary(mine, costPct), running: summary(running, costPct) },
      carriesOver: rankCorrelation(both.map((c) => average(cut(results[c.key].tally, f.train))), both.map((c) => average(cut(results[c.key].tally, f.test)))),
    };
  });
  const walkForward = { learned: summary(learned, costPct), running: summary(stayed, costPct), ahead: reports.some((r) => r.chosen) ? belief(learned, stayed) : null };

  const { best, why } = choose(all, results, past, last);
  const searched = (c: Candidate) => summary(cut(results[c.key].tally, past), costPct);
  const runnersUp = all.map((c) => ({ c, s: count(results[c.key].tally) >= FLOOR.train ? cautious(results[c.key].tally) : -Infinity })).sort((a, b) => b.s - a.s).slice(0, 8)
    .map(({ c }) => ({ key: c.key, hash: patchHash(c.patch), patch: c.patch, origin: c.origin, reason: c.reason, searched: searched(c), ahead: belief(results[c.key].tally, results.unchanged.tally) }));
  const { buckets: _, ...calibration } = calibrate(seen.filter((o): o is Observation & { r: number } => o.r !== null));
  void _;
  const shared = {
    cells: cellsOf(seen), past: pastWorth(seen, folds), calibration,
    span: past, seal, compared: all.length, origins: Object.fromEntries((["FAMILY", "RANDOM", "DIAGNOSIS", "REFINED", "TRIAL"] as const).map((o) => [o, all.filter((c) => c.origin === o).length])) as Record<Origin, number>,
    diagnosis: diagnose(seen, costPct, base.opportunities.tpR[0]), folds: reports, walkForward, runnersUp,
    families: (Object.keys(FAMILIES) as Family[]).flatMap((family) => { const c = pool.get(patchKey(clean({ only: [...FAMILIES[family]] }, base))); return c ? [{ family, searched: searched(c) }] : []; }),
  };
  if (!best) return { ...shared, candidate: null, verdict: "KEEP_CURRENT", reason: `${why}. The sealed period was not opened.`, checks: [], before: { running: summary(results.unchanged.tally, costPct), candidate: null }, sealed: null };

  tell(`Opening the sealed period for one configuration: ${best.key}`);
  // A dozen is enough to see a cliff; one with many exclusions would have a hundred.
  const near = around(best.patch, base).slice(0, 12);
  const final = await evaluate([{}, best.patch, ...near], seal, [], true);
  const [mine, running] = [final[best.key], final.unchanged];
  const judged = judge({ mine: mine.list ?? [], running: running.list ?? [], neighbours: near.map((n) => final[patchKey(n)].tally), walkForward, costPct, priorLooks, late: best.late });
  return {
    ...shared, candidate: { ...best, hash: patchHash(best.patch), changes: describe(best.patch, base) }, ...judged,
    before: { running: summary(results.unchanged.tally, costPct), candidate: searched(best) },
    sealed: {
      running: summary(running.tally, costPct), candidate: summary(mine.tally, costPct),
      regimes: [...new Set((running.list ?? []).map((o) => o.regime))].map((regime) => ({ regime, running: summary(tallyOf((running.list ?? []).filter((o) => o.regime === regime)), costPct), candidate: summary(tallyOf((mine.list ?? []).filter((o) => o.regime === regime)), costPct) })).sort((a, b) => b.running.trades - a.running.trades),
    },
  };
}

type JudgeInput = { mine: Observation[]; running: Observation[]; neighbours: Tally[]; walkForward: StudyResult["walkForward"]; costPct: number; priorLooks: number; late?: boolean };
export function judge(q: JudgeInput): { verdict: Verdict; reason: string; checks: Check[] } {
  const [a, b] = [tallyOf(q.mine), tallyOf(q.running)];
  const [x, y] = [summary(a, q.costPct), summary(b, q.costPct)];
  const need = 1 - 0.05 / (1 + q.priorLooks);
  const above = belief(a), ahead = belief(a, b);
  const good = q.neighbours.filter((n) => count(n) > 0 && average(n) > (y.expectancy ?? 0)).length;
  const byPair = new Map<string, number>();
  for (const o of q.mine) if (o.r !== null) byPair.set(o.symbol, (byPair.get(o.symbol) ?? 0) + o.r);
  const [top] = [...byPair].sort((m, n) => n[1] - m[1])[0] ?? [""];
  const without = average(tallyOf(q.mine.filter((o) => o.symbol !== top)));
  const regimes = [...new Set(q.running.map((o) => o.regime))].map((r) => [q.mine, q.running].map((l) => tallyOf(l.filter((o) => o.regime === r)))).filter(([m, n]) => count(m) >= 30 && count(n) >= 30);
  const better = regimes.filter(([m, n]) => average(m) > average(n)).length;
  const say = (v: number | null) => (v === null ? "too few weeks to tell" : `${pct(v)} of resampled weeks`);
  const checks: Check[] = [
    { name: "Enough trades in the sealed period", pass: x.trades >= FLOOR.sealed, detail: `${x.trades}, ${FLOOR.sealed} needed` },
    { name: "Better than the running rules there", pass: (ahead ?? 0) >= need, detail: `${signed(x.expectancy)} against ${signed(y.expectancy)}, ahead in ${say(ahead)}, ${pct(need)} needed` },
    { name: "Choosing this way helped before", pass: (q.walkForward.ahead ?? 0) >= 0.9, detail: q.walkForward.ahead === null ? "No fold chose anything else" : `${signed(q.walkForward.learned.expectancy)} against ${signed(q.walkForward.running.expectancy)} over the later halves, ahead in ${say(q.walkForward.ahead)}, 90% needed` },
    { name: "Neighbouring settings agree", pass: q.neighbours.length === 0 || good >= (q.neighbours.length * 2) / 3, detail: q.neighbours.length ? `${good} of ${q.neighbours.length} also beat the running rules` : "It has no value to move" },
    { name: "Not one pair", pass: without > (y.expectancy ?? 0), detail: `${signed(without)} without ${top || "any pair"}` },
    { name: "Holds in most markets", pass: regimes.length > 0 && better >= regimes.length / 2, detail: `Better in ${better} of ${regimes.length} kinds of market with enough trades` },
    { name: "Above zero after costs", pass: (above ?? 0) >= need, detail: `Above zero in ${say(above)}, ${pct(need)} needed${q.priorLooks ? ` after ${q.priorLooks} earlier looks at this period` : ""}` },
    { name: "Above zero with costs 50% higher", pass: (x.costs50 ?? -1) > 0, detail: signed(x.costs50) },
    { name: "Above zero in the walk-forward", pass: (q.walkForward.learned.expectancy ?? -1) > 0, detail: signed(q.walkForward.learned.expectancy) },
    // It may still be watched on new candles, which is the only proof left for it.
    ...(q.late ? [{ name: "Thought of before the sealed period", pass: false, detail: "The idea came from candles inside that period, so doing well there proves little" }] : []),
  ];
  const relative = checks.slice(1, 6).every((c) => c.pass);
  const verdict: Verdict = !checks[0].pass ? "INSUFFICIENT" : checks.every((c) => c.pass) ? "VALIDATED" : relative ? "LOSES_LESS" : "REJECTED";
  const failed = checks.filter((c) => !c.pass).map((c) => c.name.toLowerCase());
  const reason = verdict === "VALIDATED" ? "Better than the running rules and above zero after costs on data it was not chosen with"
    : verdict === "LOSES_LESS" ? `Better than the running rules on unseen data, but not proven to make money (${failed.join(", ")})`
    : verdict === "INSUFFICIENT" ? `Only ${x.trades} trades in the sealed period` : `Failed: ${failed.join(", ")}`;
  return { verdict, reason, checks };
}
