/** Structured logs, and the record of components changing state. */
import { db } from "@/db";
import { healthEvents } from "@/db/schema";

export type HealthStatus = "OK" | "DEGRADED" | "DOWN";
type Level = "info" | "warn" | "error";

/** One JSON line per event, so the host's log search can filter on it. Never pass credentials. */
export function log(level: Level, event: string, data: Record<string, unknown> = {}) {
  console[level === "info" ? "log" : level](JSON.stringify({ at: new Date().toISOString(), level, event, ...data }));
}

const g = globalThis as typeof globalThis & { __health?: Map<string, { status: HealthStatus; detail: string; at: number }> };
const current = (g.__health ??= new Map());

/** Keeps the latest state of a component and stores each change of state once. */
export async function recordHealth(component: string, status: HealthStatus, detail: string, data: Record<string, unknown> = {}): Promise<void> {
  const before = current.get(component);
  current.set(component, { status, detail: detail.slice(0, 500), at: Date.now() });
  if (before?.status === status && !data.to) return;
  log(status === "OK" ? "info" : "warn", "health", { component, status, detail });
  try {
    await db.insert(healthEvents).values({ component, status, detail: detail.slice(0, 500), data });
  } catch (err) {
    // The database may be the component that is down; the log line above is then the record.
    log("error", "health-not-stored", { component, error: (err as Error).message.slice(0, 200) });
  }
}

export const healthNow = () => Object.fromEntries(current);
