/**
 * What the agents remember. An observation, an idea, a result and a decision are separate rows, so an idea can never
 * pass for a result. A result or a decision that is written stays as it is; an idea only moves on when it was tested.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentMemory } from "@/db/schema";
import type { SignalTimeframe } from "@/lib/config";
import type { CrewId } from "@/lib/intel/orchestrator";

export type Memory = typeof agentMemory.$inferSelect;
export type MemoryKind = "OBSERVATION" | "HYPOTHESIS" | "RESULT" | "DECISION";
export type IdeaStatus = "OPEN" | "PROMISING" | "REJECTED";
export type NewMemory = {
  key: string; kind: MemoryKind; agent: CrewId; taskId?: number | null; tf?: SignalTimeframe | null; strategyVersion: string; subject: string; text: string; dataset: string;
  config?: unknown; period?: [number, number] | null; results?: unknown; interpretation?: string | null; decision?: string | null;
};

/** Stores it once. An observation or idea that comes back is counted and takes the newest numbers; the rest is never rewritten. Returns the keys that are new. */
export async function remember(list: NewMemory[], now = Date.now()): Promise<string[]> {
  const rows = [...new Map(list.map((m) => [m.key, m])).values()];
  if (!rows.length) return [];
  const known = new Set((await db.select({ key: agentMemory.key }).from(agentMemory).where(inArray(agentMemory.key, rows.map((m) => m.key)))).map((r) => r.key));
  const at = new Date(now);
  for (const m of rows) {
    const values = {
      key: m.key, kind: m.kind, agent: m.agent, taskId: m.taskId ?? null, tf: m.tf ?? null, strategyVersion: m.strategyVersion, subject: m.subject.slice(0, 200), text: m.text.slice(0, 2000), dataset: m.dataset.slice(0, 300), config: m.config ?? null,
      periodFrom: m.period ? new Date(m.period[0]) : null, periodTo: m.period ? new Date(m.period[1]) : null, results: m.results ?? null, interpretation: m.interpretation?.slice(0, 2000) ?? null, decision: m.decision?.slice(0, 1000) ?? null,
      status: m.kind === "HYPOTHESIS" ? "OPEN" : "NOTED", createdAt: at, lastAt: at,
    };
    const insert = db.insert(agentMemory).values(values);
    if (m.kind === "RESULT" || m.kind === "DECISION") await insert.onConflictDoNothing();
    else await insert.onConflictDoUpdate({
      target: agentMemory.key,
      set: {
        // A change that is no longer the one that was tested is a new question. The old answer stays among the results.
        status: sql`case when ${agentMemory.kind} = 'HYPOTHESIS' and ${agentMemory.config} -> 'patch' is distinct from excluded.config -> 'patch' then 'OPEN' else ${agentMemory.status} end`,
        interpretation: sql`case when ${agentMemory.config} -> 'patch' is distinct from excluded.config -> 'patch' then excluded.interpretation else ${agentMemory.interpretation} end`,
        config: sql`case when ${agentMemory.config} -> 'patch' is distinct from excluded.config -> 'patch' then excluded.config else ${agentMemory.config} end`,
        text: values.text, results: values.results, periodFrom: values.periodFrom, periodTo: values.periodTo, taskId: values.taskId, lastAt: at, seen: sql`${agentMemory.seen} + 1`,
      },
      // A task that is done a second time after a crash does not count the same thing twice.
      setWhere: sql`${agentMemory.taskId} is distinct from excluded.task_id`,
    });
  }
  return rows.map((r) => r.key).filter((k) => !known.has(k));
}

/** An idea was tested. It is not opened again unless the change it proposes becomes another one. */
export async function settleIdea(key: string, status: Exclude<IdeaStatus, "OPEN">, interpretation: string, results: unknown, now = Date.now()): Promise<boolean> {
  const done = await db.update(agentMemory).set({ status, interpretation: interpretation.slice(0, 2000), config: sql`coalesce(${agentMemory.config}, '{}'::jsonb) || ${JSON.stringify({ test: results ?? null })}::jsonb`, lastAt: new Date(now) })
    .where(and(eq(agentMemory.key, key), eq(agentMemory.kind, "HYPOTHESIS"), inArray(agentMemory.status, status === "REJECTED" ? ["OPEN", "PROMISING"] : ["OPEN"]))).returning({ id: agentMemory.id });
  return done.length > 0;
}
