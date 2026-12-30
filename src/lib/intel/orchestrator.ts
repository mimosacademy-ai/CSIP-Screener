/**
 * The nine roles, and the events that wake them. A role is existing code with a name, not a process: nothing
 * here runs by itself. An event is handled once, handlers run one after another in order of urgency, and a
 * handler that fails never reaches the scanner or the monitor.
 */
import { lt } from "drizzle-orm";
import { db } from "@/db";
import { agentEvents } from "@/db/schema";
import type { AgentId } from "@/lib/agents/types";
import { log } from "@/lib/health";

export const CREW = {
  MARKET: { name: "Market Intelligence", mission: "Names the market regime of every chart and of the market as a whole.", modules: ["intel/regime.ts", "intel/market.ts"], panel: ["MARKET"] },
  HUNTER: { name: "Signal Hunter", mission: "Finds setups on closed candles with the approved rules.", modules: ["engine/v3scanner.ts", "engine/confluence.ts"], panel: ["TECHNICAL", "SMART_MONEY", "ORDER_FLOW", "TIMEFRAMES"] },
  OPTIMIZER: { name: "Indicator Optimizer", mission: "Tries bounded parameter values on history. It cannot change a setting.", modules: ["research/space.ts"], panel: [] },
  RESEARCHER: { name: "Strategy Researcher", mission: "Measures what each indicator adds by taking it away.", modules: ["research/variants.ts"], panel: [] },
  VALIDATOR: { name: "Backtesting and Validation", mission: "Judges a candidate on data that did not choose it, and on data from after it was found.", modules: ["research/judge.ts", "learning/validate.ts"], panel: [] },
  QUALITY: { name: "Signal Quality Analyst", mission: "Keeps rule score, historical evidence and entry validity apart.", modules: ["intel/quality.ts", "engine/validity.ts"], panel: ["STRATEGIST"] },
  RISK: { name: "Risk Guardian", mission: "Applies the hard limits. Its veto is final.", modules: ["agents/risk.ts", "intel/exposure.ts"], panel: ["RISK"] },
  LEARNING: { name: "Performance and Learning", mission: "Reviews every signal that ended and looks for what repeats.", modules: ["learning/review.ts", "learning/patterns.ts"], panel: ["LEARNING"] },
  CHIEF: { name: "Chief Orchestrator", mission: "Decides which role acts on which event, and holds research back when the server is busy.", modules: ["intel/orchestrator.ts", "research/runner.ts"], panel: [] },
} as const satisfies Record<string, { name: string; mission: string; modules: string[]; panel: AgentId[] }>;
export type CrewId = keyof typeof CREW;

/**
 * Who acts on what, most urgent first. `keep` stores the event; the ones that come with every scan are only counted.
 * OPERATIONS events follow live signals. RESEARCH events never touch them.
 */
export const ROUTES = {
  SIGNAL_ENDED: { kind: "OPERATIONS", agents: ["LEARNING"], keep: false },
  MARKET_READ: { kind: "OPERATIONS", agents: ["MARKET"], keep: false },
  CANDIDATE_FOUND: { kind: "OPERATIONS", agents: ["HUNTER", "QUALITY", "RISK"], keep: true },
  SIGNAL_PUBLISHED: { kind: "OPERATIONS", agents: ["HUNTER", "QUALITY"], keep: true },
  REGIME_CHANGED: { kind: "OPERATIONS", agents: ["MARKET", "RESEARCHER"], keep: true },
  SIGNAL_REVIEWED: { kind: "OPERATIONS", agents: ["LEARNING"], keep: true },
  ROLLBACK_ADVISED: { kind: "OPERATIONS", agents: ["CHIEF", "LEARNING"], keep: true },
  OVERLOADED: { kind: "OPERATIONS", agents: ["CHIEF"], keep: true },
  RECOVERED: { kind: "OPERATIONS", agents: ["CHIEF"], keep: true },
  RESEARCH_WINDOW: { kind: "RESEARCH", agents: ["CHIEF"], keep: false },
  RESEARCH_QUEUED: { kind: "RESEARCH", agents: ["CHIEF"], keep: true },
  RESEARCH_ENDED: { kind: "RESEARCH", agents: ["VALIDATOR"], keep: true },
} as const satisfies Record<string, { kind: "OPERATIONS" | "RESEARCH"; agents: CrewId[]; keep: boolean }>;
export type EventType = keyof typeof ROUTES;
const ORDER = Object.keys(ROUTES) as EventType[];

export type AgentEvent = { type: EventType; key: string; subject: string | null; detail: Record<string, unknown>; at: number };
type Handler = (e: AgentEvent) => Promise<unknown>;
type Run = { runs: number; errors: number; ms: number; lastAt: number | null; lastError: string | null; task: string | null; since: number | null };
type State = { handlers: Map<EventType, Handler>; queue: AgentEvent[]; seen: Set<string>; draining: Promise<void> | null; counts: Partial<Record<EventType, number>>; runs: Partial<Record<CrewId, Run>>; skipped: number; prunedAt: number };
const g = globalThis as typeof globalThis & { __orchestra?: State };
const s: State = (g.__orchestra ??= { handlers: new Map(), queue: [], seen: new Set(), draining: null, counts: {}, runs: {}, skipped: 0, prunedAt: 0 });
const REMEMBERED = 2_000;
const QUEUED = 200;

/** One handler per event. Registering again replaces it, so a reload does not double the work. */
export const on = (type: EventType, handler: Handler) => void s.handlers.set(type, handler);

/** Reports that something happened. It returns at once and never throws. The same key is acted on once. */
export function emit(type: EventType, key: string, subject: string | null = null, detail: Record<string, unknown> = {}): boolean {
  const id = `${type}:${key}`;
  if (s.seen.has(id) || s.queue.length >= QUEUED) {
    s.skipped++;
    return false;
  }
  s.seen.add(id);
  if (s.seen.size > REMEMBERED) s.seen.delete(s.seen.values().next().value as string);
  s.counts[type] = (s.counts[type] ?? 0) + 1;
  s.queue.push({ type, key: id, subject, detail, at: Date.now() });
  s.queue.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.at - b.at);
  s.draining ??= Promise.resolve().then(drain).finally(() => { s.draining = null; });
  return true;
}

/** Resolves when nothing is waiting. For tests and for a clean stop. */
export async function settled(): Promise<void> {
  while (s.draining) await s.draining;
}

async function drain(): Promise<void> {
  for (let e = s.queue.shift(); e; e = s.queue.shift()) {
    const { agents, keep } = ROUTES[e.type];
    try {
      if (keep) {
        const made = await db.insert(agentEvents).values({ dedupeKey: e.key, type: e.type, subject: e.subject, detail: e.detail, agents: [...agents], at: new Date(e.at) }).onConflictDoNothing().returning({ id: agentEvents.id });
        // Another start of the server has dealt with it already.
        if (!made.length) { s.skipped++; continue; }
      }
      const handler = s.handlers.get(e.type);
      if (handler) await track(agents[0], e.subject ?? e.type.toLowerCase().replace(/_/g, " "), () => handler(e));
      await prune(e.at);
    } catch (err) {
      log("error", "event-failed", { type: e.type, key: e.key, error: (err as Error).message.slice(0, 300) });
    }
  }
}

/** Runs one piece of a role's work and remembers how it went. */
export async function track<R>(id: CrewId, task: string, work: () => Promise<R>): Promise<R> {
  const r = (s.runs[id] ??= { runs: 0, errors: 0, ms: 0, lastAt: null, lastError: null, task: null, since: null });
  const started = Date.now();
  r.task = task;
  r.since = started;
  try {
    const out = await work();
    r.lastError = null;
    return out;
  } catch (err) {
    r.errors++;
    r.lastError = (err as Error).message.slice(0, 300);
    throw err;
  } finally {
    r.runs++;
    r.ms += Date.now() - started;
    r.lastAt = Date.now();
    r.task = null;
    r.since = null;
  }
}

const KEEP_EVENTS_MS = 120 * 86_400_000;
/** The audit log keeps four months. Signals, reviews and experiments are other tables and stay for good. */
async function prune(now: number): Promise<void> {
  if (now - s.prunedAt < 86_400_000) return;
  s.prunedAt = now;
  await db.delete(agentEvents).where(lt(agentEvents.at, new Date(now - KEEP_EVENTS_MS)));
}

export const orchestra = () => ({ counts: { ...s.counts }, waiting: s.queue.length, skipped: s.skipped, runs: { ...s.runs } });

/* ------------------------------ load of the server ------------------------------ */

export const LOAD = { lagMs: 400, memoryMb: 380 } as const;
type Load = { lagMs: number; memoryMb: number; overloaded: boolean; since: number | null; lastBeat: number | null };
const gl = globalThis as typeof globalThis & { __load?: Load };
const load: Load = (gl.__load ??= { lagMs: 0, memoryMb: 0, overloaded: false, since: null, lastBeat: null });

/** Called by the one-second loop. A beat that comes late means other work held the server up. */
export function beat(everyMs: number, now = Date.now(), rss = process.memoryUsage().rss): Load {
  // After a sleep the first beat is hours late, which says nothing about load.
  const late = load.lastBeat === null || now - load.lastBeat > 60_000 ? 0 : Math.max(0, now - load.lastBeat - everyMs);
  load.lastBeat = now;
  load.lagMs = load.lagMs * 0.9 + late * 0.1;
  load.memoryMb = Math.round(rss / 1e6);
  const over = load.lagMs > LOAD.lagMs || load.memoryMb > LOAD.memoryMb;
  // It has to fall well below the limit before research may start again.
  const calm = load.lagMs < LOAD.lagMs / 2 && load.memoryMb < LOAD.memoryMb * 0.95;
  if (over && !load.overloaded) {
    load.overloaded = true;
    load.since = now;
    emit("OVERLOADED", String(Math.floor(now / 600_000)), null, { lagMs: Math.round(load.lagMs), memoryMb: load.memoryMb });
  } else if (load.overloaded && calm) {
    load.overloaded = false;
    load.since = now;
    emit("RECOVERED", String(Math.floor(now / 600_000)), null, { lagMs: Math.round(load.lagMs), memoryMb: load.memoryMb });
  }
  return load;
}
export const serverLoad = () => ({ ...load, lagMs: Math.round(load.lagMs), limits: LOAD });
