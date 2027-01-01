-- Read-only verification for the initial rebuild, before any worker starts.
-- Run in the same transaction as the rebuild before committing. Review every
-- result: all checks must be true; a false result is not itself a SQL error.
-- These values do not establish the Supabase project identity. Verify that
-- separately from the connection target before running any SQL.
SELECT current_database() AS database_name,
       current_schema() AS default_schema,
       current_setting('search_path') AS search_path,
       current_setting('server_version') AS server_version;

-- All 41 generated baseline tables plus the migration-only kill-switch table.
WITH expected(table_name) AS (VALUES
  ('agent_assessments'), ('agent_debates'), ('agent_events'), ('agent_memory'),
  ('agent_tasks'), ('ai_messages'), ('ai_tool_audit'), ('alerts'), ('app_settings'),
  ('backtest_jobs'), ('backtest_results'), ('candles'), ('exchanges'), ('health_events'),
  ('improvement_proposals'), ('instruments'), ('lab_reports'), ('lifecycle_events'),
  ('market_snapshots'), ('model_invocations'), ('paper_trades'), ('research_experiments'),
  ('research_units'), ('risk_decisions'), ('scan_jobs'), ('scan_runs'), ('scan_tasks'),
  ('signal_candidates'), ('signal_config_events'), ('signal_configs'),
  ('signal_indicator_snapshots'), ('signal_ledger'), ('signal_outcomes'), ('signals'),
  ('strategy_events'), ('strategy_versions'), ('tf_analyses'), ('trade_reviews'),
  ('trader_trades'), ('trading_presets'), ('validation_runs'), ('v3_kill_switch_state')
)
SELECT e.table_name, COALESCE(c.relkind = 'r', false) AS ordinary_table_present
FROM expected e
LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = e.table_name
ORDER BY e.table_name;

WITH expected(table_name, trigger_name, function_name) AS (VALUES
  ('signals', 'signals_v3_venue_pin_immutable', 'v3_immutable_venue_pin'),
  ('signal_candidates', 'signal_candidates_v3_venue_pin_immutable', 'v3_immutable_venue_pin'),
  ('paper_trades', 'paper_trades_v3_venue_pin_immutable', 'v3_immutable_venue_pin'),
  ('v3_kill_switch_state', 'v3_kill_switch_version', 'v3_kill_switch_touch')
)
SELECT e.table_name, e.trigger_name,
       -- tgtype = ROW (1) + BEFORE (2) + UPDATE (16).
       COALESCE(t.tgenabled IN ('O', 'A') AND t.tgtype = 19
         AND p.proname = e.function_name AND fn.nspname = 'public', false) AS trigger_ready,
       pg_catalog.pg_get_triggerdef(t.oid) AS installed_definition
FROM expected e
LEFT JOIN pg_catalog.pg_trigger t
  ON t.tgrelid = pg_catalog.to_regclass('public.' || e.table_name)
 AND t.tgname = e.trigger_name AND NOT t.tgisinternal
LEFT JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = p.pronamespace
ORDER BY e.table_name;

WITH expected(table_name, constraint_name) AS (VALUES
  ('signals', 'signals_v3_exchange_consistent'),
  ('signals', 'signals_v3_venue_pin_complete'),
  ('signals', 'signals_v3_venue_pin_matches_json'),
  ('signals', 'signals_v3_pin_matches_row'),
  ('signal_candidates', 'signal_candidates_v3_venue_pin_complete'),
  ('signal_candidates', 'signal_candidates_v3_venue_pin_matches_json'),
  ('signal_candidates', 'signal_candidates_v3_pin_matches_row'),
  ('paper_trades', 'paper_trades_v3_venue_pin_complete'),
  ('paper_trades', 'paper_trades_v3_venue_pin_matches_json'),
  ('paper_trades', 'paper_trades_v3_pin_matches_symbol')
)
SELECT e.table_name, e.constraint_name,
       COALESCE(c.contype = 'c' AND c.convalidated, false) AS check_constraint_ready,
       pg_catalog.pg_get_constraintdef(c.oid) AS installed_definition
FROM expected e
LEFT JOIN pg_catalog.pg_constraint c
  ON c.conrelid = pg_catalog.to_regclass('public.' || e.table_name)
 AND c.conname = e.constraint_name
ORDER BY e.table_name, e.constraint_name;

WITH expected(table_name, index_name) AS (VALUES
  ('signals', 'signals_v3_venue_idx'),
  ('paper_trades', 'paper_trades_v3_venue_idx')
)
SELECT e.table_name, e.index_name,
       COALESCE(i.indisready AND i.indisvalid, false) AS index_ready,
       pg_catalog.pg_get_indexdef(i.indexrelid) AS installed_definition
FROM expected e
LEFT JOIN pg_catalog.pg_index i
  ON i.indrelid = pg_catalog.to_regclass('public.' || e.table_name)
 AND i.indexrelid = pg_catalog.to_regclass('public.' || e.index_name)
ORDER BY e.table_name;

-- This assertion is for a fresh rebuild only. Do not reset a live latch to
-- make the check pass. The query never reads or prints the activation token.
SELECT count(*) AS total_rows,
       count(*) = 1 AND count(*) FILTER (
         WHERE id = 1 AND active IS FALSE AND version = 1 AND updated_at_ms = 0
           AND activated_at_ms IS NULL AND activation_token IS NULL
       ) = 1 AS fresh_inactive_seed_present
FROM public.v3_kill_switch_state;

-- Verifies the effective backend-only policy (including inherited grants), not
-- just relrowsecurity. Run as the same direct database owner used for the rebuild.
WITH api_roles(role_name) AS (VALUES
  ('anon'), ('authenticated'), ('service_role'), ('authenticator')
), roles AS (
  SELECT role_name, pg_catalog.to_regrole(role_name)::oid AS oid FROM api_roles
), relations AS (
  SELECT c.* FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'S')
), trigger_functions AS (
  SELECT p.* FROM pg_catalog.pg_proc p
  WHERE p.oid IN (pg_catalog.to_regprocedure('public.v3_immutable_venue_pin()'),
                  pg_catalog.to_regprocedure('public.v3_kill_switch_touch()'))
)
SELECT 'role' AS object_type, role_name AS object_name, oid IS NOT NULL AS private_access_ready
FROM roles
UNION ALL
SELECT 'table', c.relname,
       c.relrowsecurity AND NOT c.relforcerowsecurity
       AND c.relowner = (current_user::regrole)::oid
       AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)
       AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = 0)
       AND NOT EXISTS (
         SELECT FROM pg_catalog.pg_attribute attr, LATERAL pg_catalog.aclexplode(attr.attacl) a
         WHERE attr.attrelid = c.oid AND attr.attnum > 0 AND NOT attr.attisdropped AND a.grantee = 0
       )
       AND NOT EXISTS (
         SELECT FROM roles r WHERE pg_catalog.has_table_privilege(r.oid, c.oid,
           'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER' ||
           CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ', MAINTAIN' ELSE '' END)
           OR pg_catalog.has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
       )
FROM relations c WHERE c.relkind = 'r'
UNION ALL
SELECT 'sequence', c.relname,
       c.relowner = (current_user::regrole)::oid
       AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = 0)
       AND NOT EXISTS (
         SELECT FROM roles r WHERE pg_catalog.has_sequence_privilege(r.oid, c.oid, 'USAGE, SELECT, UPDATE')
       )
FROM relations c WHERE c.relkind = 'S'
UNION ALL
SELECT 'function', p.proname,
       p.proowner = (current_user::regrole)::oid AND NOT p.prosecdef
       AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(
         COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE a.grantee = 0)
       AND NOT EXISTS (SELECT FROM roles r WHERE pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE'))
FROM trigger_functions p
ORDER BY object_type, object_name;

-- Access to objects that do not exist yet: no way into the schema, no role that
-- acts as the owner, and no default grant on what this owner creates next.
WITH RECURSIVE api_roles(role_name) AS (VALUES
  ('anon'), ('authenticated'), ('service_role'), ('authenticator')
), roles AS (
  SELECT role_name, pg_catalog.to_regrole(role_name)::oid AS oid FROM api_roles
), reachable(oid) AS (
  SELECT oid FROM roles
  UNION
  SELECT m.roleid FROM pg_catalog.pg_auth_members m JOIN reachable r ON m.member = r.oid
), owner AS (
  SELECT (current_user::regrole)::oid AS oid
), own_defaults AS (
  SELECT d.defaclobjtype, d.defaclnamespace, d.defaclacl FROM pg_catalog.pg_default_acl d
  WHERE d.defaclrole = (SELECT oid FROM owner)
    AND (d.defaclnamespace = 0 OR d.defaclnamespace = 'public'::regnamespace)
)
SELECT 'schema' AS object_type, role_name AS object_name,
       COALESCE(NOT pg_catalog.has_schema_privilege(oid, 'public'::regnamespace::oid, 'USAGE, CREATE'), false) AS private_access_ready
FROM roles
UNION ALL
SELECT 'owner_membership', role_name,
       COALESCE(NOT pg_catalog.pg_has_role(oid, (SELECT oid FROM owner), 'MEMBER'), false)
FROM roles
UNION ALL
SELECT 'default_grants', kind.label, NOT EXISTS (
  SELECT FROM own_defaults d, LATERAL pg_catalog.aclexplode(d.defaclacl) a
  WHERE d.defaclobjtype = kind.code AND (a.grantee = 0 OR a.grantee IN (SELECT oid FROM reachable))
) AND (kind.code <> 'f' OR EXISTS (
  -- No row here means the built-in default, which lets PUBLIC execute.
  SELECT FROM own_defaults d WHERE d.defaclobjtype = 'f' AND d.defaclnamespace = 0
))
FROM (VALUES ('tables', 'r'::"char"), ('sequences', 'S'::"char"), ('functions', 'f'::"char")) AS kind(label, code)
ORDER BY object_type, object_name;
