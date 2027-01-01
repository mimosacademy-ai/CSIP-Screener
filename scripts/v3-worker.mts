/**
 * V3.1 worker operational supervisor (reviewed configuration; NOT deployed here).
 *
 * Roles selected by V3_WORKER_ROLE:
 *   scanner      — starts the authoritative scan scheduler, without lifecycle monitoring
 *   maintenance  — runs idempotent operations clock ticks (workOnce)
 *   monitor      — owns protective lifecycle passes and separately evaluates venue health
 *
 * Startup validates env/role/DB identity, acquires a per-role PostgreSQL
 * advisory lock (duplicate-job prevention), enforces single-flight ticks,
 * exposes /health (liveness), /ready (readiness) and /diagnostics (secret-free
 * governor metrics), bounds memory and HTTP load, and closes DB connections on
 * graceful SIGTERM/SIGINT shutdown. No exchange orders are sent.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import "dotenv/config";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { heartbeatReady } from "../src/lib/engine/drainableTask";
import { lifecycleMonitorMode } from "../src/lib/engine/lifecycleTask";
import type { startLifecycleMonitor } from "../src/lib/engine/lifecycleMonitor";
import { databaseUrl } from "../src/db/url";

const ROLE = (process.env.V3_WORKER_ROLE ?? "scanner").toLowerCase();
const LOCK_KEY = Number.parseInt(createHash("sha256").update(`v3-worker:${ROLE}`).digest("hex").slice(0, 8), 16);
const PORT = Number.parseInt(process.env.V3_WORKER_PORT ?? "3100", 10);
const HEARTBEAT_MS = Math.max(1000, Number.parseInt(process.env.V3_HEARTBEAT_MS ?? "15000", 10));
const SHUTDOWN_GRACE_MS = 8000;
const MAX_LOG_ERRORS = 25;
const MAX_HTTP_CONCURRENT = 32;
const MAX_DIAGNOSTICS_REQUESTS_PER_MINUTE = 30;

let stopping = false;
let ready = false;
let dbConnected = false;
let leaseHeld = false;
let leaseClient: PoolClient | undefined;
let stopScanner: (() => Promise<void>) | undefined;
let lifecycle: ReturnType<typeof startLifecycleMonitor> | undefined;
let startup: Promise<void> | undefined;
let tickInFlight: Promise<void> | null = null;
let lastTickMs: number | null = null;
// Worker heartbeat and market-data observations are deliberately tracked separately.
let marketHealth: Record<string, unknown> | null = null;
let ticks = 0;
let errors = 0;
const recentErrors: Array<{ at: string; error: string }> = [];
let lastError: string | null = null;
let httpInFlight = 0;
let diagnosticsWindowStart = Date.now();
let diagnosticsRequests = 0;
let tickTimer: ReturnType<typeof setInterval> | null = null;

const log = (event: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), level: "info", event, role: ROLE, ...data }));

function validateStartup() {
  if (ROLE !== "scanner" && ROLE !== "maintenance" && ROLE !== "monitor") throw new Error(`Invalid V3_WORKER_ROLE: ${ROLE}`);
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error(`Invalid V3_WORKER_PORT: ${PORT}`);
  if (!Number.isSafeInteger(HEARTBEAT_MS)) throw new Error("Invalid V3_HEARTBEAT_MS");
  if (ROLE === "scanner" && process.env.DISABLE_SCHEDULER === "1") {
    log("scheduler-disabled", { detail: "DISABLE_SCHEDULER=1; scanner role is passive" });
  }
  return ROLE;
}

const PROTECTED_DB_MARKERS = ["emdvvvwnhnjmdwiylwkd", "mimos-chief-of-staff"];

/** Verify database identity and acquire an exclusive per-role advisory lock. */
async function acquireLease(): Promise<void> {
  const g = globalThis as typeof globalThis & { __v3WorkerLeaseRole?: string };
  if (g.__v3WorkerLeaseRole) throw new Error(`Duplicate worker in process: lease already held by ${g.__v3WorkerLeaseRole}`);
  // Validate the URL that the pool will actually open, including APP_DATABASE_URL precedence.
  const effectiveUrl = databaseUrl();
  if (!effectiveUrl) throw new Error("A database URL is required for worker startup");
  // Database/user names are not a reliable project identity on Supabase (often
  // both are simply "postgres"). Pin the exact hostname before opening a socket.
  const expectedHost = process.env.V3_DATABASE_HOST?.trim().toLowerCase();
  if (!expectedHost) throw new Error("V3_DATABASE_HOST is required; refusing unpinned database startup");
  let configuredHost: string;
  let configuredUser = "";
  try {
    const configuredUrl = new URL(effectiveUrl);
    configuredHost = configuredUrl.hostname.toLowerCase();
    configuredUser = decodeURIComponent(configuredUrl.username).toLowerCase();
  } catch {
    throw new Error("DATABASE_URL is invalid; refusing database startup");
  }
  if (configuredHost !== expectedHost) {
    log("database-host-mismatch");
    throw new Error("Effective database hostname does not match V3_DATABASE_HOST; refusing database startup");
  }
  if (PROTECTED_DB_MARKERS.some((m) => configuredHost.includes(m) || configuredUser.includes(m))) {
    throw new Error("Refusing protected database project");
  }
  const { pool } = await import("../src/db/index");
  const client = await pool.connect();
  try {
    const id = await client.query<{ database: string; user: string }>("SELECT current_database() AS database, current_user AS user");
    const identity = `${id.rows[0]?.database ?? ""} ${id.rows[0]?.user ?? ""}`.toLowerCase();
    if (PROTECTED_DB_MARKERS.some((m) => identity.includes(m))) throw new Error("Refusing protected database project");
    const lock = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS acquired", [LOCK_KEY]);
    if (!lock.rows[0]?.acquired) throw new Error(`Duplicate ${ROLE} worker already holds the advisory lease`);
    g.__v3WorkerLeaseRole = ROLE;
    dbConnected = true;
    leaseHeld = true;
    log("lease-acquired", { database: id.rows[0]?.database, role: ROLE });
  } finally {
    // Advisory session lock persists on this dedicated client until shutdown.
    if (!leaseHeld) client.release();
    else {
      leaseClient = client;
      client.once("error", leaseLost);
      client.once("end", leaseLost);
    }
  }
}

function leaseLost(): void {
  if (stopping) return;
  leaseHeld = dbConnected = false;
  void shutdown("lease-lost", 1);
}

/** A successful SELECT 1 is not proof that the session still owns its role lock. */
async function verifyMonitorLease(): Promise<boolean> {
  if (stopping || !leaseHeld || !leaseClient) return false;
  try {
    // The lock key is an unsigned 32-bit value passed to the single-bigint API.
    const lock = await leaseClient.query<{ held: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
        AND classid = 0::oid AND objid = $1::oid AND objsubid = 1
        AND mode = 'ExclusiveLock' AND granted
    ) AS held`, [LOCK_KEY]);
    if (!lock.rows[0]?.held) leaseLost();
  } catch {
    leaseLost();
  }
  return leaseHeld && !stopping;
}

function releaseLease(): void {
  // Destroy the dedicated session instead of returning a possibly locked connection to the pool.
  leaseClient?.release(true);
  leaseClient = undefined;
  delete (globalThis as typeof globalThis & { __v3WorkerLeaseRole?: string }).__v3WorkerLeaseRole;
  leaseHeld = false;
}

/** Single-flight bounded heartbeat tick. */
const tick = (): Promise<void> => {
  if (stopping || tickInFlight) return tickInFlight ?? Promise.resolve();
  tickInFlight = (async () => {
    try {
      if (!leaseClient) throw new Error("Worker has no active lease session");
      if (ROLE === "monitor") {
        if (!await verifyMonitorLease()) return;
      } else {
        await leaseClient.query("SELECT 1");
      }
      if (stopping) return;
      dbConnected = true;
      if (ROLE === "maintenance") {
        const { getSettings } = await import("../src/lib/settings");
        const { plan, workOnce } = await import("../src/lib/ops/clock");
        const settings = await getSettings();
        if (!stopping && settings.operations.enabled) {
          await plan(settings);
          if (!stopping) {
            const result = await workOnce(settings);
            if (result?.endsWith(":FAILED")) throw new Error("Maintenance job exhausted retries");
          }
        }
      } else if (ROLE === "monitor") {
        const exchange = (process.env.V3_PRIMARY_VENUE ?? "BINANCE").toUpperCase();
        if (exchange !== "BINANCE" && exchange !== "BYBIT") {
          throw new Error(`Monitor adapter is not implemented for venue ${exchange}`);
        }
        const symbol = (process.env.V3_MONITOR_SYMBOL ?? "BTCUSDT").toUpperCase();
        const [{ createBinanceV3Adapter, createBybitV3Adapter }, { evaluateVenueHealth, isValidTopOfBook, parseMonitorMaxSpreadPct }, { governorDiagnostics }] = await Promise.all([
          import("../src/lib/providers/v3Exchange"),
          import("../src/lib/v3/venue"),
          import("../src/lib/providers/v3Governor"),
        ]);
        const adapter = exchange === "BINANCE" ? createBinanceV3Adapter() : createBybitV3Adapter();
        const [bookResult, flowResult] = await Promise.allSettled([
          adapter.getOrderBook({ symbol, depth: 20 }),
          adapter.getAggressorFlow({ symbol, limit: 100 }),
        ]);
        const nowMs = Date.now();
        const book = bookResult.status === "fulfilled" ? bookResult.value : null;
        const flow = flowResult.status === "fulfilled" ? flowResult.value : null;
        const flowObservedAt = flow?.length ? flow[flow.length - 1].timestampMs : null;
        const bookObservedAt = book?.observationMs ?? null;
        const flowAgeMs = flowObservedAt === null ? null : nowMs - flowObservedAt;
        const flowFresh = flowAgeMs !== null && flowAgeMs >= -30_000 && flowAgeMs <= 60_000;
        const bookAgeMs = bookObservedAt === null ? null : nowMs - bookObservedAt;
        const bookTimestamped = book !== null && bookAgeMs !== null && bookAgeMs >= -30_000;
        const clockSkewMs = Math.max(0, ...[bookAgeMs, flowAgeMs]
          .filter((v): v is number => typeof v === "number" && v < -30_000).map((v) => -v));
        const governor = governorDiagnostics().exchanges[exchange as "BINANCE" | "BYBIT"];
        const topBid = book?.bids[0]?.price ?? null;
        const topAsk = book?.asks[0]?.price ?? null;
        const validTopOfBook = topAsk !== null && isValidTopOfBook(topBid, topAsk);
        const spreadPct = validTopOfBook
          ? ((topAsk - topBid) / ((topAsk + topBid) / 2)) * 100 : null;
        const maxSpreadPct = parseMonitorMaxSpreadPct(process.env.V3_MONITOR_MAX_SPREAD_PCT);
        const observationTimes = [bookObservedAt, flowObservedAt].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
        const crossSourceSkewMs = observationTimes.length > 1 ? Math.abs(observationTimes[0] - observationTimes[1]) : null;
        const providerUnavailable = !bookTimestamped && !flowFresh;
        const health = evaluateVenueHealth(exchange as "BINANCE" | "BYBIT", nowMs, {
          providerUnavailable,
          circuitOpen: governor.circuit === "OPEN",
          lastSuccessMs: bookTimestamped ? book!.meta.receivedAtMs : null,
          lastBookMs: bookTimestamped ? bookObservedAt : null,
          clockSkewMs,
          crossSourceSkewMs,
          spreadPct,
          maxSpreadPct,
          missingFamilies: [
            !bookTimestamped ? "TIMESTAMPED_ORDER_BOOK" : null,
            !validTopOfBook ? "VALID_ORDER_BOOK" : null,
            !flowFresh ? "FRESH_AGGRESSOR_FLOW" : null,
          ].filter((v): v is string => v !== null),
        });
        marketHealth = { ...health, symbol, flowObservedAtMs: flowObservedAt, lastCandleMs: null,
          checks: { orderBook: bookResult.status, aggressorFlow: flowResult.status } };
        if (health.alarms.length) log("venue-alarms", { alarms: health.alarms, status: health.status, exchange, symbol });
      }
      lastTickMs = Date.now();
      lastError = null;
      ticks++;
      log("heartbeat", { ticks, errors, lastTickMs });
    } catch {
      if (ROLE === "monitor") {
        // Lease verification owns database status; venue probe failures don't imply DB failure.
        marketHealth = { status: "UNHEALTHY", atMs: Date.now(), alarms: ["MONITOR_TICK_FAILED"] };
      } else {
        dbConnected = false;
      }
      errors++;
      lastError = "Worker tick failed; inspect role health and database connectivity";
      recentErrors.push({ at: new Date().toISOString(), error: lastError });
      if (recentErrors.length > MAX_LOG_ERRORS) recentErrors.shift();
      console.error(JSON.stringify({ at: new Date().toISOString(), level: "error", event: "worker-tick-failed", role: ROLE, error: lastError }));
    }
  })().finally(() => { tickInFlight = null; });
  return tickInFlight;
};

function send(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  if (httpInFlight >= MAX_HTTP_CONCURRENT) return send(res, 503, { status: "UNAVAILABLE", reason: "HTTP concurrency cap" });
  httpInFlight++;
  let released = false;
  const release = () => { if (!released) { released = true; httpInFlight--; } };
  res.on("finish", release);
  res.on("close", release);
  const path = (req.url ?? "/").split("?")[0];
  const alive = !stopping;
  if (path === "/health") return send(res, alive ? 200 : 503, { status: alive ? "OK" : "UNAVAILABLE", role: ROLE, ticks, errors, leaseHeld });
  if (path === "/ready") {
    let marketReady = true;
    if (ROLE === "monitor") {
      const { isVenueSnapshotReady } = await import("../src/lib/v3/venue");
      marketReady = isVenueSnapshotReady(marketHealth as { status: "HEALTHY" | "DEGRADED" | "UNHEALTHY"; atMs: number } | null, Date.now(), HEARTBEAT_MS * 2);
    }
    const lifecycleHealth = lifecycle?.snapshot() ?? null;
    const lifecycleReady = ROLE !== "monitor" || lifecycleHealth?.ready === true;
    const ok = alive && ready && leaseHeld && dbConnected && !lastError && heartbeatReady(lastTickMs, Date.now(), HEARTBEAT_MS) && marketReady && lifecycleReady;
    return send(res, ok ? 200 : 503, { status: ok ? "OK" : "UNAVAILABLE", role: ROLE, ready: ok, marketReady, lifecycleReady, leaseHeld, dbConnected, lastTickMs, marketHealth, lifecycleHealth, lastError });
  }
  if (path === "/diagnostics") {
    const now = Date.now();
    if (now - diagnosticsWindowStart > 60_000) { diagnosticsWindowStart = now; diagnosticsRequests = 0; }
    if (++diagnosticsRequests > MAX_DIAGNOSTICS_REQUESTS_PER_MINUTE) return send(res, 429, { status: "RATE_LIMITED" });
    // Secret-free governance diagnostics only: no DATABASE_URL, tokens or headers.
    try {
      const { governorDiagnostics } = await import("../src/lib/providers/v3Governor");
      return send(res, 200, { role: ROLE, ticks, errors, recentErrors, lifecycleHealth: lifecycle?.snapshot() ?? null, governance: governorDiagnostics() });
    } catch (err) { return send(res, 503, { status: "UNAVAILABLE", error: (err as Error).message }); }
  }
  return send(res, 404, { status: "NOT_FOUND" });
});

async function shutdown(signal: string, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  ready = false;
  if (tickTimer) clearInterval(tickTimer);
  log("shutdown-started", { signal, ticks, errors });
  const timer = setTimeout(() => {
    log("shutdown-deadline", { signal });
    process.exit(1); // process exit also closes the PostgreSQL session
  }, SHUTDOWN_GRACE_MS);
  const httpClosed = new Promise<void>((resolve) => { http.close(() => resolve()); });
  try {
    await startup?.catch(() => undefined);
    await Promise.allSettled([tickInFlight, stopScanner?.(), lifecycle?.stop()]);
    const hadClient = Boolean(leaseClient);
    releaseLease();
    if (hadClient) {
      const { pool } = await import("../src/db/index");
      await pool.end();
    }
    await httpClosed;
  } catch {
    log("shutdown-cleanup-failed");
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
http.on("error", () => void shutdown("http-failed", 1));

startup = (async () => {
  const role = validateStartup();
  await acquireLease();
  if (stopping) return;
  http.listen(PORT, "0.0.0.0");
  log("worker-started", { port: PORT, heartbeatMs: HEARTBEAT_MS });
  if (role === "scanner" && process.env.DISABLE_SCHEDULER !== "1") {
    const { ensureScheduler, stopScheduler } = await import("../src/lib/engine/scheduler");
    if (stopping) return;
    stopScanner = stopScheduler;
    ensureScheduler("scanner");
    log("scheduler-enabled", { lifecycle: "external" });
  } else if (lifecycleMonitorMode(role) === "dedicated") {
    // DISABLE_SCHEDULER affects the scan scheduler, not the protective worker.
    if (!await verifyMonitorLease()) return;
    const { startLifecycleMonitor } = await import("../src/lib/engine/lifecycleMonitor");
    if (stopping) return;
    lifecycle = startLifecycleMonitor({ verifyLease: verifyMonitorLease });
    log("lifecycle-monitor-enabled");
  }
  if (stopping) return;
  ready = role !== "scanner" || process.env.DISABLE_SCHEDULER !== "1";
  tickTimer = setInterval(() => void tick(), HEARTBEAT_MS);
  void tick();
})();
try { await startup; } catch {
  log("startup-failed");
  await shutdown("startup-failed", 1);
}
