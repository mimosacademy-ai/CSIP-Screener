import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client, type ClientConfig, type QueryResult } from "pg";

const PROJECT = "zloevqdrrbenvzorzzgb";
const HOST = `db.${PROJECT}.supabase.co`;
const CONFIRM = `rebuild-empty-public:${PROJECT}`;

class RebuildRefusal extends Error {}

/** No fallback to runtime credentials, dotenv, a pooler, or a configurable target. */
export function stagingConnection(env: NodeJS.ProcessEnv): ClientConfig {
  if (env.CSIP_V3_2_STAGING_CONFIRM !== CONFIRM || env.NODE_ENV === "production" || env.RENDER || env.CI) {
    throw new RebuildRefusal("Requires explicit staging confirmation from an operator shell outside production, Render and CI");
  }
  if (env.PGOPTIONS || env.PGREPLICATION || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new RebuildRefusal("Unsafe PostgreSQL or TLS environment overrides are not allowed");
  }

  let url: URL;
  let password: string;
  try {
    url = new URL(env.CSIP_V3_2_STAGING_DATABASE_URL ?? "");
    password = decodeURIComponent(url.password);
  } catch {
    throw new RebuildRefusal("A valid dedicated staging connection URL is required");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== HOST ||
      (url.port !== "" && url.port !== "5432") || url.username !== "postgres" || !password ||
      url.pathname !== "/postgres" || url.hash || (url.search && url.search !== "?sslmode=verify-full")) {
    throw new RebuildRefusal("Only the allowlisted staging project's direct PostgreSQL endpoint and login are accepted");
  }
  // Pass individual fields, never the URL; driver URL options (e.g. host, sslmode)
  // must not replace the validated endpoint or disable verification.
  return {
    host: HOST, port: 5432, database: "postgres", user: "postgres", password,
    ssl: { rejectUnauthorized: true }, application_name: "csip-v3-2-staging-rebuild",
    connectionTimeoutMillis: 12_000, statement_timeout: 60_000, lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 60_000,
  };
}

const IDENTITY = `SELECT current_database() AS database, current_user AS db_user, session_user AS login,
  NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'off' AS writable`;
const EMPTY = `SELECT EXISTS (
    SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'
      AND has_schema_privilege(n.oid, 'USAGE') AND has_schema_privilege(n.oid, 'CREATE')
  ) AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_depend d
    JOIN pg_catalog.pg_namespace n ON n.oid = d.refobjid AND n.nspname = 'public'
    WHERE d.refclassid = 'pg_catalog.pg_namespace'::regclass
      AND d.classid <> 'pg_catalog.pg_default_acl'::regclass
  ) AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname = 'public'
  ) AS empty_public`;

const dir = new URL("../deploy/v3/rebuild/", import.meta.url);
const paths = [
  new URL("0000_v3_2_baseline.sql", dir),
  new URL("../drizzle/0001_v3_venue_pin_and_kill_switch.sql", import.meta.url),
  new URL("0002_v3_2_backend_only.sql", dir),
  new URL("verify_v3_2_rebuild.sql", dir),
] as const;

type RunSql = (sql: string) => Promise<QueryResult | QueryResult[]>;

function singleRows(result: QueryResult | QueryResult[]) {
  if (Array.isArray(result)) throw new RebuildRefusal("Unexpected database verification result");
  return result.rows;
}

function expectRows(rows: QueryResult["rows"], count: number, column: string): void {
  if (rows.length !== count || rows.some((row) => row[column] !== true)) {
    throw new RebuildRefusal(`Fresh rebuild check failed: ${column}`);
  }
}

/** Fixed SQL only. Call after TLS target validation; never use on a populated database. */
export async function rebuildStaging(run: RunSql): Promise<void> {
  const [baseline, venues, access, verify] = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  await run("BEGIN");
  try {
    // Query only trusted catalogs until the schema is checked; application SQL
    // then creates unqualified objects in public with pg_catalog implicitly first.
    await run("SET LOCAL search_path TO pg_catalog");
    const identity = singleRows(await run(IDENTITY));
    const row = identity[0];
    if (identity.length !== 1 || row.database !== "postgres" || row.db_user !== "postgres" ||
        row.login !== "postgres" || row.writable !== true) {
      throw new RebuildRefusal("Connected database identity or write state does not match the allowlist");
    }
    // Serialize other runs of this tool; operators must also stop the app/workers
    // and keep other administrators from running concurrent DDL.
    expectRows(singleRows(await run("SELECT pg_try_advisory_xact_lock(3242, 702) AS rebuild_lock")), 1, "rebuild_lock");
    expectRows(singleRows(await run(EMPTY)), 1, "empty_public");
    await run("SET LOCAL search_path TO public, pg_temp");

    await run(baseline);
    await run(venues);
    await run(access);
    const results = await run(verify);
    if (!Array.isArray(results) || results.length !== 8) throw new RebuildRefusal("Unexpected rebuild check results");
    expectRows(results[1].rows, 42, "ordinary_table_present");
    expectRows(results[2].rows, 4, "trigger_ready");
    expectRows(results[3].rows, 10, "check_constraint_ready");
    expectRows(results[4].rows, 2, "index_ready");
    expectRows(results[5].rows, 1, "fresh_inactive_seed_present");
    const rights = results[6].rows;
    expectRows(rights, 78, "private_access_ready");
    for (const [kind, count] of [["table", 42], ["sequence", 30], ["function", 2], ["role", 4]] as const) {
      expectRows(rights.filter((entry) => entry.object_type === kind), count, "private_access_ready");
    }
    const future = results[7].rows;
    expectRows(future, 11, "private_access_ready");
    for (const [kind, count] of [["schema", 4], ["owner_membership", 4], ["default_grants", 3]] as const) {
      expectRows(future.filter((entry) => entry.object_type === kind), count, "private_access_ready");
    }
    await run("COMMIT");
  } catch (err) {
    await run("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

async function main(): Promise<void> {
  let client: Client | undefined;
  try {
    if (process.argv.length !== 2) throw new RebuildRefusal("This command accepts no arguments");
    const connection = new Client(stagingConnection(process.env));
    client = connection;
    connection.on("error", () => {
      console.error("V3.2 staging rebuild connection closed unexpectedly; verify the transaction outcome before retrying");
      process.exitCode = 1;
    });
    await connection.connect();
    await rebuildStaging((sql) => connection.query(sql));
    console.log("V3.2 staging rebuild completed and verification passed");
  } catch (err) {
    // Driver errors may contain server replies or connection data. Do not print them.
    console.error(err instanceof RebuildRefusal ? err.message :
      "V3.2 staging rebuild failed. Do not retry until the staging catalog and transaction outcome have been checked.");
    process.exitCode = 1;
  } finally {
    await client?.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
