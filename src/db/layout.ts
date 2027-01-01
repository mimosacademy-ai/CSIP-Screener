/**
 * Does the database have every table and column this version reads? Nothing changes the database at start, so a version
 * that needs a new column must not replace one that works. The host's health check asks this before it lets a new
 * version take over; `npm run db:check` asks it beforehand. Read only.
 */
import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/** Made by drizzle/0001_v3_venue_pin_and_kill_switch.sql, not by the schema. Without it every strict signal is refused. */
const KILL_SWITCH = "v3_kill_switch_state";

export function expectedColumns(): Map<string, string[]> {
  const out = new Map<string, string[]>([[KILL_SWITCH, ["id", "active", "activation_token", "version"]]]);
  for (const t of Object.values(schema) as unknown[]) {
    if (!is(t, PgTable)) continue;
    const c = getTableConfig(t);
    out.set(c.name, c.columns.map((x) => x.name));
  }
  return out;
}

/** Tables and columns that are not there, such as "signals.v3_exchange". A whole table is named once. */
export function missingFrom(live: Array<{ table: string; column: string }>, expected = expectedColumns()): string[] {
  const have = new Map<string, Set<string>>();
  for (const r of live) have.set(r.table, (have.get(r.table) ?? new Set()).add(r.column));
  return [...expected].flatMap(([table, columns]) => {
    const found = have.get(table);
    return found ? columns.filter((c) => !found.has(c)).map((c) => `${table}.${c}`) : [table];
  });
}

type Reader = { execute: (q: ReturnType<typeof sql>) => PromiseLike<{ rows: unknown[] }> };
export async function readLayout(db: Reader): Promise<string[]> {
  const { rows } = await db.execute(sql`select table_name as "table", column_name as "column" from information_schema.columns where table_schema = current_schema()`);
  const missing = missingFrom(rows as Array<{ table: string; column: string }>);
  if (missing.includes(KILL_SWITCH)) return missing;
  const kill = await db.execute(sql`select 1 from v3_kill_switch_state where id = 1`);
  return kill.rows.length ? missing : [...missing, `${KILL_SWITCH} (its one row)`];
}

const g = globalThis as typeof globalThis & { __layout?: { missing: string[]; at: number } };
const AGAIN_MS = 30_000;

/** OK is remembered for as long as the server runs: the layout does not shrink, and a busy database must not be asked each time. */
export async function databaseLayout(db: Reader, now = Date.now()): Promise<{ state: "ok" | "behind"; missing: string[] }> {
  const held = g.__layout;
  if (!held || (held.missing.length && now - held.at > AGAIN_MS)) {
    const missing = await readLayout(db);
    if (missing.length) console.error(JSON.stringify({ at: new Date(now).toISOString(), level: "error", event: "database-layout-behind", missing: missing.slice(0, 20), count: missing.length }));
    g.__layout = { missing, at: now };
  }
  const { missing } = g.__layout!;
  return { state: missing.length ? "behind" : "ok", missing };
}
