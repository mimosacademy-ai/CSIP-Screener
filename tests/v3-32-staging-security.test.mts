import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { QueryResult } from "pg";
import { rebuildStaging, stagingConnection } from "../scripts/v3-32-staging-rebuild.mts";

// All credentials and URLs below are synthetic. Only PGlite performs SQL.
const project = "zloevqdrrbenvzorzzgb";
const protectedProject = "emdvvvwnhnjmdwiylwkd";
const url = `postgresql://postgres:synthetic-secret@db.${project}.supabase.co:5432/postgres`;
const env = {
  CSIP_V3_2_STAGING_CONFIRM: `rebuild-empty-public:${project}`,
  CSIP_V3_2_STAGING_DATABASE_URL: url,
};

test("checked-in Render build and start paths do not call a database mutator", () => {
  const root = readFileSync(new URL("../render.yaml", import.meta.url), "utf8");
  const example = readFileSync(new URL("../deploy/v3/render.v3-blueprint.example.yaml", import.meta.url), "utf8");
  assert.deepEqual(root.match(/^\s+(?:build|start|preDeploy)Command:.*$/gm)?.map((line) => line.trim()), [
    "buildCommand: npm ci --include=dev && npm run build", "startCommand: npm start",
  ]);
  const exampleCommands = example.match(/^\s+(?:build|start|preDeploy)Command:.*$/gm)?.map((line) => line.trim());
  assert.deepEqual(exampleCommands, [
    "buildCommand: npm ci --include=dev && npm run build", "startCommand: npm start",
    ...Array.from({ length: 3 }, () => [
      "buildCommand: npm ci --include=dev", "startCommand: npx tsx scripts/v3-worker.mts",
    ]).flat(),
  ]);
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(scripts.build, "next build");
  assert.equal(scripts.start, "next start");
  for (const hook of ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "prebuild", "postbuild", "prestart", "poststart"]) {
    assert.equal(scripts[hook], undefined, `Review ${hook} before adding it to the deployment path`);
  }
});

test("staging target is pinned and credentials are not taken from the app environment", () => {
  const config = stagingConnection({ ...env, APP_DATABASE_URL: `postgresql://ignored@db.${protectedProject}.supabase.co/postgres` });
  assert.equal(config.host, `db.${project}.supabase.co`);
  assert.equal(config.database, "postgres");
  assert.equal(config.user, "postgres");
  assert.equal(config.port, 5432);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.connectionString, undefined);
  assert.doesNotThrow(() => stagingConnection({ ...env, CSIP_V3_2_STAGING_DATABASE_URL: `${url}?sslmode=verify-full` }));
  assert.throws(() => stagingConnection({ ...env, CSIP_V3_2_STAGING_DATABASE_URL: undefined, DATABASE_URL: url }));
  assert.throws(() => stagingConnection({ ...env, CSIP_V3_2_STAGING_CONFIRM: "yes" }));
  assert.throws(() => stagingConnection({ ...env, NODE_ENV: "production" }));
  assert.throws(() => stagingConnection({ ...env, RENDER: "true" }));
  assert.throws(() => stagingConnection({ ...env, CI: "true" }));
  assert.throws(() => stagingConnection({ ...env, PGOPTIONS: "-c role=unexpected" }));
  assert.throws(() => stagingConnection({ ...env, PGREPLICATION: "database" }));
  assert.throws(() => stagingConnection({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: "0" }));
});

test("protected, ambiguous and override-bearing URLs are rejected before connecting", () => {
  for (const candidate of [
    url.replace(project, protectedProject), url.replace(project, "abcdefghijklmnopqrst"),
    url.replace(`db.${project}.supabase.co`, "127.0.0.1"),
    url.replace("supabase.co", "supabase.co.example.net"),
    url.replace("supabase.co", "supabase.co."), url.replace(":5432", ":6543"),
    url.replace("/postgres", "/approved_test"), url.replace("//postgres:", "//admin:"),
    url.replace("synthetic-secret", ""), url.replace("synthetic-secret", "%QQ"),
    `postgresql://postgres.${project}:synthetic-secret@aws-0-region.pooler.supabase.com:5432/postgres`,
    `${url}?host=db.${protectedProject}.supabase.co`, `${url}?sslmode=no-verify`,
    `${url}?sslmode=verify-full&options=-c%20role%3Dfoo`, `${url}#fragment`,
  ]) {
    assert.throws(() => stagingConnection({ ...env, CSIP_V3_2_STAGING_DATABASE_URL: candidate }));
  }
  const rejected = spawnSync(process.execPath, ["--import", "tsx", "scripts/v3-32-staging-rebuild.mts"], {
    env: { ...process.env, ...env, CSIP_V3_2_STAGING_DATABASE_URL: `${url}?sslmode=disable` },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(rejected.status, 1, rejected.error?.message);
  assert.match(rejected.stderr, /allowlisted staging|operator shell/);
  assert.doesNotMatch(rejected.stdout + rejected.stderr, /synthetic-secret|postgresql:\/\//);
});

async function withDb(work: (db: PGlite, run: (sql: string) => Promise<QueryResult | QueryResult[]>) => Promise<void>) {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE ROLE authenticator NOINHERIT;
      GRANT anon, authenticated, service_role TO authenticator;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role, authenticator;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role, authenticator;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role, authenticator;`);
    await work(db, async (sql) => {
      const replies = (await db.exec(sql)).map((result) => ({ rows: result.rows }) as QueryResult);
      return replies.length === 1 ? replies[0] : replies;
    });
  } finally {
    await db.close();
  }
}

test("full rebuild denies Data API roles but preserves direct owner operations and refuses replay", async () => {
  await withDb(async (db, run) => {
    await rebuildStaging(run);
    await assert.rejects(rebuildStaging(run), /empty_public/);
    for (const role of ["anon", "authenticated", "service_role", "authenticator"]) {
      await db.exec(`SET ROLE ${role}`);
      await assert.rejects(db.query("SELECT id FROM public.v3_kill_switch_state"), { code: "42501" });
      await assert.rejects(db.query("DELETE FROM public.v3_kill_switch_state"), { code: "42501" });
      await assert.rejects(db.query("SELECT nextval('public.signals_id_seq')"), { code: "42501" });
      await db.exec("RESET ROLE");
    }
    const latch = await db.query("UPDATE public.v3_kill_switch_state SET active = true WHERE id = 1 RETURNING active, version::int");
    assert.deepEqual(latch.rows, [{ active: true, version: 2 }]);
    assert.equal((await db.query("SELECT nextval('public.signals_id_seq')")).rows.length, 1);
  });
});

test("objects created after the rebuild are closed to the Data API roles without an explicit revoke", async () => {
  await withDb(async (db, run) => {
    await rebuildStaging(run);
    const create = "CREATE TABLE public.future_t(id int); CREATE SEQUENCE public.future_s; CREATE FUNCTION public.future_f() RETURNS int LANGUAGE sql AS 'SELECT 1';";
    const denied = async () => {
      for (const role of ["anon", "authenticated", "service_role", "authenticator"]) {
        await db.exec(`SET ROLE ${role}`);
        for (const sql of ["SELECT * FROM public.future_t", "INSERT INTO public.future_t VALUES (1)", "SELECT nextval('public.future_s')", "SELECT public.future_f()"]) {
          await assert.rejects(db.query(sql), { code: "42501" }, `${role}: ${sql}`);
        }
        await db.exec("RESET ROLE");
      }
    };
    await db.exec(create);
    await denied();
    // The two layers hold on their own. First the object grants, with the schema opened again:
    await db.exec("GRANT USAGE ON SCHEMA public TO PUBLIC");
    await denied();
    // then the schema, for objects that another administrator creates with open defaults.
    await db.exec(`REVOKE USAGE ON SCHEMA public FROM PUBLIC; DROP TABLE public.future_t; DROP SEQUENCE public.future_s; DROP FUNCTION public.future_f();
      CREATE ROLE other_admin; GRANT USAGE, CREATE ON SCHEMA public TO other_admin;
      ALTER DEFAULT PRIVILEGES FOR ROLE other_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role, authenticator;
      SET ROLE other_admin; ${create} RESET ROLE;`);
    await denied();
  });
});

test("an API role that can act as the owner fails the rebuild", async () => {
  await withDb(async (db, run) => {
    await db.exec("GRANT postgres TO authenticated");
    await assert.rejects(rebuildStaging(run), /private_access_ready/);
    assert.deepEqual((await db.query("SELECT to_regclass('public.signals') AS app_table")).rows, [{ app_table: null }]);
  });
});

test("a mismatched database identity is refused before any schema changes", async () => {
  const queries: string[] = [];
  await assert.rejects(rebuildStaging(async (sql) => {
    queries.push(sql);
    const rows = sql.includes("current_database()") ? [{ database: "postgres", db_user: "other", login: "other", writable: true }] : [];
    return { rows } as QueryResult;
  }), /identity/);
  assert.equal(queries.length, 4);
  assert.equal(queries.at(-1), "ROLLBACK");
});

test("a stale public routine prevents all schema writes", async () => {
  await withDb(async (db, run) => {
    await db.exec("CREATE FUNCTION public.leftover() RETURNS int LANGUAGE sql AS 'SELECT 1'");
    await assert.rejects(rebuildStaging(run), /empty_public/);
    assert.deepEqual((await db.query("SELECT to_regclass('public.signals') AS app_table, public.leftover() AS retained")).rows,
      [{ app_table: null, retained: 1 }]);
  });
});

test("a failed inherited-privilege check rolls back the baseline and access migration", async () => {
  await withDb(async (db, run) => {
    await db.exec(`CREATE ROLE unexpected_inherited_grantee;
      GRANT unexpected_inherited_grantee TO anon;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO unexpected_inherited_grantee;`);
    await assert.rejects(rebuildStaging(run), /private_access_ready/);
    assert.deepEqual((await db.query("SELECT to_regclass('public.signals') AS app_table")).rows, [{ app_table: null }]);
  });
});
