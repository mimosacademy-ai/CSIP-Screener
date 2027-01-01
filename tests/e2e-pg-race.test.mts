/**
 * Guard checks run without PostgreSQL. The separate real PostgreSQL cases require
 * CSIP_E2E_PG_RACE=1 and an explicitly authorized, schema-provisioned, empty
 * loopback _race_test database. Inject CSIP_E2E_PG_RACE_DATABASE_URL and
 * CSIP_E2E_PG_RACE_DISPOSABLE_TARGET=<literal-loopback>:<port>/<name_race_test>.
 * Run with `npx tsx --test tests/e2e-pg-race.test.mts`. Do not use a tunnel or
 * proxy and do not run alongside the truncating lifecycle E2E or application.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { ACCOUNT_RISK_LOCK_KEY } from "../src/lib/engine/accountRiskLock";
import type { Tx } from "../src/lib/engine/lifecycle";
import { DISPOSABLE_PG_IDENTITY_SQL, disposablePgTarget, type PgIdentity, verifyDisposablePgIdentity } from "./e2e-pg-target.mts";

const localUrl = "postgresql://csip:synthetic-secret@127.0.0.1:5432/csip_test";
const authorization = "127.0.0.1:5432/csip_test";
const local = { DATABASE_URL: localUrl, CSIP_E2E_DISPOSABLE_TARGET: authorization };

test("destructive target guard allows only the explicitly authorized loopback _test endpoint", () => {
  const target = disposablePgTarget(local);
  assert.deepEqual(target, { name: "csip_test", host: "127.0.0.1:5432", login: "csip" });
  for (const override of [
    { CSIP_E2E_DISPOSABLE_TARGET: undefined }, { CSIP_E2E_DISPOSABLE_TARGET: "127.0.0.1:5433/csip_test" },
    { DATABASE_URL: localUrl.replace("/csip_test", "/postgres") }, { DATABASE_URL: localUrl.replace("127.0.0.1", "localhost") },
    { DATABASE_URL: `${localUrl}?host=example.org` }, { DATABASE_URL: `${localUrl}?options=-c%20role%3Dadmin` },
    { APP_DATABASE_URL: localUrl.replace("127.0.0.1", "example.org") }, { DATABASE_URL: "mysql://csip@127.0.0.1/csip_test" },
    { PGOPTIONS: "-c role=admin" }, { PGREPLICATION: "database" }, { NODE_ENV: "production" }, { RENDER: "true" },
  ]) assert.throws(() => disposablePgTarget({ ...local, ...override }), /Refusing destructive E2E/);
  const identity: PgIdentity = { name: target.name, login: target.login, role: target.login, pid: 37, address: "127.0.0.1", port: 5432, writable: true };
  assert.equal(verifyDisposablePgIdentity([identity], target), 37);
  assert.throws(() => verifyDisposablePgIdentity([], target), /connected PostgreSQL identity/);
  for (const override of [{ name: "postgres" }, { login: "other" }, { role: "other" }, { address: "10.0.0.2" }, { port: 5433 }, { writable: false }]) {
    assert.throws(() => verifyDisposablePgIdentity([{ ...identity, ...override }], target), /connected PostgreSQL identity/);
  }
});

test("Supabase and Aiven targets are explicitly rejected before any client import or connection", () => {
  const staging = "zloevqdrrbenvzorzzgb";
  const protectedProject = "emdvvvwnhnjmdwiylwkd";
  for (const endpoint of [
    `postgres:synthetic-secret@db.${staging}.supabase.co:5432/postgres`,
    `postgres:synthetic-secret@db.${protectedProject}.supabase.co:5432/csip_test`,
    `postgres.${staging}:synthetic-secret@aws-0-region.pooler.supabase.com:5432/postgres`,
    "avnadmin:synthetic-secret@postgres-instance.aivencloud.com:5432/csip_test",
  ]) {
    const url = new URL(`postgresql://${endpoint}`);
    assert.throws(() => disposablePgTarget({
      ...local, APP_DATABASE_URL: url.href, CSIP_E2E_DISPOSABLE_TARGET: `${url.host}${url.pathname}`,
      ALLOW_TEST_DB_NAME: "1", SUPABASE_TEST_PROJECT_REF: staging,
    }), (error: Error) => /Supabase and Aiven/.test(error.message) && !error.message.includes("synthetic-secret"));
  }
});

function barrier<T = void>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { release = resolve; });
  return { promise, release };
}

async function bounded<T>(p: Promise<T>, message: string): Promise<T> {
  const timeout = new AbortController();
  try {
    return await Promise.race([p, delay(8_000, undefined, { signal: timeout.signal }).then(() => { throw new Error(message); })]);
  } finally {
    timeout.abort();
  }
}

test("independent PostgreSQL sessions serialize pending writes and roll them back atomically", {
  skip: process.env.CSIP_E2E_PG_RACE !== "1" ? "requires an explicitly authorized empty local real PostgreSQL _test database" : false,
  timeout: 50_000,
}, async (suite) => {
  // Dedicated variables avoid inheriting the destructive lifecycle E2E target
  // or the application's database accidentally. Validate before importing the pool.
  const raw = process.env.CSIP_E2E_PG_RACE_DATABASE_URL;
  const target = disposablePgTarget({
    ...process.env, APP_DATABASE_URL: raw, DATABASE_URL: undefined,
    CSIP_E2E_DISPOSABLE_TARGET: process.env.CSIP_E2E_PG_RACE_DISPOSABLE_TARGET,
  });
  if (!target.name.endsWith("_race_test")) throw new Error("The concurrency cases require their own empty _race_test database");
  process.env.APP_DATABASE_URL = raw;
  const { db, pool } = await import("../src/db");
  const { signals, paperTrades, signalCandidates, lifecycleEvents } = await import("../src/db/schema");
  const { DEFAULT_SETTINGS } = await import("../src/lib/config");
  const { accountRiskChecks } = await import("../src/lib/agents/risk");
  const { accountState, invalidPaperCommitment, readAccountCommitments, withPaperAccount } = await import("../src/lib/engine/paper");
  const { advance } = await import("../src/lib/engine/lifecycle");
  const ids = new Set<string>();
  const prefix = randomUUID().slice(0, 8).toUpperCase();
  const direction = "LONG";
  const riskPct = 0.5;
  const equityBefore = DEFAULT_SETTINGS.risk.paperEquity;
  const settings = { ...DEFAULT_SETTINGS, maxOpenPerSide: 0, risk: { ...DEFAULT_SETTINGS.risk, maxConcurrent: 2, maxTotalRiskPct: 0.5 } };
  type Plan = { signalId: string; symbol: string; tf: "1h" | "4h" };
  const plan = (suffix: string, symbol: string, tf: Plan["tf"]): Plan => {
    const signalId = `E2E-${prefix}-${suffix}`;
    ids.add(signalId);
    return { signalId, symbol: `${prefix}${symbol}USDT`, tf };
  };

  // Transaction-level fixture for the write phase. It uses the actual account
  // lock, commitment reader, account limits, tables and lifecycle transitions.
  // It is not a scanner approval fixture or a claim that native evidence clears it.
  async function reserve(tx: Tx, x: Plan, limits: typeof settings) {
    const [existing] = await tx.select({ id: signals.id }).from(signals).where(eq(signals.signalId, x.signalId));
    if (existing) return ["duplicate"];
    const commitments = await readAccountCommitments(tx);
    assert.ok(commitments.every((row) => !invalidPaperCommitment(row)), "pending rows must be valid production commitments");
    const account = await accountState(limits, tx, Date.now(), commitments);
    const vetoes = accountRiskChecks(account, limits, x.symbol, direction, riskPct).filter((c) => !c.pass).map((c) => c.name);
    if (vetoes.length) return vetoes;
    const strategyVersion = "e2e-race";
    const shared = { signalId: x.signalId, symbol: x.symbol, direction, strategyVersion };
    await tx.insert(signalCandidates).values({ ...shared, exchange: "BYBIT", tf: x.tf, state: "CANDIDATE", score: 90, rating: "A" });
    await advance(tx, x.signalId, ["CANDIDATE", "EVALUATING", "APPROVED"], "Test write-phase precondition");
    await tx.insert(signals).values({
      ...shared, exchange: "BYBIT", provider: "BYBIT", entryTf: x.tf, status: "SETUP_DETECTED", entryStatus: "WAITING_FOR_ENTRY",
      candleOpenTimeMs: Date.now(), triggerPrice: 100, entryZoneLow: 99.9, entryZoneHigh: 100.1, stopLoss: 99, invalidationLevel: 99,
      tp1: 102, tp2: 103, tp3: 104, rrTp1: 2, rrTp2: 3, rrTp3: 4, riskPerUnit: 1, indicators: {}, scoreBreakdown: [], gates: [], reasons: [], mtf: [],
    });
    await advance(tx, x.signalId, ["WAITING_ENTRY"], "Test pending reservation");
    await tx.insert(paperTrades).values({ ...shared, tf: x.tf, status: "PLANNED", equityBefore, riskPct, quantity: 1, plannedEntry: 100, plannedStop: 99 });
    return [];
  }

  const counts = async (x: Plan) => [
    await db.$count(signals, eq(signals.signalId, x.signalId)), await db.$count(signalCandidates, eq(signalCandidates.signalId, x.signalId)),
    await db.$count(lifecycleEvents, eq(lifecycleEvents.signalId, x.signalId)), await db.$count(paperTrades, eq(paperTrades.signalId, x.signalId)),
  ];
  async function clear() {
    const own = [...ids];
    if (!own.length) return;
    await withPaperAccount(async (tx) => {
      await tx.delete(paperTrades).where(inArray(paperTrades.signalId, own));
      await tx.delete(lifecycleEvents).where(inArray(lifecycleEvents.signalId, own));
      await tx.delete(signals).where(inArray(signals.signalId, own));
      await tx.delete(signalCandidates).where(inArray(signalCandidates.signalId, own));
    });
    ids.clear();
  }

  const identity = async (tx: Tx) => verifyDisposablePgIdentity((await tx.execute<PgIdentity>(sql.raw(DISPOSABLE_PG_IDENTITY_SQL))).rows, target);
  async function competing(a: Plan, b: Plan, opts: { limits?: typeof settings; rollback?: boolean } = {}) {
    const gate = barrier();
    const written = barrier<number>();
    const observer = await pool.connect();
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;
    const limits = opts.limits ?? settings;
    try {
      const observerPid = verifyDisposablePgIdentity((await observer.query<PgIdentity>(DISPOSABLE_PG_IDENTITY_SQL)).rows, target);
      first = withPaperAccount(async (tx) => {
        const pid = await identity(tx);
        assert.deepEqual(await reserve(tx, a, limits), []);
        written.release(pid);
        await gate.promise;
        if (opts.rollback) await tx.execute(sql`select 1 / 0`); // Actual PostgreSQL error, after all four writes.
      });
      // Attach handlers immediately and observe assertion failures below.
      void first.catch(() => undefined);
      const holderPid = await bounded(Promise.race([written.promise, first.then(() => { throw new Error("Writer returned without staging a pending reservation"); })]), "First writer did not stage its pending reservation");
      second = withPaperAccount(async (tx) => ({ pid: await identity(tx), result: await reserve(tx, b, limits) }));
      void second.catch(() => undefined);
      const end = Date.now() + 3500;
      let waiter: number | undefined;
      do {
        const found = await observer.query<{ pid: number }>(`SELECT pid FROM pg_catalog.pg_locks
          WHERE locktype = 'advisory' AND classid = 0 AND objid = $1::oid AND objsubid = 1
            AND NOT granted AND $2::int = ANY(pg_catalog.pg_blocking_pids(pid))`, [ACCOUNT_RISK_LOCK_KEY, holderPid]);
        waiter = found.rows[0]?.pid;
        if (waiter !== undefined) break;
        await delay(20);
      } while (Date.now() < end);
      assert.ok(waiter && new Set([waiter, holderPid, observerPid]).size === 3, "actual independent session must wait for the production lock key");
      assert.deepEqual(await counts(a), [0, 0, 0, 0], "uncommitted pending writes must not leak");
      gate.release();
      if (opts.rollback) {
        await assert.rejects(first, (err: { code?: string; cause?: { code?: string } }) => (err.code ?? err.cause?.code) === "22012");
      } else {
        await first;
      }
      const done = await bounded(second, "Waiting transaction did not finish after holder released lock") as { pid: number; result: string[] };
      assert.equal(done.pid, waiter);
      return done.result;
    } finally {
      gate.release();
      await Promise.allSettled([first, second]);
      observer.release();
    }
  }

  try {
    verifyDisposablePgIdentity((await pool.query<PgIdentity>(DISPOSABLE_PG_IDENTITY_SQL)).rows, target);
    assert.deepEqual(await Promise.all([db.$count(signals), db.$count(signalCandidates), db.$count(lifecycleEvents), db.$count(paperTrades)]), [0, 0, 0, 0], "requires a fresh, schema-provisioned dedicated test database");

    await suite.test("different symbols cannot spend the same pending risk capacity", async () => {
      const a = plan("CAPACITY1", "AAA", "1h");
      const b = plan("CAPACITY2", "BBB", "4h");
      assert.deepEqual(await competing(a, b), ["Total risk"]);
      assert.deepEqual(await counts(a), [1, 1, 4, 1]);
      assert.deepEqual(await counts(b), [0, 0, 0, 0]);
      await clear();
    });

    await suite.test("a pending H1 reservation excludes a competing H4 plan for the same symbol", async () => {
      const a = plan("PAIR1", "SAME", "1h");
      const b = plan("PAIR2", "SAME", "4h");
      assert.deepEqual(await competing(a, b, { limits: { ...settings, risk: { ...settings.risk, maxTotalRiskPct: 2 } } }), ["One position per pair"]);
      assert.deepEqual(await counts(a), [1, 1, 4, 1]);
      assert.deepEqual(await counts(b), [0, 0, 0, 0]);
      await clear();
    });

    await suite.test("the same plan cannot produce a second signal, lifecycle or reservation", async () => {
      const a = plan("DUPLICATE", "ID", "1h");
      assert.deepEqual(await competing(a, a), ["duplicate"]);
      assert.deepEqual(await counts(a), [1, 1, 4, 1]);
      await clear();
    });

    await suite.test("database error rolls back signal, candidate, lifecycle and reservation while the waiting plan can proceed", async () => {
      const a = plan("ROLLBACK1", "ROLLBACK", "1h");
      const b = plan("ROLLBACK2", "ROLLBACK", "4h");
      assert.deepEqual(await competing(a, b, { rollback: true }), []);
      assert.deepEqual(await counts(a), [0, 0, 0, 0]);
      assert.deepEqual(await counts(b), [1, 1, 4, 1]);
      await clear();
    });
  } finally {
    try { await clear(); } finally { await pool.end(); }
  }
});
