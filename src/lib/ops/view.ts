/** What the agents page and the research page show. An agent counts as active only when something it did is stored or is running now. */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentEvents, agentMemory, agentTasks, researchExperiments, riskDecisions, scanJobs, signalLedger } from "@/db/schema";
import { agentActivity } from "@/lib/agents/panel";
import { spentToday } from "@/lib/agents/claude";
import { sharedAnswer } from "@/lib/answers";
import { log } from "@/lib/health";
import { CREW, type CrewId, crewOf, orchestra, ROUTES, serverLoad } from "@/lib/intel/orchestrator";
import { getSettings } from "@/lib/settings";
import { nextPeriod } from "./clock";
import { type Job, JOBS, type JobId, openQuestions } from "./jobs";
import { QUEUE } from "./queue";

const DAY = 86_400_000;
export type AgentState = "WORKING" | "READY" | "RETRYING" | "ERROR" | "NOT_RUN";

async function read() {
  const now = Date.now(), since = new Date(now - DAY);
  const [settings, last, counts, queue, events, [scan], [found], [risk], [lab], spent] = await Promise.all([
    getSettings(),
    db.selectDistinctOn([agentTasks.job], { job: agentTasks.job, agent: agentTasks.agent, status: agentTasks.status, error: agentTasks.error, finishedAt: agentTasks.finishedAt, durationMs: agentTasks.durationMs, result: agentTasks.result, attempts: agentTasks.attempts })
      .from(agentTasks).where(inArray(agentTasks.status, ["DONE", "FAILED"])).orderBy(agentTasks.job, desc(agentTasks.finishedAt)),
    db.select({ agent: agentTasks.agent, status: agentTasks.status, n: sql<number>`count(*)::int`, ms: sql<number | null>`avg(${agentTasks.durationMs})::int` }).from(agentTasks).where(gte(agentTasks.createdAt, since)).groupBy(agentTasks.agent, agentTasks.status),
    db.select({ job: agentTasks.job, agent: agentTasks.agent, objective: agentTasks.objective, status: agentTasks.status, attempts: agentTasks.attempts, nextAt: agentTasks.nextAt, startedAt: agentTasks.startedAt, error: agentTasks.error }).from(agentTasks).where(inArray(agentTasks.status, ["QUEUED", "RUNNING"])).orderBy(agentTasks.priority, agentTasks.nextAt).limit(20),
    db.select().from(agentEvents).orderBy(desc(agentEvents.id)).limit(40),
    // The scanner, the ledger and the risk check keep their own records; those are the evidence for the three agents that work on every candle.
    db.select({ at: scanJobs.completedAt, done: scanJobs.successfulTasks, failed: scanJobs.failedTasks, pairs: scanJobs.completedPairs, ms: scanJobs.durationMs, n: sql<number>`(select count(*)::int from scan_jobs where completed_at >= ${since.toISOString()}::timestamptz)` }).from(scanJobs).where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"])).orderBy(desc(scanJobs.id)).limit(1),
    db.select({ at: sql<string | null>`max(${signalLedger.recordedAt})`, n: sql<number>`(count(*) filter (where ${signalLedger.recordedAt} >= ${since.toISOString()}::timestamptz))::int` }).from(signalLedger),
    db.select({ at: sql<string | null>`max(${riskDecisions.createdAt})`, n: sql<number>`(count(*) filter (where ${riskDecisions.createdAt} >= ${since.toISOString()}::timestamptz))::int`, vetoed: sql<number>`(count(*) filter (where not ${riskDecisions.allowed} and ${riskDecisions.createdAt} >= ${since.toISOString()}::timestamptz))::int` }).from(riskDecisions),
    db.select({ n: sql<number>`count(*)::int` }).from(researchExperiments).where(inArray(researchExperiments.status, ["QUEUED", "RUNNING"])),
    spentToday(),
  ]);
  const run = orchestra();
  const time = (v: string | Date | null | undefined) => (v ? new Date(v).getTime() : null);
  /** Work that comes with every candle. */
  const constant: Partial<Record<CrewId, { at: number | null; text: string }>> = {
    DATA: { at: time(scan?.at), text: scan ? `Read ${scan.done} charts of ${scan.pairs} pairs${scan.failed ? `, ${scan.failed} failed` : ""}` : "" },
    TECHNICAL: { at: time(scan?.at), text: scan ? `Read the indicators of ${scan.done} charts` : "" },
    SIGNALS: { at: time(found?.at), text: `${found?.n ?? 0} signals written down in 24 hours` },
    RISK: { at: time(risk?.at), text: `${risk?.n ?? 0} setups checked in 24 hours, ${risk?.vetoed ?? 0} refused` },
  };
  const agents = (Object.keys(CREW) as CrewId[]).map((id) => {
    const c = CREW[id], own = run.runs[id], panel = c.panel.map((p) => agentActivity(p));
    const jobs = (Object.entries(JOBS) as Array<[JobId, Job]>).filter(([, j]) => j.agent === id).map(([job, j]) => {
      const l = last.find((x) => x.job === job);
      return { job, objective: j.objective, every: j.every, nextAt: nextPeriod(j.every, settings.operations, now), last: l ? { at: time(l.finishedAt), status: l.status, error: l.error, durationMs: l.durationMs, result: l.result } : null };
    });
    const mine = counts.filter((x) => x.agent === id), n = (status: string) => mine.find((x) => x.status === status)?.n ?? 0;
    const waiting = queue.filter((q) => q.agent === id), running = waiting.find((q) => q.status === "RUNNING");
    const task = running?.objective ?? own?.task ?? panel.find((p) => p.task)?.task ?? null;
    const event = events.find((e) => crewOf(e.agents).includes(id));
    const good = Math.max(0, ...jobs.map((j) => (j.last?.status === "DONE" ? (j.last.at ?? 0) : 0)), constant[id]?.at ?? 0, ...panel.map((p) => (p.lastError ? 0 : (p.lastRunAt ?? 0)))) || null;
    const failed = jobs.find((j) => j.last?.status === "FAILED")?.last, retry = waiting.find((q) => q.error), broken = panel.find((p) => p.lastError)?.lastError ?? null;
    const state: AgentState = task ? "WORKING" : failed || broken ? "ERROR" : retry ? "RETRYING" : good || event ? "READY" : "NOT_RUN";
    return {
      id, name: c.name, mission: c.mission, limit: c.limit, modules: c.modules, state, task, lastSuccessAt: good, error: failed?.error ?? broken ?? retry?.error ?? null, jobs, constant: constant[id]?.at ? constant[id] : null,
      tasks24h: { done: n("DONE"), failed: n("FAILED"), waiting: waiting.length, missed: n("REPLACED") }, averageMs: mine.find((x) => x.status === "DONE")?.ms ?? null, event: event ? { type: event.type, subject: event.subject, at: event.at.getTime() } : null,
      usesClaude: c.panel.length > 0 && settings.agents.useClaude,
    };
  });
  return {
    at: now, enabled: settings.operations.enabled, agents, queue: queue.map((q) => ({ ...q, nextAt: q.nextAt.getTime(), startedAt: time(q.startedAt) })), limits: QUEUE, research: lab.n, load: serverLoad(),
    totals: { done: counts.filter((x) => x.status === "DONE").reduce((a, x) => a + x.n, 0), failed: counts.filter((x) => x.status === "FAILED").reduce((a, x) => a + x.n, 0), missed: counts.filter((x) => x.status === "REPLACED").reduce((a, x) => a + x.n, 0), working: agents.filter((a) => a.state === "WORKING").length },
    ai: { spentTodayUsd: spent, budgetUsd: settings.agents.dailyBudgetUsd, enabled: settings.agents.useClaude },
    events: events.slice(0, 20).map((e) => ({ id: e.id, type: e.type, subject: e.subject, agents: crewOf(e.agents), at: e.at.getTime() })), handled: run.counts, routes: Object.keys(ROUTES).length,
  };
}
export type Operations = Awaited<ReturnType<typeof read>>;
export const operations = (): Promise<Operations> => sharedAnswer("operations", read);

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
/** The scheduled work for the read-only health tool: how the last run of every job ended and what it found. Unreadable work must not hide the rest of the health report. */
export async function crewReport() {
  try {
    const o = await operations();
    return {
      error: null, enabled: o.enabled, last24h: { done: o.totals.done, failed: o.totals.failed, missed: o.totals.missed }, waiting: o.queue.length,
      agents: o.agents.map((a) => ({
        id: a.id, state: a.state, lastSuccessAt: iso(a.lastSuccessAt), error: a.error,
        jobs: a.jobs.map((j) => ({ job: j.job, every: j.every, nextAt: iso(j.nextAt), lastStatus: j.last?.status ?? null, lastFinishedAt: iso(j.last?.at ?? null), durationMs: j.last?.durationMs ?? null, error: j.last?.error ?? null, result: j.last?.result ?? null })),
      })),
    };
  } catch (err) {
    log("warn", "crew-report", { error: (err as Error).message.slice(0, 300) });
    return { error: "The scheduled work could not be read", enabled: null, last24h: null, waiting: null, agents: [] };
  }
}

/** What the agents know, newest first, the four kinds apart. */
export async function knowledge() {
  const of = (kind: string, limit: number) => db.select({ id: agentMemory.id, kind: agentMemory.kind, agent: agentMemory.agent, tf: agentMemory.tf, subject: agentMemory.subject, text: agentMemory.text, dataset: agentMemory.dataset, interpretation: agentMemory.interpretation, status: agentMemory.status, decision: agentMemory.decision, seen: agentMemory.seen, createdAt: agentMemory.createdAt, lastAt: agentMemory.lastAt, rules: agentMemory.strategyVersion, from: agentMemory.periodFrom, to: agentMemory.periodTo })
    .from(agentMemory).where(eq(agentMemory.kind, kind)).orderBy(desc(agentMemory.lastAt), desc(agentMemory.id)).limit(limit);
  const [observations, results, decisions, rejected, counts, open, [week]] = await Promise.all([
    of("OBSERVATION", 20), of("RESULT", 40), of("DECISION", 12),
    db.select({ id: agentMemory.id, tf: agentMemory.tf, subject: agentMemory.subject, interpretation: agentMemory.interpretation, lastAt: agentMemory.lastAt }).from(agentMemory).where(and(eq(agentMemory.kind, "HYPOTHESIS"), eq(agentMemory.status, "REJECTED"))).orderBy(desc(agentMemory.lastAt)).limit(20),
    db.select({ kind: agentMemory.kind, status: agentMemory.status, n: sql<number>`count(*)::int` }).from(agentMemory).groupBy(agentMemory.kind, agentMemory.status),
    openQuestions(12),
    db.select({ subject: agentMemory.subject, text: agentMemory.text }).from(agentMemory).where(and(eq(agentMemory.kind, "RESULT"), eq(agentMemory.agent, "CHIEF"))).orderBy(desc(agentMemory.lastAt)).limit(1),
  ]);
  return { counts, open, rejected, observations, results: results.filter((r) => r.agent !== "CHIEF").slice(0, 20), decisions, week: week ?? null };
}
