-- V3.2 fresh Supabase staging baseline: the app uses direct PostgreSQL, not
-- the Supabase Data API. Apply after 0000 and 0001, in the same transaction.
-- Scope is limited to this application's named objects in public.
DO $access$
DECLARE
  table_name text;
  seq_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'agent_assessments', 'agent_debates', 'agent_events', 'agent_memory',
    'agent_tasks', 'ai_messages', 'ai_tool_audit', 'alerts', 'app_settings',
    'backtest_jobs', 'backtest_results', 'candles', 'exchanges', 'health_events',
    'improvement_proposals', 'instruments', 'lab_reports', 'lifecycle_events',
    'market_snapshots', 'model_invocations', 'paper_trades', 'research_experiments',
    'research_units', 'risk_decisions', 'scan_jobs', 'scan_runs', 'scan_tasks',
    'signal_candidates', 'signal_config_events', 'signal_configs',
    'signal_indicator_snapshots', 'signal_ledger', 'signal_outcomes', 'signals',
    'strategy_events', 'strategy_versions', 'tf_analyses', 'trade_reviews',
    'trader_trades', 'trading_presets', 'validation_runs', 'v3_kill_switch_state'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role, authenticator', table_name);

    FOR seq_name IN
      SELECT seq.relname
      FROM pg_catalog.pg_depend dep
      JOIN pg_catalog.pg_class seq ON seq.oid = dep.objid AND seq.relkind = 'S'
      JOIN pg_catalog.pg_namespace ns ON ns.oid = seq.relnamespace AND ns.nspname = 'public'
      WHERE dep.classid = 'pg_catalog.pg_class'::regclass
        AND dep.refclassid = 'pg_catalog.pg_class'::regclass
        AND dep.refobjid = format('public.%I', table_name)::regclass
        AND dep.refobjsubid > 0 AND dep.deptype IN ('a', 'i')
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE public.%I FROM PUBLIC, anon, authenticated, service_role, authenticator', seq_name);
    END LOOP;
  END LOOP;
END;
$access$;

REVOKE ALL PRIVILEGES ON FUNCTION public.v3_immutable_venue_pin(), public.v3_kill_switch_touch()
  FROM PUBLIC, anon, authenticated, service_role, authenticator;

-- Without USAGE the API roles cannot reach any object in public, including one
-- that a later migration creates, whoever creates it and whatever it grants.
REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role, authenticator;

-- Second layer: new objects of this owner no longer grant anything to them.
-- Default privileges belong to the role that creates the object. Those of other
-- roles (a hosted platform's own administrator, for example) cannot be changed
-- from here; the missing schema USAGE above is what covers their objects.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL PRIVILEGES ON TABLES FROM PUBLIC, anon, authenticated, service_role, authenticator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL PRIVILEGES ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role, authenticator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL PRIVILEGES ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role, authenticator;
-- PostgreSQL's built-in EXECUTE for PUBLIC can only be removed without IN SCHEMA.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- Intentionally no API policies or new grants. The trusted table owner retains
-- direct SQL access.
