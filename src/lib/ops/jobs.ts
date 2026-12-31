/**
 * What each agent does by the clock. Every job reads what is stored, writes down what it saw, and returns the numbers
 * as evidence. None of them changes a rule, a limit or a result, and none of them asks a language model.
 */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentMemory, agentTasks, scanJobs, signalConfigs, signalLedger } from "@/db/schema";
import { type AppSettings, OPPORTUNITY_STRATEGIES, SIGNAL_TIMEFRAMES, type SignalTimeframe } from "@/lib/config";
import { accountState } from "@/lib/engine/paper";
import { strategyRegister } from "@/lib/engine/strategies";
import { roundTripCostPct } from "@/lib/engine/trade";
import { healthNow } from "@/lib/health";
import { marketNow } from "@/lib/intel/market";
import type { CrewId } from "@/lib/intel/orchestrator";
import { compareForward, promotionProblem, runningConfigs } from "@/lib/lab/registry";
import { FRAME_NAME, LAB_RULES, type LabState } from "@/lib/lab/report";
import { baseSettings, patchKey } from "@/lib/lab/space";
import { explainLedger, labState, latestLedger } from "@/lib/lab/sync";
import { counters, coverage } from "@/lib/metrics";
import { priceHubStats } from "@/lib/stream/priceHub";
import { getRegistry } from "@/lib/providers/registry";
import { type NewMemory, remember, settleIdea } from "./memory";
import { prune, type Task } from "./queue";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export type Context = { task: Task; settings: AppSettings; now: number };
export type Job = {
  agent: CrewId; objective: string; priority: number;
  every: "CHECK" | "SUMMARY" | "DAY" | "WEEK";
  run: (c: Context) => Promise<Record<string, unknown>>;
};
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const r3 = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}R`;
const name = (tf: string) => FRAME_NAME[tf as SignalTimeframe] ?? tf;

/* ------------------------------ every quarter of an hour ------------------------------ */

async function check({ task, settings: s, now }: Context) {
  const awake = Math.min(HOUR, now - counters.startedAt);
  const [[scans], [ledger], twice, [failed]] = await Promise.all([
    db.select({ good: sql<number>`count(*) filter (where ${scanJobs.status} in ('COMPLETED', 'PARTIAL_FAILURE'))::int`, failed: sql<number>`count(*) filter (where ${scanJobs.status} = 'FAILED')::int` }).from(scanJobs).where(gte(scanJobs.startedAt, new Date(now - awake))),
    db.select({
      open: sql<number>`count(*)::int`,
      behind: sql<number>`count(*) filter (where read_to < ${now - 6 * HOUR} and tf <> '4h' or read_to < ${now - 13 * HOUR})::int`,
      lost: sql<number>`count(*) filter (where (plan->>'entryExpiresMs')::float8 + (plan->>'maxHoldMs')::float8 + ${2 * DAY} < ${now})::int`,
    }).from(signalLedger).where(isNull(signalLedger.closedAt)),
    // Two on the same chart and side at once would mean that one signal was counted twice.
    db.execute(sql`select count(*)::int as n from (select 1 from signal_ledger where closed_at is null group by symbol, tf, direction, exchange having count(*) > 1) x`),
    db.select({ n: sql<number>`count(*)::int` }).from(agentTasks).where(and(eq(agentTasks.status, "FAILED"), gte(agentTasks.finishedAt, new Date(now - DAY)))),
  ]);
  const double = (twice.rows[0] as { n: number }).n;
  const cover = coverage(scans.good, awake, s.scanIntervalSeconds);
  const bad = (Object.entries(healthNow()) as Array<[string, { status: string; detail: string }]>).filter(([, c]) => c.status !== "OK");
  const problems = [
    // Right after waking one scan more or less says nothing.
    ...(cover.expected >= 4 && cover.finished < cover.expected - 2 ? [`${cover.finished} of ${cover.expected} scans finished in the last hour awake`] : []),
    ...(scans.failed ? [`${scans.failed} scan${scans.failed === 1 ? "" : "s"} failed in the last hour`] : []),
    ...(ledger.lost ? [`${ledger.lost} signals can no longer be followed to their end and are counted as unresolved`] : []),
    ...(double ? [`${double} charts have two open signals on one side`] : []),
    ...bad.map(([k, c]) => `${k}: ${c.detail}`),
  ];
  await remember(problems.map((p): NewMemory => ({ key: `PROBLEM:${utcDay(now)}:${p.replace(/\d+/g, "#").slice(0, 120)}`, kind: "OBSERVATION", agent: "RELIABILITY", taskId: task.id, strategyVersion: s.strategyVersion, subject: "Platform", text: p, dataset: "this server", period: [now - awake, now] })), now);
  return { scans: cover, failedScans: scans.failed, openSignals: ledger.open, behind: ledger.behind, unresolved: ledger.lost, doubled: double, failedTasks: failed.n, memoryMb: Math.round(process.memoryUsage().rss / 1e6), problems };
}

async function data({ settings: s, now }: Context) {
  const [reg, [scan]] = await Promise.all([getRegistry(), db.select().from(scanJobs).where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"])).orderBy(desc(scanJobs.id)).limit(1)]);
  const hub = priceHubStats();
  // Without a finished scan there is nothing to report on; the queue tries again in two minutes.
  if (!scan?.completedAt) throw new Error("No scan has finished yet");
  return {
    exchange: reg.active.id, firstChoice: !reg.failover, charts: scan.successfulTasks, failedCharts: scan.failedTasks, pairs: scan.completedPairs, scanAgeSeconds: Math.round((now - scan.completedAt.getTime()) / 1000),
    late: now - scan.completedAt.getTime() > 3 * s.scanIntervalSeconds * 1000, prices: hub.symbols, stalePrices: hub.staleSymbols, transport: hub.transport, reconnects: hub.reconnects, requests: counters.requests, failedRequests: counters.requestFailures, refused: counters.rateLimited,
  };
}

/* ------------------------------ every hour ------------------------------ */

async function regime({ task, settings: s, now }: Context) {
  const m = marketNow();
  if (!m) throw new Error("No scan has read the market yet");
  await remember(Object.entries(m.btc).map(([tf, b]): NewMemory => ({
    key: `REGIME:${tf}:${b.regime}:${b.sinceMs ?? 0}`, kind: "OBSERVATION", agent: "REGIME", taskId: task.id, tf: tf as SignalTimeframe, strategyVersion: s.strategyVersion, subject: `Bitcoin on ${tf}`,
    text: `${b.regime} for ${b.bars} candles. ${b.evidence.join(". ")}`, dataset: `closed candles of ${m.exchange}`, period: [b.sinceMs ?? now, b.closeMs], results: { confidence: b.confidence, breadth: m.breadth[tf as SignalTimeframe] ?? null },
  })), now);
  return { exchange: m.exchange, readAt: new Date(m.at).toISOString(), btc: Object.fromEntries(Object.entries(m.btc).map(([tf, b]) => [tf, b.regime])), lean: Object.fromEntries(Object.entries(m.breadth).map(([tf, b]) => [tf, b.lean])) };
}

type Sum = { tf: string; strategy: string; n: number; wins: number; r: number; sq: number; dayN: number; dayR: number; daySq: number };
/** Average with its 95% range. Trades of one hour share a market, so the true range is wider; it is used to flag, not to conclude. */
const rangeOf = (n: number, r: number, sq: number) => { const m = r / n; const half = n > 1 ? 1.96 * Math.sqrt(Math.max(0, sq / n - m * m) / (n - 1)) : Infinity; return { average: m, low: m - half, high: m + half }; };
/** Losing signals in a row that a win rate of 40% gives about once in 150 signals. */
const STREAK = 10;

async function performance({ task, settings: s, now }: Context) {
  const day = new Date(now - DAY).toISOString();
  // Signals that ended, by when they ended. Young ones are mostly losers, so only the last day is compared with itself.
  const rows = (await db.execute(sql`select tf, strategy, count(*)::int as n, (count(*) filter (where r > 0))::int as wins, sum(r)::float8 as r, sum(r * r)::float8 as sq,
    (count(*) filter (where closed_at >= ${day}::timestamptz))::int as "dayN", coalesce(sum(r) filter (where closed_at >= ${day}::timestamptz), 0)::float8 as "dayR", coalesce(sum(r * r) filter (where closed_at >= ${day}::timestamptz), 0)::float8 as "daySq"
    from signal_ledger where r is not null group by tf, strategy`)).rows as Sum[];
  const last = (await db.execute(sql`select tf, r from (select tf, r, row_number() over (partition by tf order by closed_at desc, id) as k from signal_ledger where r is not null and closed_at is not null) x where k <= 60 order by tf, k`)).rows as Array<{ tf: string; r: number }>;
  const frames = SIGNAL_TIMEFRAMES.map((tf) => {
    const mine = rows.filter((x) => x.tf === tf), add = (k: "n" | "wins" | "r" | "sq" | "dayN" | "dayR" | "daySq") => mine.reduce((a, x) => a + x[k], 0);
    const list = last.filter((x) => x.tf === tf), won = list.findIndex((x) => x.r > 0);
    return { tf, ended: add("n"), winRate: add("n") ? add("wins") / add("n") : null, ...(add("n") ? rangeOf(add("n"), add("r"), add("sq")) : { average: null, low: null, high: null }), day: { ended: add("dayN"), ...(add("dayN") ? rangeOf(add("dayN"), add("dayR"), add("daySq")) : { average: null, low: null, high: null }) }, losingNow: won < 0 ? list.length : won };
  });
  const seen: NewMemory[] = [];
  const base = { kind: "OBSERVATION" as const, agent: "PERFORMANCE" as const, taskId: task.id, strategyVersion: s.strategyVersion, dataset: "signals recorded by this server" };
  for (const f of frames) {
    if (f.losingNow >= STREAK) seen.push({ ...base, key: `STREAK:${f.tf}:${utcDay(now)}`, tf: f.tf, subject: name(f.tf), text: `The last ${f.losingNow} ${name(f.tf)} signals that ended all lost`, period: [now - DAY, now], results: f });
    if (f.day.ended >= 30 && f.day.high !== null && f.average !== null && f.day.high < f.average) seen.push({ ...base, key: `BADDAY:${f.tf}:${utcDay(now)}`, tf: f.tf, subject: name(f.tf), text: `${name(f.tf)} made ${r3(f.day.average as number)} over ${f.day.ended} signals in a day, clearly under its own average of ${r3(f.average)}`, period: [now - DAY, now], results: f });
  }
  for (const x of rows) {
    const g = rangeOf(x.n, x.r, x.sq);
    if (x.n >= 100 && g.high < 0) seen.push({ ...base, key: `LOSING:${x.tf}:${x.strategy}`, tf: x.tf as SignalTimeframe, subject: `${x.strategy} on ${name(x.tf)}`, text: `${x.strategy} loses on ${name(x.tf)}: ${r3(g.average)} over ${x.n} signals, at best ${r3(g.high)}`, results: g });
  }
  const added = await remember(seen, now);
  return { frames, unusual: seen.map((x) => x.text), newlySeen: added.length };
}

async function exposure({ task, settings: s, now }: Context) {
  const [rows, account] = await Promise.all([
    db.select({ tf: signalLedger.tf, direction: signalLedger.direction, n: sql<number>`count(*)::int` }).from(signalLedger).where(and(isNull(signalLedger.closedAt), sql`status <> 'WAITING_FOR_ENTRY'`, gte(signalLedger.confirmedAt, new Date(now - 30 * DAY)))).groupBy(signalLedger.tf, signalLedger.direction),
    accountState(s),
  ]);
  const long = rows.filter((r) => r.direction === "LONG").reduce((a, r) => a + r.n, 0), all = rows.reduce((a, r) => a + r.n, 0);
  const oneSided = all >= 10 && Math.max(long, all - long) / all >= 0.8;
  const risk = account.open.reduce((a, o) => a + o.riskPct, 0);
  if (oneSided) await remember([{ key: `ONESIDED:${long * 2 > all ? "LONG" : "SHORT"}:${utcDay(now)}`, kind: "OBSERVATION", agent: "RISK", taskId: task.id, strategyVersion: s.strategyVersion, subject: "Open signals", text: `${Math.max(long, all - long)} of ${all} running signals are ${long * 2 > all ? "long" : "short"}. Most coins move together, so taking many of them is close to one large bet`, dataset: "signals recorded by this server", results: { long, short: all - long } }], now);
  return { running: all, long, short: all - long, oneSided, paperPositions: account.open.length, paperRiskPct: Number(risk.toFixed(2)), limits: { positions: s.risk.maxConcurrent, riskPct: s.risk.maxTotalRiskPct }, withinLimits: account.open.length <= s.risk.maxConcurrent && risk <= s.risk.maxTotalRiskPct + 1e-9 };
}

/** Open questions, the costliest first. It is the order in which the lab gets to them. */
export async function openQuestions(limit = 12) {
  const rows = await db.select().from(agentMemory).where(and(eq(agentMemory.kind, "HYPOTHESIS"), inArray(agentMemory.status, ["OPEN", "PROMISING"]))).limit(400);
  const cost = (r: (typeof rows)[number]) => (r.results as { cost?: number } | null)?.cost ?? 0;
  return rows.sort((a, b) => Number(b.status === "PROMISING") - Number(a.status === "PROMISING") || cost(a) - cost(b)).slice(0, limit).map((r) => ({ key: r.key, tf: r.tf, subject: r.subject, text: r.text, status: r.status, cost: cost(r), seen: r.seen }));
}

async function prioritise({ now }: Context) {
  const [open, waiting] = await Promise.all([openQuestions(5), db.select({ status: agentTasks.status, n: sql<number>`count(*)::int` }).from(agentTasks).where(gte(agentTasks.createdAt, new Date(now - DAY))).groupBy(agentTasks.status)]);
  return { next: open.map((o) => `${o.tf ? `${name(o.tf)}: ` : ""}${o.subject}`), tasks: Object.fromEntries(waiting.map((w) => [w.status, w.n])) };
}

/* ------------------------------ every day ------------------------------ */

/** The same cause under the same name every day; a group that holds every trade carries numbers in its name. */
export const ideaKey = (tf: string, f: { cause: string; group: string; share: number }) => `IDEA:${tf}:${f.cause}:${f.share >= 1 ? "ALL" : f.group.replace(/\d+ pairings/, "Pairings")}`.slice(0, 300);

async function investigate({ task, settings: s, now }: Context) {
  await explainLedger(now);
  const reports = (await latestLedger()).filter((r) => (SIGNAL_TIMEFRAMES as readonly string[]).includes(r.tf));
  const list: NewMemory[] = [];
  const base = { taskId: task.id, agent: "INVESTIGATOR" as const, strategyVersion: s.strategyVersion, dataset: "signals recorded by this server" };
  for (const r of reports) {
    const period: [number, number] | null = null;
    for (const f of r.diagnosis.findings) {
      // Which side lost says where the market went. It is written down, but it is not an idea for a rule.
      const idea = f.patch !== null;
      list.push({ ...base, key: idea ? ideaKey(r.tf, f) : `SEEN:${ideaKey(r.tf, f)}`, kind: idea ? "HYPOTHESIS" : "OBSERVATION", tf: r.tf, subject: f.group, text: `${f.hypothesis}. ${f.trades} ${name(r.tf)} signals like this made ${r3(f.average)}${f.share < 1 ? `, the others ${r3(f.rest)}` : ""}.`, period, config: idea ? { patch: f.patch, cause: f.cause } : { cause: f.cause }, results: { trades: f.trades, average: f.average, rest: f.rest, cost: f.cost } });
    }
    // What wins is as much worth knowing as what loses.
    for (const [dimension, groups] of Object.entries(r.diagnosis.groups)) {
      if (!["strategy", "regime", "htf", "timing"].includes(dimension)) continue;
      for (const g of groups) if (g.trades >= 100 && g.low !== null && g.low > 0) list.push({ ...base, key: `WINS:${r.tf}:${dimension}:${g.name}`, kind: "OBSERVATION", tf: r.tf, subject: `${g.name} on ${name(r.tf)}`, text: `Signals with ${dimension} "${g.name}" made ${r3(g.expectancy as number)} over ${g.trades}, at worst ${r3(g.low)}`, period, results: g });
    }
  }
  const added = await remember(list, now);
  return {
    frames: reports.map((r) => ({ tf: r.tf, ended: r.counts.ended, withoutContext: r.counts.withoutContext, average: r.all.average, causes: r.diagnosis.findings.length })),
    ideas: list.filter((x) => x.kind === "HYPOTHESIS").length, newIdeas: added.filter((k) => k.startsWith("IDEA:")).length,
    note: reports.some((r) => r.diagnosis.findings.length) ? null : "Too few ended signals to separate a cause from luck",
  };
}

/** What the lab says about one change, from a trial of its own or from a study whose diagnosis asked the same. */
export function verdictOn(state: LabState, tf: string, patch: unknown): { status: "PROMISING" | "REJECTED"; text: string; results: unknown } | null {
  const key = patchKey(patch as Parameters<typeof patchKey>[0]);
  const trial = state.trials.find((t) => t.tf === tf && t.key === key && t.rules === LAB_RULES);
  if (trial && trial.verdict !== "TOO_FEW") return { status: trial.verdict === "BETTER" ? "PROMISING" : "REJECTED", text: `Tried on the years before: ${trial.reason}.${trial.verdict === "BETTER" && (trial.tried.expectancy ?? 0) < 0 ? " It loses less, but it still loses" : ""}`, results: { tried: trial.tried, running: trial.running, ahead: trial.ahead } };
  const study = state.runs.find((r) => r.tf === tf && r.rules === LAB_RULES && r.result.diagnosis.findings.some((f) => f.patch && patchKey(f.patch) === key));
  if (!study) return null;
  // It was one of the configurations compared there. The study either chose it or found nothing in it.
  const chosen = study.result.candidate?.key === key && ["VALIDATED", "LOSES_LESS"].includes(study.verdict);
  return { status: chosen ? "PROMISING" : "REJECTED", text: chosen ? `Study ${study.id} chose it: ${study.result.reason}` : `Study ${study.id} compared it with the running rules and ${study.result.compared} others and did not choose it`, results: null };
}

async function evolve({ task, settings: s, now }: Context) {
  const state = await labState();
  const open = await db.select().from(agentMemory).where(and(eq(agentMemory.kind, "HYPOTHESIS"), inArray(agentMemory.status, ["OPEN", "PROMISING"])));
  let settled = 0;
  for (const h of open) {
    const v = h.tf ? verdictOn(state, h.tf, (h.config as { patch?: unknown } | null)?.patch ?? {}) : null;
    if (v && v.status !== h.status && await settleIdea(h.key, v.status, v.text, v.results, now)) settled++;
  }
  const added = await remember(state.trials.map((t): NewMemory => ({
    key: `TRIAL:${t.rules}:${t.tf}:${t.key}`.slice(0, 900), kind: "RESULT", agent: "EVOLUTION", taskId: task.id, tf: t.tf, strategyVersion: t.rules, subject: t.group ?? t.key.slice(0, 200), text: `${t.idea}: ${t.reason}`, dataset: "public Binance archive, the 50 most traded pairs of each month", config: { patch: t.patch }, period: [t.fromMs, t.toMs],
    results: { tried: t.tried, running: t.running, ahead: t.ahead }, interpretation: t.verdict === "BETTER" ? "Better than the running rules on years that had no part in the idea" : t.verdict === "TOO_FEW" ? "Too few trades to tell" : "Not better than the running rules",
  })), now);
  return { open: open.length - settled, settled, trials: state.trials.length, newResults: added.length, rules: s.strategyVersion };
}

async function validate({ task, now }: Context) {
  const state = await labState();
  const list = state.history.flatMap((h): NewMemory[] => {
    const run = state.runs.find((r) => r.id === h.id && r.at === h.at);
    const rules = run?.rules ?? LAB_RULES;
    const about = { taskId: task.id, agent: "VALIDATOR" as const, tf: h.tf, strategyVersion: rules, subject: `Study ${h.id}`, dataset: "public Binance archive, the 50 most traded pairs of each month", period: [h.sealFromMs, h.sealToMs] as [number, number], config: run?.result.candidate ? { patch: run.result.candidate.patch } : null };
    return [
      { ...about, key: `STUDY:${h.id}:${h.at}`, kind: "RESULT", text: `${h.compared} configurations compared. ${h.opened ? "The sealed period was opened for one" : "None earned a look at the sealed period"}. ${h.reason}`, results: { compared: h.compared, verdict: h.verdict, checks: run?.result.checks ?? null, candidate: run?.result.sealed?.candidate ?? null, running: run?.result.sealed?.running ?? null }, interpretation: h.reason },
      { ...about, key: `VERDICT:${h.id}:${h.at}`, kind: "DECISION", text: h.config ? `${h.config} is watched beside the running rules on new candles` : `The running rules of ${name(h.tf)} stay`, decision: h.config ? "WATCH" : "KEEP" },
    ];
  });
  const added = await remember(list, now);
  return { studies: state.history.length, sealsOpened: state.history.filter((h) => h.opened).length, passed: state.history.filter((h) => h.config).length, newRecords: added.length };
}

async function strategies({ task, settings: s, now }: Context) {
  const state = await labState();
  const live = (await db.execute(sql`select tf, strategy, count(*)::int as n, sum(r)::float8 as r, sum(r * r)::float8 as sq from signal_ledger where r is not null group by tf, strategy`)).rows as Array<{ tf: string; strategy: string; n: number; r: number; sq: number }>;
  const register = strategyRegister(s.opportunities.strategies);
  const table = SIGNAL_TIMEFRAMES.flatMap((tf) => OPPORTUNITY_STRATEGIES.map((id) => {
    const t = state.trials.find((x) => x.tf === tf && x.kind === "STRATEGY" && x.group === id), l = live.find((x) => x.tf === tf && x.strategy === id);
    return { tf, id, alone: t ? { trades: t.tried.trades, average: t.tried.expectancy, low: t.tried.low, high: t.tried.high } : null, live: l ? { trades: l.n, ...rangeOf(l.n, l.r, l.sq) } : null };
  }));
  // Live and past must tell the same story. Where they do not, something differs between the two that ought to be found.
  const apart = table.filter((x) => x.alone?.low != null && x.alone.high != null && x.live && x.live.trades >= 100 && (x.live.high < x.alone.low || x.live.low > x.alone.high));
  await remember(apart.map((x): NewMemory => ({ key: `APART:${x.tf}:${x.id}`, kind: "OBSERVATION", agent: "RESEARCHER", taskId: task.id, tf: x.tf, strategyVersion: s.strategyVersion, subject: `${x.id} on ${name(x.tf)}`, text: `Live ${r3(x.live?.average as number)} over ${x.live?.trades}, on history ${r3(x.alone?.average as number)} over ${x.alone?.trades}: the ranges do not meet`, dataset: "signals recorded by this server against the public archive", results: x })), now);
  return { strategies: register.length, running: register.filter((r) => r.status === "RUNNING").length, measuredAlone: table.filter((x) => x.alone).length, provenOnHistory: table.filter((x) => (x.alone?.low ?? -1) > 0).length, liveApartFromHistory: apart.map((x) => `${x.id} ${name(x.tf)}`) };
}

/* ------------------------------ every week ------------------------------ */

async function challenge({ task, settings: s, now }: Context) {
  const [state, running, watched] = await Promise.all([labState(), runningConfigs(), db.select().from(signalConfigs).where(eq(signalConfigs.stage, "SHADOW"))]);
  const by = state.shadow?.by ?? {}, week = utcDay(task.periodAt.getTime());
  const rows = watched.map((c) => { const tf = c.tf as SignalTimeframe, f = compareForward(by, c.id, running[tf].id); return { id: c.id, tf, against: running[tf].id, forward: f, problem: promotionProblem(c, f, s.lab, "USER") }; });
  await remember(rows.map((x): NewMemory => ({ key: `CHALLENGE:${x.id}:${week}`, kind: "DECISION", agent: "VALIDATOR", taskId: task.id, tf: x.tf, strategyVersion: LAB_RULES, subject: `${x.id} against ${x.against}`, text: x.problem ? `${x.id} stays a challenger. ${x.problem}` : `${x.id} has shown enough on new candles. It waits for the operator`, dataset: "public Binance archive, candles from after it was found", results: x.forward, decision: x.problem ? "KEEP_WATCHING" : "READY_FOR_APPROVAL" })), now);
  return { champions: Object.fromEntries(SIGNAL_TIMEFRAMES.map((tf) => [name(tf), running[tf].id])), challengers: rows.map((x) => ({ id: x.id, ready: !x.problem, reason: x.problem })), costPct: roundTripCostPct(baseSettings("1h")) };
}

async function weekly({ task, settings: s, now }: Context) {
  const from = task.periodAt.getTime() - 7 * DAY, to = task.periodAt.getTime();
  const between = (col: typeof agentMemory.createdAt | typeof agentTasks.finishedAt) => and(gte(col, new Date(from)), sql`${col} < ${new Date(to).toISOString()}::timestamptz`);
  const [memory, tasks, results] = await Promise.all([
    db.select({ kind: agentMemory.kind, n: sql<number>`count(*)::int` }).from(agentMemory).where(between(agentMemory.createdAt)).groupBy(agentMemory.kind),
    db.select({ status: agentTasks.status, n: sql<number>`count(*)::int` }).from(agentTasks).where(between(agentTasks.finishedAt)).groupBy(agentTasks.status),
    db.execute(sql`select tf, count(*)::int as n, sum(r)::float8 as r from signal_ledger where r is not null and closed_at >= ${new Date(from).toISOString()}::timestamptz and closed_at < ${new Date(to).toISOString()}::timestamptz group by tf order by tf`),
  ]);
  const m = Object.fromEntries(memory.map((x) => [x.kind, x.n])), t = Object.fromEntries(tasks.map((x) => [x.status, x.n]));
  const frames = results.rows as Array<{ tf: string; n: number; r: number }>;
  const text = [
    frames.length ? `Signals that ended: ${frames.map((f) => `${name(f.tf)} ${f.n} at ${r3(f.r / f.n)}`).join(", ")}` : "No signal ended",
    `${m.HYPOTHESIS ?? 0} new ideas, ${m.RESULT ?? 0} test results and ${m.DECISION ?? 0} decisions`, `${t.DONE ?? 0} tasks done, ${t.FAILED ?? 0} failed, ${t.REPLACED ?? 0} missed while the server slept`,
  ].join(". ");
  await remember([{ key: `WEEK:${utcDay(from)}`, kind: "RESULT", agent: "CHIEF", taskId: task.id, strategyVersion: s.strategyVersion, subject: `Week of ${utcDay(from)}`, text, dataset: "signals and tasks recorded by this server", period: [from, to], results: { frames, memory: m, tasks: t } }], now);
  await prune(now);
  return { week: utcDay(from), text };
}

/** Most urgent first where several are due at once. */
export const JOBS = {
  CHECK: { agent: "RELIABILITY", objective: "Check scans, freshness and unfinished signals", priority: 1, every: "CHECK", run: check },
  DATA: { agent: "DATA", objective: "Check candles, prices and the exchange in use", priority: 2, every: "CHECK", run: data },
  REGIME: { agent: "REGIME", objective: "Write down the state of the market", priority: 3, every: "SUMMARY", run: regime },
  EXPOSURE: { agent: "RISK", objective: "Compare open signals with the limits", priority: 3, every: "SUMMARY", run: exposure },
  PERFORMANCE: { agent: "PERFORMANCE", objective: "Count results and look for the unusual", priority: 4, every: "SUMMARY", run: performance },
  INVESTIGATE: { agent: "INVESTIGATOR", objective: "Find what losing and winning signals share", priority: 5, every: "DAY", run: investigate },
  EVOLVE: { agent: "EVOLUTION", objective: "Match ideas with the tests that were made", priority: 6, every: "DAY", run: evolve },
  VALIDATE: { agent: "VALIDATOR", objective: "Record studies and their verdicts", priority: 6, every: "DAY", run: validate },
  STRATEGIES: { agent: "RESEARCHER", objective: "Compare each strategy live with its history", priority: 7, every: "DAY", run: strategies },
  CHALLENGE: { agent: "VALIDATOR", objective: "Compare challengers with the running rules", priority: 8, every: "WEEK", run: challenge },
  PRIORITISE: { agent: "CHIEF", objective: "Put open questions in order", priority: 9, every: "SUMMARY", run: prioritise },
  WEEKLY: { agent: "CHIEF", objective: "Write the summary of the week", priority: 9, every: "WEEK", run: weekly },
} as const satisfies Record<string, Job>;
export type JobId = keyof typeof JOBS;
