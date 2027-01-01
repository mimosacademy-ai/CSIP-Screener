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
