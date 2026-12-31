# V3 Deployment Runbook (Reviewed Configuration — Not Executed)

**Production deployment is strictly prohibited for this task.** The live Render service `confluence-signals` and the protected Supabase project `mimos-chief-of-staff` (`emdvvvwnhnjmdwiylwkd`) were not accessed, modified, migrated, seeded or deployed.

## 1. Prerequisites before any deployment

1. Obtain explicit authorisation and a dedicated always-on hosting account/plan (Render Free sleeps after 15 minutes and its free database expires after 30 days — it cannot guarantee 24/7 scanning).
2. Provision a **new** database. Before any migration or write, prove its identity from non-secret metadata: project identifier, hostname and database name. Never print credentials or connection strings. Do not target `mimos-chief-of-staff` or `emdvvvwnhnjmdwiylwkd`.
3. Confirm `tests/test-db-guard.mts`: ordinary databases must end in `_test`; Supabase requires `ALLOW_TEST_DB_NAME=1` plus an exact `SUPABASE_TEST_PROJECT_REF` match on host/pooler username.
4. Supply real venue fee schedules, account tiers and microstructure adapter implementations before trusting V3 scores in a live paper account.

## 2. Configuration to review

- `deploy/v3/render.v3-blueprint.example.yaml` — separate web + scanner + monitor + maintenance workers on paid always-on plans. This file is a blueprint only; root `render.yaml` is unchanged.
- `scripts/v3-worker.mts` — role-based worker supervisor (`V3_WORKER_ROLE`, `V3_WORKER_PORT`, `V3_HEARTBEAT_MS`, `V3_PRIMARY_VENUE`) with `/health`, `/ready`, graceful SIGTERM/SIGINT shutdown and heartbeats.
- `Dockerfile` and `render.yaml` at the root remain the existing production configuration.

## 3. Startup commands (for a separate environment)

```bash
npm ci --include=dev
npm run typecheck
npm run lint
npm test
npm run build
```

Worker roles:

```bash
V3_WORKER_ROLE=scanner DISABLE_SCHEDULER=0 npx tsx scripts/v3-worker.mts
V3_WORKER_ROLE=monitor DISABLE_SCHEDULER=1 npx tsx scripts/v3-worker.mts
V3_WORKER_ROLE=maintenance DISABLE_SCHEDULER=1 npx tsx scripts/v3-worker.mts
```

Web/API: `npm start` with `DISABLE_SCHEDULER=1` when dedicated scanner workers run.

## 4. Concurrency and restart policy

- Exactly one `scanner` role may run at a time; the existing scheduler's run lock prevents overlapping full scans.
- `monitor` and `maintenance` roles are idempotent and may be restarted freely.
- Kill-switch state must be durable across restarts: use a shared transactional store for multi-replica deployments (local `FileKillSwitchStore` is single-host only).
- Graceful shutdown window is 8 seconds; orchestrator should wait for `/ready` to return 200 before routing traffic.

## 5. Monitoring and alerts

Alert on: `/api/health` and worker `/ready` failures, missing heartbeats, `PROVIDER_UNAVAILABLE`, `CIRCUIT_OPEN`, `STALE_CANDLE`, `STALE_ORDER_BOOK`, `STALE_FUNDING`, `CLOCK_SKEW`, `CROSS_SOURCE_SKEW`, `PRICE_DIVERGENCE`, `CONTRACT_MISMATCH`, `ABNORMAL_SPREAD`, `MISSING_MICROSTRUCTURE`, and `Kill switch active`. Structured JSON log lines never include credentials or headers.

## 6. Rollback

Rollback is a redeploy of the previous commit on the isolated branch/environment; no schema changes were introduced by V3, so no database rollback is required. Preserve kill-switch state and do not auto-reset it during rollback. If a bad setting is suspected, revert V3 candidates to legacy `decideRisk` / `engine/replay.ts` paths, which remain intact.
