/**
 * Tests a candidate version against the running one on the same real candles. Pure
 * judging lives in `judgeHistory` and `judgeForward`; the rest loads data and stores results.
 */
import { and, asc, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { improvementProposals, instruments, strategyVersions, validationRuns } from "@/db/schema";
import { type AppSettings, type Timeframe, TF_MS } from "@/lib/config";
import { getHistoricalCandles } from "@/lib/engine/candles";
import { HTF_CONTEXT } from "@/lib/engine/confluence";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { replay, type ReplayTrade } from "@/lib/engine/replay";
import { log } from "@/lib/health";
import type { Candle } from "@/lib/providers/types";
import { seeded } from "./patterns";
import { forwardGateChecks, loadForwardGateEvidence, type ForwardGateEvidence } from "./forwardGate";
import { checkParams, promote, readParam, TUNABLE, type Params, type TunableKey, withVersion } from "./versions";

export type Stats = { trades: number; avgR: number; profitFactor: number | null; maxDrawdownR: number; winRate: number | null };

export function statsOf(trades: ReplayTrade[]): Stats {
  const list = [...trades].sort((a, b) => a.exitMs - b.exitMs);
  let equity = 0, peak = 0, dd = 0, up = 0, down = 0;
  for (const t of list) {
    equity += t.r;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, peak - equity);
    if (t.r > 0) up += t.r;
    else down -= t.r;
  }
  return { trades: list.length, avgR: list.length ? equity / list.length : 0, profitFactor: down > 0 ? up / down : null, maxDrawdownR: dd, winRate: list.length ? (list.filter((t) => t.r > 0).length / list.length) * 100 : null };
}

export type Check = { name: string; pass: boolean; detail: string };
export type HistoryResult = {
  baseline: { train: Stats; test: Stats }; candidate: { train: Stats; test: Stats };
  /** Share of weekly resamples in which the candidate beats the running version out of sample. */
  better: number | null;
  walkForward: Array<{ fromMs: number; toMs: number; chosen: "BASELINE" | "CANDIDATE"; result: Stats; baseline: Stats }>;
  neighbours: Array<{ label: string; test: Stats }>;
  stressed: Stats;
  checks: Check[];
};

const WEEK = 7 * TF_MS["1d"];
const between = (t: ReplayTrade[], a: number, b: number) => t.filter((x) => x.signalMs >= a && x.signalMs < b);
const f = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(3)}R`;

/** Whole weeks are drawn together, because trades of one week share one market. */
export function chanceBetter(candidate: ReplayTrade[], baseline: ReplayTrade[], rounds = 2000): number | null {
  const week = (t: ReplayTrade) => Math.floor(t.signalMs / WEEK);
  const weeks = [...new Set([...candidate, ...baseline].map(week))];
  if (weeks.length < 3 || !candidate.length || !baseline.length) return null;
  const sums = (list: ReplayTrade[]) => weeks.map((w) => list.filter((t) => week(t) === w)).map((l) => [l.reduce((a, t) => a + t.r, 0), l.length]);
  const [c, b] = [sums(candidate), sums(baseline)];
  const rnd = seeded();
  let wins = 0;
  for (let k = 0; k < rounds; k++) {
    let cr = 0, cn = 0, br = 0, bn = 0;
    for (let i = 0; i < weeks.length; i++) {
      const j = Math.floor(rnd() * weeks.length);
      cr += c[j][0]; cn += c[j][1]; br += b[j][0]; bn += b[j][1];
    }
    if (cn && bn && cr / cn > br / bn) wins++;
  }
  return wins / rounds;
}

export function judgeHistory(runs: { baseline: ReplayTrade[]; candidate: ReplayTrade[]; neighbours: Array<{ label: string; trades: ReplayTrade[] }>; stressed: ReplayTrade[] }, fromMs: number, toMs: number, minOosTrades: number): HistoryResult {
  const cut = fromMs + (toMs - fromMs) * 0.7;
  const halves = (t: ReplayTrade[]) => ({ train: statsOf(between(t, fromMs, cut)), test: statsOf(between(t, cut, toMs + 1)) });
  const [baseline, candidate] = [halves(runs.baseline), halves(runs.candidate)];
  // Walk-forward: in each fold use whichever version did better before it, then score it on the fold.
  const fold = (toMs - fromMs) / 5;
  const walkForward = [1, 2, 3, 4].map((k) => {
    const [a, b] = [fromMs + k * fold, k === 4 ? toMs + 1 : fromMs + (k + 1) * fold];
    const chosen = statsOf(between(runs.candidate, fromMs, a)).avgR > statsOf(between(runs.baseline, fromMs, a)).avgR ? ("CANDIDATE" as const) : ("BASELINE" as const);
    return { fromMs: Math.round(a), toMs: Math.round(b), chosen, result: statsOf(between(chosen === "CANDIDATE" ? runs.candidate : runs.baseline, a, b)), baseline: statsOf(between(runs.baseline, a, b)) };
  });
  const totals = (key: "result" | "baseline") => walkForward.reduce((a, w) => a + w[key].avgR * w[key].trades, 0);
  const better = chanceBetter(between(runs.candidate, cut, toMs + 1), between(runs.baseline, cut, toMs + 1));
  const neighbours = runs.neighbours.map((n) => ({ label: n.label, test: halves(n.trades).test }));
  const stressed = halves(runs.stressed).test;
  const picked = walkForward.filter((w) => w.chosen === "CANDIDATE").length;
  const checks: Check[] = [
    { name: "Backtest", pass: candidate.train.avgR > baseline.train.avgR, detail: `${f(candidate.train.avgR)} per trade against ${f(baseline.train.avgR)} in the first 70%` },
    { name: "Enough unseen trades", pass: candidate.test.trades >= minOosTrades, detail: `${candidate.test.trades} in the last 30%, ${minOosTrades} needed` },
    { name: "Out of sample", pass: candidate.test.avgR > 0 && candidate.test.avgR > baseline.test.avgR, detail: `${f(candidate.test.avgR)} per trade against ${f(baseline.test.avgR)}; it must also be above zero` },
    { name: "Unlikely to be luck", pass: (better ?? 0) >= 0.9, detail: better === null ? "Too few weeks to tell" : `Better in ${(better * 100).toFixed(0)}% of resampled weeks, 90% needed` },
    { name: "Walk-forward", pass: picked >= 2 && totals("result") > totals("baseline"), detail: `Chosen in ${picked} of 4 periods, ${f(totals("result"))} in total against ${f(totals("baseline"))}` },
    { name: "Neighbouring values", pass: neighbours.length > 0 && neighbours.every((n) => n.test.avgR > baseline.test.avgR), detail: neighbours.map((n) => `${n.label}: ${f(n.test.avgR)}`).join(", ") || "None could be tested" },
    { name: "Costs 50% higher", pass: stressed.avgR > 0, detail: `${f(stressed.avgR)} per trade` },
    { name: "Largest fall", pass: candidate.test.maxDrawdownR <= Math.max(baseline.test.maxDrawdownR * 1.25, 3), detail: `${candidate.test.maxDrawdownR.toFixed(1)}R against ${baseline.test.maxDrawdownR.toFixed(1)}R` },
  ];
  return { baseline, candidate, better, walkForward, neighbours, stressed, checks };
}

export type ForwardResult = {
  sinceMs: number;
  baseline: { trades: number; averageR: number | null };
  candidate: { trades: number; averageR: number | null; incompleteCosts: number };
  checks: Check[];
};
const paperStats = (rows: ForwardGateEvidence["candidate"]) => {
  const complete = rows.filter((row) => row.costComplete);
  return {
    trades: complete.length,
    averageR: complete.length ? complete.reduce((sum, row) => sum + row.r, 0) / complete.length : null,
    incompleteCosts: rows.length - complete.length,
  };
};
/** Forward validation reads stored paper trades; it never replays candles into evidence. */
export function judgeForward(evidence: ForwardGateEvidence): ForwardResult {
  const baseline = paperStats(evidence.baseline);
  const candidate = paperStats(evidence.candidate);
  return { sinceMs: evidence.sinceMs, baseline, candidate, checks: forwardGateChecks(evidence) };
}

/** The parameter values one step away from the candidate's own changes. */
export function neighbourParams(params: Params, base: AppSettings): Array<{ label: string; params: Params }> {
  return (Object.keys(params) as TunableKey[])
    .filter((k) => params[k] !== readParam(base, k))
    .flatMap((k) =>
      [-1, 1].map((d) => Number(((params[k] as number) + d * TUNABLE[k].step).toFixed(4)))
        .filter((v) => v >= TUNABLE[k].min && v <= TUNABLE[k].max && v !== readParam(base, k))
        .map((v) => ({ label: `${TUNABLE[k].label} ${v}`, params: { ...params, [k]: v } })),
    );
}

type Loaded = { symbol: string; candles: Candle[]; htf: Partial<Record<Timeframe, Candle[]>> };
const breathe = () => new Promise((r) => setTimeout(r, 20)); // lets scans and requests run between replays

async function load(symbols: string[], tf: Timeframe, fromMs: number, toMs: number, warmup: number, tick: () => Promise<void>): Promise<Loaded[]> {
  const out: Loaded[] = [];
  for (const symbol of symbols) {
    try {
      const get = (t: Timeframe) => getHistoricalCandles(symbol, t, Math.ceil((toMs - fromMs) / TF_MS[t]) + warmup, toMs);
      const [candles, ...higher] = await Promise.all([get(tf), ...HTF_CONTEXT[tf].map(get)]);
      if (candles.length > warmup) out.push({ symbol, candles, htf: Object.fromEntries(HTF_CONTEXT[tf].map((t, i) => [t, higher[i]])) });
    } catch (err) {
      log("warn", "validation-data", { symbol, error: (err as Error).message });
    }
    await tick();
  }
  return out;
}

const PAIRS = 15;
/** Four-hour candles give few trades, so they need years where the others need months. */
const DAYS: Record<Timeframe, number> = { "5m": 90, "15m": 90, "1h": 90, "4h": 900, "1d": 900 };
const g = globalThis as typeof globalThis & { __validating?: string | null };
export const validating = () => g.__validating ?? null;

async function versionSettings(id: string): Promise<{ settings: AppSettings; params: Params; createdAt: Date; stage: string }> {
  const [row] = await db.select().from(strategyVersions).where(eq(strategyVersions.id, id));
  if (!row) throw new Error(`Unknown version ${id}`);
  const { params, error } = checkParams(row.params);
  if (error) throw new Error(error);
  // The running version's own changes are removed first, so versions never leak into each other.
  const { applyPresetToSettings, loadActivePreset } = await import("@/lib/engine/presets");
  const { getSettings } = await import("@/lib/settings");
  const plain = applyPresetToSettings(await loadActivePreset(), await getSettings());
  return { settings: withVersion(plain, id, params), params, createdAt: row.createdAt, stage: row.stage };
}

/** A forward run reads paper evidence only. It cannot manufacture evidence by replay. */
async function startForwardValidation(
  versionId: string,
  proposal: typeof improvementProposals.$inferSelect,
  candidate: { params: Params },
): Promise<{ runId: number; done: Promise<void> }> {
  if (g.__validating) throw new Error(`${g.__validating} is being tested. Wait for it to finish.`);
  const toMs = Date.now();
  g.__validating = versionId;
  let run: { id: number };
  try {
    [run] = await db.insert(validationRuns).values({
      versionId, baselineId: proposal.baselineId, kind: "FORWARD", status: "RUNNING",
      params: { fromMs: proposal.createdAt.getTime(), toMs, candidate: candidate.params },
    }).returning({ id: validationRuns.id });
  } catch (err) {
    g.__validating = null;
    throw err;
  }
  const work = async () => {
    try {
      const evidence = await loadForwardGateEvidence(versionId, proposal.baselineId, Date.now());
      const result = judgeForward(evidence);
      const passed = result.checks.every((check) => check.pass);
      await db.update(validationRuns).set({
        status: "COMPLETE", progress: 100,
        result: { ...result, elapsedDays: evidence.elapsedDays },
        passed, finishedAt: new Date(),
      }).where(eq(validationRuns.id, run.id));
      if (passed) await promote(versionId, "PAPER_VALIDATED", "SYSTEM", `Passed the locked forward paper gate in run ${run.id}`);
    } catch (err) {
      log("error", "validation-failed", { versionId, error: (err as Error).message });
      await db.update(validationRuns).set({ status: "FAILED", error: (err as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(validationRuns.id, run.id));
    } finally {
      g.__validating = null;
    }
  };
  return { runId: run.id, done: work() };
}

/** Starts the tests in the background. Only one runs at a time. */
export async function startValidation(versionId: string, kind: "HISTORY" | "FORWARD"): Promise<{ runId: number; done: Promise<void> }> {
  if (g.__validating) throw new Error(`${g.__validating} is being tested. Wait for it to finish.`);
  const [proposal] = await db.select().from(improvementProposals).where(eq(improvementProposals.versionId, versionId));
  if (!proposal) throw new Error("Only a proposed version can be tested");
  const candidate = await versionSettings(versionId);
  const need = kind === "HISTORY" ? "PROPOSED" : "BACKTESTED";
  if (candidate.stage !== need) throw new Error(`This test is for versions in ${need}; ${versionId} is ${candidate.stage}`);
  if (kind === "FORWARD") return startForwardValidation(versionId, proposal, candidate);

  const running = await getEffectiveSettings();
  const base = await versionSettings(running.strategyVersion);
  // A version is tested on a timeframe that gives signals.
  const tf = running.signalTimeframes.includes(running.preferredTimeframe) ? running.preferredTimeframe : running.signalTimeframes[0];
  const toMs = Date.now();
  const fromMs = toMs - DAYS[tf] * TF_MS["1d"];
  const symbols = (await db.select({ symbol: instruments.symbol }).from(instruments).where(lt(instruments.rank, 9999)).orderBy(asc(instruments.rank)).limit(PAIRS)).map((r) => r.symbol);
  if (!symbols.length) throw new Error("No pairs yet. Wait for the first scan.");
  g.__validating = versionId;
  let run: { id: number };
  try {
    [run] = await db.insert(validationRuns).values({
      versionId, baselineId: base.settings.strategyVersion, kind, status: "RUNNING",
      params: { symbols, tf, fromMs, toMs, candidate: candidate.params, baseline: base.params },
    }).returning({ id: validationRuns.id });
  } catch (err) {
    g.__validating = null;
    throw err;
  }

  const work = async () => {
    const near = neighbourParams(candidate.params, base.settings);
    const variants: Array<{ key: string; settings: AppSettings }> = [
      { key: "baseline", settings: base.settings },
      { key: "candidate", settings: candidate.settings },
      ...near.map((n) => ({ key: n.label, settings: withVersion(base.settings, versionId, { ...base.params, ...n.params }) })),
      { key: "stressed", settings: { ...candidate.settings, feeRatePct: candidate.settings.feeRatePct * 1.5, slippagePct: candidate.settings.slippagePct * 1.5, fundingReservePct: candidate.settings.fundingReservePct * 1.5 } },
    ];
    const total = symbols.length * variants.length;
    let step = 0;
    const tick = async () => {
      step++;
      await db.update(validationRuns).set({ progress: Math.min(99, Math.round((step / total) * 100)) }).where(eq(validationRuns.id, run.id));
      await breathe();
    };
    try {
      const data = await load(symbols, tf, fromMs, toMs, running.confluence.emaWarmupBars + 40, tick);
      if (!data.length) throw new Error("No history could be loaded");
      const trades = new Map<string, ReplayTrade[]>(variants.map((v) => [v.key, []]));
      for (const d of data) {
        for (const v of variants) {
          trades.get(v.key)!.push(...replay({ ...d, tf, settings: v.settings, fromMs, noChance: true }).trades);
          await tick();
        }
      }
      const of = (k: string) => trades.get(k)!;
      const result = judgeHistory({
        baseline: of("baseline"), candidate: of("candidate"),
        neighbours: near.map((n) => ({ label: n.label, trades: of(n.label) })),
        stressed: of("stressed"),
      }, fromMs, toMs, running.learning.minOosTrades);
      const passed = result.checks.every((c) => c.pass);
      await db.update(validationRuns).set({ status: "COMPLETE", progress: 100, result: { ...result, pairs: data.map((d) => d.symbol) }, passed, finishedAt: new Date() }).where(eq(validationRuns.id, run.id));
      if (passed) await promote(versionId, "BACKTESTED", "SYSTEM", `Passed every historical check in run ${run.id}`);
    } catch (err) {
      log("error", "validation-failed", { versionId, error: (err as Error).message });
      await db.update(validationRuns).set({ status: "FAILED", error: (err as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(validationRuns.id, run.id));
    } finally {
      g.__validating = null;
    }
  };
  return { runId: run.id, done: work() };
}

/** Tests cut off by a restart are closed instead of looking busy for ever. */
export async function closeInterrupted(): Promise<void> {
  if (g.__validating) return;
  await db.update(validationRuns).set({ status: "FAILED", error: "Interrupted by a server restart.", finishedAt: new Date() }).where(and(eq(validationRuns.status, "RUNNING")));
}
