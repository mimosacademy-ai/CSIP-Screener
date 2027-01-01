/**
 * The real monitor worker, killed and restarted against a real PostgreSQL database.
 *
 * Needs CSIP_E2E_WORKER_RECOVERY=1, CSIP_E2E_WORKER_DATABASE_URL and
 * CSIP_E2E_WORKER_DISPOSABLE_TARGET=<literal-loopback>:<port>/<name_worker_test>,
 * a schema-provisioned disposable database. Without them it skips. Exchange
 * hosts point at a closed local port, so no venue is contacted: this proves the
 * lease, recovery and kill-switch state, not market-data readiness.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import { Client } from "pg";
import { PostgresKillSwitchStore } from "../src/lib/v3/postgresKillSwitchStore";
import { DISPOSABLE_PG_IDENTITY_SQL, disposablePgTarget, type PgIdentity, verifyDisposablePgIdentity } from "./e2e-pg-target.mts";

const LEASE = Number.parseInt(createHash("sha256").update("v3-worker:monitor").digest("hex").slice(0, 8), 16);
const PORT = 3191;
type Event = Record<string, unknown> & { event?: string };
type Worker = { child: ChildProcess; events: Event[]; output: () => string; exit: Promise<number | null> };
const running = new Set<Worker>();

/** One Node process, no wrapper, so that a SIGKILL reaches the worker itself. */
function startWorker(url: string): Worker {
  const dead = "127.0.0.1:9";
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/v3-worker.mts"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url, APP_DATABASE_URL: url, V3_DATABASE_HOST: "127.0.0.1",
      V3_WORKER_ROLE: "monitor", V3_WORKER_PORT: String(PORT), V3_HEARTBEAT_MS: "1000", DISABLE_SCHEDULER: "1", NEXT_TELEMETRY_DISABLED: "1",
      BYBIT_API_HOST: `http://${dead}`, BINANCE_FAPI_HOST: `http://${dead}`, BYBIT_WS_URL: `ws://${dead}`, BINANCE_LIQUIDATION_WS_URL: `ws://${dead}`,
    },
  });
  let out = "";
  const events: Event[] = [];
  let rest = "";
  child.stdout!.on("data", (chunk) => {
    out += chunk; rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) { try { events.push(JSON.parse(line)); } catch { /* not a log line */ } }
  });
  child.stderr!.on("data", (chunk) => { out += chunk; });
  const worker: Worker = { child, events, output: () => out.slice(-3000), exit: once(child, "exit").then(([code]) => { running.delete(worker); return code as number | null; }) };
  running.add(worker);
  return worker;
}

async function until<T>(what: string, look: () => Promise<T | false | undefined> | T | false | undefined, detail: () => string = () => "", ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await delay(50)) { const v = await look(); if (v) return v; }
  assert.fail(`Timed out waiting for ${what}\n${detail()}`);
}
const logged = (w: Worker, event: string) => until(event, () => w.events.find((e) => e.event === event), w.output);
const exited = (w: Worker) => Promise.race([w.exit, delay(20_000, undefined, { ref: false }).then(() => assert.fail(`The worker did not exit\n${w.output()}`))]);

after(() => { for (const w of running) w.child.kill("SIGKILL"); });

test("the monitor worker recovers its lease and the kill switch survives every restart", {
  skip: process.env.CSIP_E2E_WORKER_RECOVERY !== "1" ? "requires an explicitly authorized disposable local PostgreSQL _worker_test database" : false,
  timeout: 120_000,
}, async (suite) => {
  const url = process.env.CSIP_E2E_WORKER_DATABASE_URL!;
  const target = disposablePgTarget({ ...process.env, APP_DATABASE_URL: url, DATABASE_URL: undefined, CSIP_E2E_DISPOSABLE_TARGET: process.env.CSIP_E2E_WORKER_DISPOSABLE_TARGET });
  assert.match(target.name, /_worker_test$/);
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    verifyDisposablePgIdentity((await db.query<PgIdentity>(DISPOSABLE_PG_IDENTITY_SQL)).rows, target);
    const holders = async () => (await db.query<{ pid: number }>(
      `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
         AND classid = 0::oid AND objid = $1::oid AND objsubid = 1 AND granted`, [LEASE])).rows.map((r) => r.pid);
    assert.deepEqual(await holders(), [], "another worker already uses this database");
    // A connection of its own each time, as a restarted process would have.
    const stored = async <T,>(work: (store: PostgresKillSwitchStore) => Promise<T>): Promise<T> => {
      const client = new Client({ connectionString: url });
      await client.connect();
      try { return await work(new PostgresKillSwitchStore({ query: async (q, p) => ({ rows: (await client.query(q, p as unknown[])).rows }) })); } finally { await client.end(); }
    };
    await db.query("UPDATE v3_kill_switch_state SET active = FALSE, reason = NULL, activated_at_ms = NULL, activation_token = NULL WHERE id = 1");

    let worker = startWorker(url);
    await suite.test("the first worker takes the lease and answers as alive", async () => {
      await logged(worker, "lifecycle-monitor-enabled");
      assert.equal((await holders()).length, 1);
      const health = await until("health", async () => fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.json(), () => undefined), worker.output) as Event;
      assert.equal(health.status, "OK");
      assert.equal(health.leaseHeld, true);
    });

    await suite.test("a second worker of the same role refuses to start and disturbs nothing", async () => {
      const before = await holders();
      const second = startWorker(url);
      assert.equal(await exited(second), 1);
      assert.ok(second.events.some((e) => e.event === "startup-failed") && !second.events.some((e) => e.event === "lease-acquired"), second.output());
      assert.deepEqual(await holders(), before);
      assert.equal(worker.child.exitCode, null);
    });

    await suite.test("after a hard kill the lease is freed and a replacement resumes", async () => {
      const [old] = await holders();
      worker.child.kill("SIGKILL");
      await exited(worker);
      await until("the lease to be freed", async () => (await holders()).length === 0);
      worker = startWorker(url);
      await logged(worker, "lifecycle-monitor-enabled");
      await logged(worker, "heartbeat");
      const now = await holders();
      assert.equal(now.length, 1);
      assert.notEqual(now[0], old);
    });

    await suite.test("a worker whose lease session is cut stops itself with a failure code", async () => {
      const [pid] = await holders();
      await db.query("SELECT pg_terminate_backend($1)", [pid]);
      assert.equal(await exited(worker), 1);
      assert.ok(worker.events.some((e) => e.event === "shutdown-started" && e.signal === "lease-lost"), worker.output());
      assert.deepEqual(await holders(), []);
    });

    await suite.test("an active kill switch survives a kill and restart, and only its own token resets it", async () => {
      worker = startWorker(url);
      await logged(worker, "lifecycle-monitor-enabled");
      const at = Date.now();
      const first = await stored((s) => s.activate({ reason: "recovery test", activatedAtMs: at, triggeringEquity: null, activationToken: "recovery-token" }));
      assert.equal(first.activated, true);
      const version = async () => Number((await db.query("SELECT version FROM v3_kill_switch_state WHERE id = 1")).rows[0].version);
      const active = await version();
      worker.child.kill("SIGKILL");
      await exited(worker);
      await until("the lease to be freed", async () => (await holders()).length === 0);
      worker = startWorker(url);
      await logged(worker, "heartbeat");
      const kept = await stored((s) => s.loadStrict());
      assert.deepEqual([kept.active, kept.reason, kept.activationToken, kept.activatedAtMs], [true, "recovery test", "recovery-token", at]);
      assert.equal(await version(), active, "a restart must not touch the switch");
      const reset = (expectedActivationToken: string) => stored((s) => s.reset({ expectedActivationToken, authorisedBy: "test", reason: "done", resetAtMs: Date.now() }));
      await reset("wrong-token").catch(() => undefined);
      assert.equal((await stored((s) => s.loadStrict())).active, true);
      await reset("recovery-token");
      assert.equal((await stored((s) => s.loadStrict())).active, false);
      assert.equal(await version(), active + 1);
    });

    await suite.test("a normal stop exits cleanly and frees the lease", async () => {
      worker.child.kill("SIGTERM");
      assert.equal(await exited(worker), 0, worker.output());
      assert.deepEqual(await holders(), []);
    });
  } finally {
    for (const w of running) w.child.kill("SIGKILL");
    await db.end();
  }
});
