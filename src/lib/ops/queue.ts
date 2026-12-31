/**
 * The tasks of the agents, in the database. A period of a job is one row, so it is worked on once however often the
 * server restarts, and a task that was cut off is taken again. One task runs at a time.
 */
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentTasks } from "@/db/schema";
import { type CrewId, track } from "@/lib/intel/orchestrator";
import { log } from "@/lib/health";

export type Task = typeof agentTasks.$inferSelect;
export type NewTask = { agent: CrewId; job: string; objective: string; periodMs: number; priority: number; strategyVersion: string };
export const QUEUE = {
  /** A task may take this long. After it, somebody else may take it. */
  leaseMs: 5 * 60_000,
  /** A little less than the lease. */
  limitMs: 4 * 60_000,
  attempts: 3,
  /** Wait after the first and the second failure. */
  retryMs: [2 * 60_000, 10 * 60_000],
  /** What is kept of tasks that ended. What they learned is in agent_memory and stays. */
  keepMs: 60 * 86_400_000,
} as const;

export const taskKey = (job: string, periodMs: number) => `${job}:${new Date(periodMs).toISOString().slice(0, 16)}`;

/** Asks for one period of a job. An older period that nobody got to is replaced: only the newest answers a question about now. */
export async function enqueue(t: NewTask, now = Date.now()): Promise<boolean> {
  const made = await db.insert(agentTasks).values({ key: taskKey(t.job, t.periodMs), agent: t.agent, job: t.job, objective: t.objective, periodAt: new Date(t.periodMs), priority: t.priority, nextAt: new Date(now), strategyVersion: t.strategyVersion }).onConflictDoNothing().returning({ id: agentTasks.id });
  if (!made.length) return false;
  await db.update(agentTasks).set({ status: "REPLACED", finishedAt: new Date(now), error: "A newer period took its place" }).where(and(eq(agentTasks.job, t.job), eq(agentTasks.status, "QUEUED"), ne(agentTasks.id, made[0].id), lt(agentTasks.periodAt, new Date(t.periodMs))));
  return true;
}

/** Takes the most urgent task that is due, or one whose worker disappeared. Two servers never get the same one. */
export async function claim(now = Date.now()): Promise<Task | null> {
  const at = new Date(now);
  await db.update(agentTasks).set({ status: "FAILED", finishedAt: at, error: "Cut off three times while it ran" }).where(and(eq(agentTasks.status, "RUNNING"), lt(agentTasks.lockedUntil, at), sql`${agentTasks.attempts} >= ${QUEUE.attempts}`));
  const [row] = await db.update(agentTasks)
    .set({ status: "RUNNING", startedAt: at, finishedAt: null, attempts: sql`${agentTasks.attempts} + 1`, lockedUntil: new Date(now + QUEUE.leaseMs) })
    .where(eq(agentTasks.id, sql`(select id from agent_tasks where (status = 'QUEUED' and next_at <= ${at.toISOString()}::timestamptz) or (status = 'RUNNING' and locked_until < ${at.toISOString()}::timestamptz) order by priority, next_at, id limit 1 for update skip locked)`))
    .returning();
  return row ?? null;
}

/** Does the work and writes down how it went. It never throws: a job that fails must not reach the scanner. */
export async function perform(task: Task, work: (t: Task) => Promise<unknown>, now: () => number = Date.now): Promise<"DONE" | "QUEUED" | "FAILED"> {
  const started = now();
  // Only the worker that holds the lease may write the end, so one that was given up on cannot overwrite its successor.
  const mine = and(eq(agentTasks.id, task.id), eq(agentTasks.status, "RUNNING"), eq(agentTasks.attempts, task.attempts));
  try {
    // A task that hangs gives up before its lease ends, so that it never holds up the others.
    let bell: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { bell = setTimeout(() => no(new Error("It took too long")), QUEUE.limitMs); bell.unref?.(); });
    const result = await track(task.agent as CrewId, task.objective, () => Promise.race([work(task), late])).finally(() => clearTimeout(bell));
    await db.update(agentTasks).set({ status: "DONE", result: result ?? {}, error: null, lockedUntil: null, finishedAt: new Date(now()), durationMs: now() - started }).where(mine);
    return "DONE";
  } catch (err) {
    // The page shows this line. What a database says can hold a query and its values, so that stays in the log.
    const full = (err as Error).message ?? "", error = /^Failed query|\bparams:/.test(full) ? "The database refused or did not answer" : full.split("\n")[0].slice(0, 200);
    const again = task.attempts < QUEUE.attempts;
    log("warn", "agent-task", { job: task.job, attempt: task.attempts, error: full.slice(0, 500) });
    await db.update(agentTasks).set({ status: again ? "QUEUED" : "FAILED", error, lockedUntil: null, nextAt: new Date(now() + (QUEUE.retryMs[task.attempts - 1] ?? 0)), finishedAt: again ? null : new Date(now()), durationMs: now() - started })
      .where(mine).catch((e: Error) => log("error", "agent-task-not-stored", { job: task.job, error: e.message.slice(0, 200) }));
    return again ? "QUEUED" : "FAILED";
  }
}

export async function prune(now = Date.now()): Promise<void> {
  await db.delete(agentTasks).where(and(inArray(agentTasks.status, ["DONE", "REPLACED", "FAILED"]), lt(agentTasks.finishedAt, new Date(now - QUEUE.keepMs))));
}
