/**
 * The twelve agents, and the events that wake them. An agent is code with a name, a task and limits, not a process and
 * not a language model: nothing here runs by itself. An event is handled once, handlers run one after another in order
 * of urgency, and a handler that fails never reaches the scanner or the monitor. Work by the clock is in lib/ops.
 */
import { lt } from "drizzle-orm";
import { db } from "@/db";
import { agentEvents } from "@/db/schema";
import type { AgentId } from "@/lib/agents/types";
import { log } from "@/lib/health";

type Agent = { name: string; mission: string; /** What it may not do, whoever asks. */ limit: string; modules: string[]; panel: AgentId[] };
export const CREW = {
  CHIEF: { name: "Chief Trading Intelligence Officer", mission: "Decides which agent acts on which event, puts open questions in order, and writes the weekly summary.", limit: "Cannot switch a strategy or change a limit.", modules: ["intel/orchestrator.ts", "ops/queue.ts", "ops/jobs.ts"], panel: [] },
  DATA: { name: "Market Data Intelligence", mission: "Reads closed candles and prices from one exchange at a time and reports holes, delays and changes of exchange.", limit: "Never mixes two exchanges in one calculation.", modules: ["providers/registry.ts", "engine/candles.ts"], panel: [] },
  REGIME: { name: "Market Regime Analyst", mission: "Names the regime of every chart and of the market as a whole.", limit: "Informs only: it does not hide a signal.", modules: ["intel/regime.ts", "intel/conditions.ts", "intel/market.ts"], panel: ["MARKET"] },
  TECHNICAL: { name: "Technical Analysis Specialist", mission: "Computes each indicator once per closed candle and weighs structure, momentum, order flow and the timeframes.", limit: "Uses closed candles only.", modules: ["indicators/features.ts", "indicators/smc.ts", "engine/confluence.ts"], panel: ["TECHNICAL", "SMART_MONEY", "ORDER_FLOW", "TIMEFRAMES"] },
  RESEARCHER: { name: "Quantitative Strategy Researcher", mission: "Keeps the register of strategies and measures each one alone, live and on history.", limit: "Cannot publish a signal.", modules: ["engine/strategies.ts", "research/variants.ts", "lab/evaluate.ts"], panel: [] },
  SIGNALS: { name: "Signal Generation", mission: "Finds, scores and follows signals on M15, H1 and H4 with the approved rules.", limit: "Cannot change a rule or the entry of a signal that was given.", modules: ["engine/opportunity.ts", "engine/v3scanner.ts", "engine/ledger.ts"], panel: ["STRATEGIST"] },
  RISK: { name: "Risk Management", mission: "Applies the hard limits and watches how many separate bets the open signals really are.", limit: "Its veto is final. It cannot place an order.", modules: ["agents/risk.ts", "intel/exposure.ts"], panel: ["RISK"] },
  PERFORMANCE: { name: "Historical Performance Analyst", mission: "Counts what every signal did after costs and points out what is unusual.", limit: "Never changes a result that has ended.", modules: ["engine/signalResults.ts", "ops/jobs.ts"], panel: [] },
  INVESTIGATOR: { name: "Signal Failure Investigator", mission: "Looks for what losing signals share, and winning ones, and writes each as an idea that can be tested.", limit: "An idea changes nothing until it is tested.", modules: ["lab/diagnose.ts", "learning/review.ts"], panel: ["LEARNING"] },
  EVOLUTION: { name: "Strategy Evolution", mission: "Follows each idea to its test and tries bounded values of the rules. The running rules stay as they are.", limit: "Can propose a configuration, not activate one.", modules: ["lab/study.ts", "lab/space.ts", "research/space.ts"], panel: [] },
  VALIDATOR: { name: "Independent Validation", mission: "Judges a candidate on data that did not choose it, and then on new candles.", limit: "Shares no choice with the agent that found the candidate.", modules: ["lab/study.ts", "lab/registry.ts", "research/judge.ts"], panel: [] },
  RELIABILITY: { name: "Platform Reliability Engineer", mission: "Checks scans, freshness, unfinished signals and failed tasks every quarter of an hour.", limit: "Never deletes a trading record.", modules: ["health.ts", "metrics.ts", "ops/jobs.ts"], panel: [] },
} as const satisfies Record<string, Agent>;
export type CrewId = keyof typeof CREW;
/** Events stored before 31 December 2026 name the nine roles there were then. */
const FORMER: Record<string, CrewId> = { MARKET: "REGIME", HUNTER: "SIGNALS", OPTIMIZER: "EVOLUTION", QUALITY: "TECHNICAL", LEARNING: "INVESTIGATOR" };
export const crewOf = (stored: unknown): CrewId[] => (Array.isArray(stored) ? [...new Set(stored.map((x) => FORMER[x as string] ?? x).filter((x): x is CrewId => typeof x === "string" && x in CREW))] : []);

/**
 * Who acts on what, most urgent first. `keep` stores the event; the ones that come with every scan are only counted.
 * OPERATIONS events follow live signals. RESEARCH events never touch them.
 */
export const ROUTES = {
  SIGNAL_ENDED: { kind: "OPERATIONS", agents: ["INVESTIGATOR"], keep: false },
  MARKET_READ: { kind: "OPERATIONS", agents: ["REGIME"], keep: false },
  CANDIDATE_FOUND: { kind: "OPERATIONS", agents: ["SIGNALS", "TECHNICAL", "RISK"], keep: true },
  SIGNAL_PUBLISHED: { kind: "OPERATIONS", agents: ["SIGNALS", "TECHNICAL"], keep: true },
  REGIME_CHANGED: { kind: "OPERATIONS", agents: ["REGIME", "RESEARCHER"], keep: true },
  SIGNAL_REVIEWED: { kind: "OPERATIONS", agents: ["INVESTIGATOR"], keep: true },
  ROLLBACK_ADVISED: { kind: "OPERATIONS", agents: ["PERFORMANCE", "CHIEF"], keep: true },
  OVERLOADED: { kind: "OPERATIONS", agents: ["RELIABILITY", "CHIEF"], keep: true },
  RECOVERED: { kind: "OPERATIONS", agents: ["RELIABILITY", "CHIEF"], keep: true },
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
