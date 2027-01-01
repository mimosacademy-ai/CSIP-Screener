/**
 * Reproducible isolated PostgreSQL integration environment (V3.1 P0-F).
 *
 * Uses in-process PGLite (real PostgreSQL engine compiled to WASM) with a
 * per-test disposable database. No remote/protected database is ever touched.
 * Before any write, exact database identity is verified; remote databases
 * require explicit opt-in and must pass the protected-project checks.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { SqlExecutor } from "./postgresKillSwitchStore";

export type DbIdentity = {
  database: string;
  user: string;
  version: string;
  kind: "PGLITE_DISPOSABLE" | "REMOTE_CONFIRMED";
  verifiedAtMs: number;
};

const PROTECTED_MARKERS = ["emdvvvwnhnjmdwiylwkd", "mimos-chief-of-staff", "supabase"];

/** Verify identity before any write. Refuses protected projects and unconfirmed remote DBs. */
export async function verifyDbIdentity(
  exec: SqlExecutor,
  opts: { kind: "PGLITE_DISPOSABLE" | "REMOTE_CONFIRMED"; expectedDatabase?: string; expectedHost?: string } = { kind: "PGLITE_DISPOSABLE" },
): Promise<DbIdentity> {
  const res = await exec.query<{ database: string; user: string; version: string }>(
    "SELECT current_database() AS database, current_user AS user, version() AS version",
  );
  const row = res.rows[0];
  if (!row?.database) throw new Error("Database identity could not be established; refusing writes");
  const lower = `${row.database} ${row.user}`.toLowerCase();
  if (PROTECTED_MARKERS.some((m) => lower.includes(m))) {
    throw new Error("Refusing to connect to a protected database project");
  }
  if (opts.kind === "REMOTE_CONFIRMED") {
    if (process.env.V3_TEST_DB_CONFIRMED !== "1") {
      throw new Error("Remote test database requires V3_TEST_DB_CONFIRMED=1 and verified dedicated identity");
    }
    if (opts.expectedDatabase && row.database !== opts.expectedDatabase) {
      throw new Error(`Database identity mismatch: expected ${opts.expectedDatabase}`);
    }
  }
  return { database: row.database, user: row.user, version: row.version, kind: opts.kind, verifiedAtMs: Date.now() };
}

const TEST_BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "signals" (
  "id" serial PRIMARY KEY,
  "signal_id" text NOT NULL,
  "symbol" text NOT NULL,
  "exchange" text NOT NULL DEFAULT 'BYBIT',
  "provider" text,
  "market_type" text NOT NULL DEFAULT 'USDT_PERPETUAL_LINEAR',
  "direction" text NOT NULL,
  "entry_tf" text NOT NULL,
  "status" text NOT NULL DEFAULT 'SETUP_DETECTED',
  "candle_open_time_ms" bigint NOT NULL,
  "detected_at" timestamptz NOT NULL DEFAULT now(),
  "confirmed_at" timestamptz,
  "last_updated_at" timestamptz NOT NULL DEFAULT now(),
  "trigger_type" text NOT NULL DEFAULT 'BREAKOUT',
  "trigger_price" double precision NOT NULL,
  "entry_zone_low" double precision NOT NULL,
  "entry_zone_high" double precision NOT NULL,
  "entry_price" double precision,
  "current_price" double precision,
  "stop_loss" double precision NOT NULL,
  "invalidation_level" double precision NOT NULL,
  "tp1" double precision NOT NULL,
  "tp2" double precision NOT NULL,
  "tp3" double precision NOT NULL,
  "rr_tp1" double precision NOT NULL,
  "rr_tp2" double precision NOT NULL,
  "rr_tp3" double precision NOT NULL,
  "risk_per_unit" double precision NOT NULL
);
CREATE TABLE IF NOT EXISTS "signal_candidates" (
  "signal_id" text PRIMARY KEY,
  "symbol" text NOT NULL,
  "exchange" text NOT NULL,
  "direction" text NOT NULL,
  "tf" text NOT NULL,
  "state" text NOT NULL,
  "decision" text,
  "reasons" jsonb,
  "consensus" jsonb,
  "gates_passed" boolean NOT NULL DEFAULT false,
  "score" integer NOT NULL,
  "rating" text NOT NULL,
  "regime" text,
  "strategy_version" text NOT NULL,
  "preset_id" text,
  "snapshot_id" text,
  "evaluations" integer NOT NULL DEFAULT 0,
  "expires_at" timestamptz,
  "created_at" timestamptz DEFAULT now(),
  "updated_at" timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "paper_trades" (
  "id" serial PRIMARY KEY,
  "signal_id" text NOT NULL REFERENCES "signal_candidates"("signal_id"),
  "strategy_version" text NOT NULL,
  "preset_id" text,
  "symbol" text NOT NULL,
  "direction" text NOT NULL,
  "tf" text NOT NULL,
  "regime" text,
  "status" text NOT NULL,
  "equity_before" double precision NOT NULL,
  "risk_pct" double precision NOT NULL,
  "quantity" double precision NOT NULL,
  "planned_entry" double precision NOT NULL,
  "planned_stop" double precision NOT NULL,
  "planned_rr" double precision,
  "fill_price" double precision,
  "exit_price" double precision,
  "opened_at" timestamptz,
  "closed_at" timestamptz,
  "outcome" text,
  "gross_pnl" double precision,
  "fees" double precision,
  "slippage" double precision,
  "funding" double precision,
  "net_pnl" double precision,
  "realized_r" double precision,
  "mfe_r" double precision,
  "mae_r" double precision,
  "ambiguous" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz DEFAULT now(),
  CONSTRAINT "paper_trades_signal_unique" UNIQUE ("signal_id")
);
`;

const MIGRATION_PATH = join(process.cwd(), "drizzle", "0001_v3_venue_pin_and_kill_switch.sql");

export type V3TestDb = {
  exec: SqlExecutor;
  raw: PGlite;
  identity: DbIdentity;
  close(): Promise<void>;
};

/** Create a fresh isolated disposable PostgreSQL database with V3.1 migrations applied. */
export async function createV3TestDb(): Promise<V3TestDb> {
  const raw = new PGlite();
  const exec: SqlExecutor = {
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      // PGLite's query() accepts one statement; exec() handles migration scripts.
      if (params === undefined && (sql.match(/;/g)?.length ?? 0) > 1) {
        await raw.exec(sql);
        return { rows: [] as T[] };
      }
      return raw.query<T>(sql, params as never[] | undefined) as Promise<{ rows: T[] }>;
    },
  };
  const identity = await verifyDbIdentity(exec, { kind: "PGLITE_DISPOSABLE" });
  await raw.exec(TEST_BASE_SCHEMA_SQL);
  await raw.exec(readFileSync(MIGRATION_PATH, "utf8"));
  return {
    exec, raw, identity,
    close: async () => { await raw.close(); },
  };
}
