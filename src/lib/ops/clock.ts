/**
 * When the agents work. Called every second by the scheduler; it plans when a new period begins, and runs one task at a
 * time in the quiet between scans. After a sleep only the newest period of each job is planned: ten missed checks of
 * the past quarter hours would tell nobody anything.
 */
import type { AppSettings } from "@/lib/config";
import { log } from "@/lib/health";
import { type Job, JOBS, type JobId } from "./jobs";
import { claim, enqueue, perform, taskKey } from "./queue";

const MIN = 60_000, DAY = 86_400_000;
/** 5 January 1970 was a Monday. */
const MONDAY = 4 * DAY;
/** Candles close and the scan reads them first. */
const SETTLE_MS = 2 * MIN;

/** Start of the newest period of a job that is due. */
export function periodOf(every: Job["every"], o: AppSettings["operations"], now: number): number {
  const at = now - SETTLE_MS;
  if (every === "WEEK") return Math.floor((at - MONDAY) / (7 * DAY)) * 7 * DAY + MONDAY;
  const step = every === "DAY" ? DAY : (every === "SUMMARY" ? o.summaryMinutes : o.checkMinutes) * MIN;
  return Math.floor(at / step) * step;
}
export const nextPeriod = (every: Job["every"], o: AppSettings["operations"], now: number): number => {
  const from = periodOf(every, o, now);
  return (every === "WEEK" ? from + 7 * DAY : every === "DAY" ? from + DAY : from + (every === "SUMMARY" ? o.summaryMinutes : o.checkMinutes) * MIN) + SETTLE_MS;
};

type Clock = { planned: Map<string, string>; busy: boolean; lookAt: number };
const g = globalThis as typeof globalThis & { __operations?: Clock };
const clock = (): Clock => (g.__operations ??= { planned: new Map(), busy: false, lookAt: 0 });
export const forgetClock = () => { g.__operations = undefined; };
/** The queue is looked at this often when nothing new was planned, for retries and for tasks that were cut off. */
const LOOK_MS = MIN;

/** Plans what is due. Returns how many tasks are new. */
export async function plan(s: AppSettings, now = Date.now()): Promise<number> {
  const c = clock();
  let made = 0;
  for (const [job, j] of Object.entries(JOBS) as Array<[JobId, Job]>) {
    const periodMs = periodOf(j.every, s.operations, now), key = taskKey(job, periodMs);
    if (c.planned.get(job) === key) continue;
    if (await enqueue({ agent: j.agent, job, objective: j.objective, periodMs, priority: j.priority, strategyVersion: s.strategyVersion }, now)) made++;
    c.planned.set(job, key);
  }
  return made;
}

/** One task, if there is one. */
export async function workOnce(s: AppSettings, now = Date.now()): Promise<string | null> {
  const task = await claim(now);
  if (!task) return null;
  const job = JOBS[task.job as JobId] as Job | undefined;
  const end = await perform(task, () => (job ? job.run({ task, settings: s, now }) : Promise.reject(new Error(`This version of the application has no job ${task.job}`))));
  return `${task.job}:${end}`;
}

async function round(s: AppSettings, now: number) {
  const c = clock();
  const made = await plan(s, now);
  if (!made && now < c.lookAt) return;
  // One per second at most: prices, scans and visitors come first. While there is work, look again at once.
  c.lookAt = (await workOnce(s, now)) ? now : now + LOOK_MS;
}

/** `free` is false while a scan runs or the server is overloaded. */
export function tickOperations(s: AppSettings, free: boolean, now = Date.now()): void {
  const c = clock();
  if (!s.operations.enabled || !free || c.busy) return;
  c.busy = true;
  void round(s, now).catch((err) => { c.lookAt = now + LOOK_MS; log("warn", "operations", { error: (err as Error).message.slice(0, 300) }); }).finally(() => { c.busy = false; });
}
