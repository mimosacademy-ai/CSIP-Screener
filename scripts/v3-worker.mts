/**
 * V3 always-on worker supervisor (reviewed configuration; NOT deployed here).
 *
 * Roles, selected by V3_WORKER_ROLE:
 *   scanner      — starts the existing authoritative scheduler (ensureScheduler)
 *   maintenance  — runs idempotent operations clock ticks (workOnce)
 *   monitor      — emits health/heartbeat and evaluates venue health alarms
 *
 * Graceful shutdown on SIGTERM/SIGINT, bounded heartbeat interval, readiness
 * and liveness endpoints bound to 0.0.0.0 for container orchestrators.
 * No exchange orders and no production database writes are initiated by this
 * script beyond the existing application's read/write paths.
 */
import { createServer } from "node:http";
import "dotenv/config";

const ROLE = (process.env.V3_WORKER_ROLE ?? "scanner").toLowerCase();
const PORT = Number.parseInt(process.env.V3_WORKER_PORT ?? "3100", 10);
const HEARTBEAT_MS = Math.max(1000, Number.parseInt(process.env.V3_HEARTBEAT_MS ?? "15000", 10));
const SHUTDOWN_GRACE_MS = 8000;

let stopping = false;
let ready = false;
let lastTickMs: number | null = null;
let ticks = 0;
let errors = 0;
let lastError: string | null = null;

const log = (event: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event, role: ROLE, ...data }));

const tick = async () => {
  if (stopping) return;
  try {
    if (ROLE === "maintenance") {
      const { DEFAULT_SETTINGS } = await import("../src/lib/config");
      const { workOnce } = await import("../src/lib/ops/clock");
      await workOnce(DEFAULT_SETTINGS);
    } else if (ROLE === "monitor") {
      const { evaluateVenueHealth } = await import("../src/lib/v3/venue");
      const health = evaluateVenueHealth(process.env.V3_PRIMARY_VENUE ?? "BINANCE", Date.now(), {
        lastCandleMs: lastTickMs,
      });
      if (health.alarms.length) log("venue-alarms", { alarms: health.alarms, status: health.status });
    }
    lastTickMs = Date.now();
    ticks++;
    log("heartbeat", { ticks, errors, lastTickMs });
  } catch (err) {
    errors++;
    lastError = (err as Error).message.slice(0, 300);
    console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "worker-tick-failed", role: ROLE, error: lastError }));
  }
};

const http = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  const alive = !stopping;
  const ok = path === "/health" ? alive : path === "/ready" ? alive && ready : false;
  res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
  res.end(JSON.stringify({
    status: ok ? "OK" : "UNAVAILABLE",
    role: ROLE,
    ready,
    ticks,
    errors,
    lastTickMs,
    lastError,
  }));
});

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log("shutdown-started", { signal, ticks, errors });
  const timer = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
  timer.unref();
  http.close(() => { clearTimeout(timer); process.exit(0); });
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

http.listen(PORT, "0.0.0.0", async () => {
  log("worker-started", { port: PORT, heartbeatMs: HEARTBEAT_MS });
  if (ROLE === "scanner") {
    if (process.env.DISABLE_SCHEDULER === "1") {
      log("scheduler-disabled", { detail: "DISABLE_SCHEDULER=1; scanner role is passive" });
    } else {
      const { ensureScheduler } = await import("../src/lib/engine/scheduler");
      ensureScheduler();
      log("scheduler-enabled");
    }
  }
  ready = true;
  await tick();
  setInterval(() => void tick(), HEARTBEAT_MS);
});
