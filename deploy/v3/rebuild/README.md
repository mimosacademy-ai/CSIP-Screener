# V3.2 PostgreSQL rebuild — prepared offline, not applied

Scope: branch `development/v3.2-reliability`, Supabase test project `zloevqdrrbenvzorzzgb` only. **Production Aiven is prohibited.** This plan assumes the reported empty `public` schema; no server or schema was inspected. Do not execute the steps below without explicit approval to write to the verified test target.

## Artifacts and dependencies

1. [`0000_v3_2_baseline.sql`](0000_v3_2_baseline.sql) — generated offline from [`src/db/schema.ts`](../../../src/db/schema.ts) with the installed Drizzle Kit 0.31.10. Creates 41 tables, then adds 16 foreign keys and 63 explicitly named indexes. All FK targets already have their referenced primary key at creation. This is a generated SQL artifact for a clean database, not a new Drizzle migration journal.
2. [`drizzle/0001_v3_venue_pin_and_kill_switch.sql`](../../../drizzle/0001_v3_venue_pin_and_kill_switch.sql) — runs after `signals`, `signal_candidates`, and `paper_trades` exist. Adds or confirms the venue-pin columns, installs ten named checks and two indexes, installs three venue immutability triggers, and creates/seeds `v3_kill_switch_state` with its version trigger. Do not change the existing migration for the rebuild.
3. [`verify_v3_2_rebuild.sql`](verify_v3_2_rebuild.sql) — read-only catalog and fresh-state checks (42 tables, four triggers, ten named checks, two indexes, and the inactive singleton). All boolean checks must be true. This does not perform functional trigger tests or establish project identity.

Static comparison found **no collisions** in table, explicitly named index, constraint, function, or trigger names. There are **15 intentional column overlaps** across the three venue-pin tables. The baseline declares them with the same type and nullability; `0001` uses `ADD COLUMN IF NOT EXISTS`, so it does not add duplicate columns. Do not strip those fields from the generated baseline. The comparison does not guarantee compatibility with unexpected objects already on the server.

## Execution plan — future approved session only

1. **Confirm target and access.** Independently verify the connection from the Supabase dashboard for `zloevqdrrbenvzorzzgb`. Use a direct connection or session pooler with TLS and a role allowed to create and own the application objects in `public`; avoid the transaction pooler. Do not load production credentials or rely on a database name such as `postgres` for identity. Do not print the URL. Keep the app and workers stopped. Check that `public` exists and inspect its relations and functions for leftovers; stop on any unexpected object or state. Do not assume that an empty table list rules out leftover functions. Do not alter Supabase-managed schemas or migration history. If the Data API is exposed, resolve grants/RLS before making new application tables visible; these files do not configure API access.
2. **Apply both inputs in one explicit transaction.** Use one verified `psql` session, from the repository root. The following is the future operator sequence, not a command to run now:

   ```text
   \set ON_ERROR_STOP on
   BEGIN;
   SET LOCAL search_path TO public;
   \i deploy/v3/rebuild/0000_v3_2_baseline.sql
   \i drizzle/0001_v3_venue_pin_and_kill_switch.sql
   \i deploy/v3/rebuild/verify_v3_2_rebuild.sql
   ```

3. **Review before commit.** Expect 42 present-table rows, four enabled `BEFORE UPDATE FOR EACH ROW` triggers pointing to the expected `public` functions, ten validated checks, two ready/valid indexes, and `total_rows = 1` / `fresh_inactive_seed_present = true`. Compare the returned trigger, constraint, and index definitions against `0001`. Commit manually only if everything is correct. Otherwise issue `ROLLBACK` or close the session without committing. `ON_ERROR_STOP` stops on SQL errors, but false verification results are not errors and require the operator to roll back. Repeat the read-only verification after commit, before starting any worker.
4. **Keep migration validation separate from E2E.** The current destructive E2E guard rejects the standard Supabase `/postgres` database even for the recognized test project. Do not bypass it. Use an explicitly authorized disposable `_test` database for E2E, and resolve the legacy M15 publication fixture before expecting the H1/H4 publication tests to pass.

## Risks and rollback

- No baseline replay on an existing populated schema: the baseline is intentionally not idempotent and is for a clean target only. Do not replace this plan with `db:push`; it does not run `0001` and can propose unrelated schema synchronization changes.
- `0001` is additive for tables and does not backfill legacy pins. It does replace functions and reinstall three named immutability triggers, and its existence checks do not repair incompatible existing objects. Unexpected objects or a non-fresh latch must be investigated rather than overwritten.
- Before commit, PostgreSQL can roll back both steps together; neither file contains explicit commits or concurrent index builds. After commit, there is no checked-in down migration. Keep a known-good snapshot or recovery point before the rebuild. If a committed build must be undone, use the approved restore or reprovision a separate disposable target; do not issue blanket schema drops, delete migration history, or reset a possibly active latch.

**Readiness:** offline artifacts and name/dependency checks complete. Hosted privileges, catalog state, RLS/grants, and runtime behavior are unverified. No database changes have been attempted.
