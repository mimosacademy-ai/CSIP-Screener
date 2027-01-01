import { drainableTask, heartbeatReady } from "./drainableTask";

export const LIFECYCLE_POLL_MS = 1000;

export function lifecycleMonitorMode(role: "web" | "scanner" | "monitor" | "maintenance") {
  if (role === "web") return "embedded";
  if (role === "monitor") return "dedicated";
  return "off";
}

type Counts = { checked: number; changed: number; noPrice: number; errors: number };
type Result = "STARTING" | "OK" | "DEGRADED" | "FAILED";

/** Scheduled monitoring is single-flight and does not share a timer with scans or venue probes. */
export function lifecycleTask(deps: {
  intervalSeconds(): Promise<number>;
  monitor(): Promise<Counts | undefined>;
  now?: () => number;
}) {
  const task = drainableTask();
  const now = deps.now ?? Date.now;
  let intervalMs: number | null = null;
  let lastStartedMs: number | null = null;
  let lastCompletedMs: number | null = null;
  let counts: Counts | null = null;
  let status: Result = "STARTING";
  let stopped = false;

  return {
    tick: () => task.run(async () => {
      if (stopped) return;
      try {
        const seconds = await deps.intervalSeconds();
        if (stopped) return;
        intervalMs = seconds * 1000;
        const at = now();
        if (lastStartedMs !== null && at >= lastStartedMs && at - lastStartedMs < intervalMs) return;
        lastStartedMs = at;
        const next = await deps.monitor();
        if (!next) return; // Admission was cancelled before monitoring began.
        counts = next;
        lastCompletedMs = now();
        status = counts.errors || counts.noPrice ? "DEGRADED" : "OK";
      } catch (err) {
        status = "FAILED";
        throw err;
      }
    }),
    async stop() {
      stopped = true;
      await task.stop();
    },
    snapshot(at = now()) {
      const ready = !stopped && status === "OK" && intervalMs !== null && heartbeatReady(lastCompletedMs, at, intervalMs + LIFECYCLE_POLL_MS);
      return { status, ready, intervalMs, lastStartedMs, lastCompletedMs, counts };
    },
  };
}
