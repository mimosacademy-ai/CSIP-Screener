# V3 Deployment Runbook (Reviewed Configuration — Not Executed)

**Production deployment is strictly prohibited for this task.** The live Render service `confluence-signals` and the protected Supabase project `mimos-chief-of-staff` (`emdvvvwnhnjmdwiylwkd`) were not accessed, modified, migrated, seeded or deployed.

## 1. Prerequisites before any deployment

1. Obtain explicit authorisation and a dedicated always-on hosting account/plan (Render Free sleeps after 15 minutes and its free database expires after 30 days — it cannot guarantee 24/7 scanning).
2. Provision a **new** database. Before any migration or write, prove its identity from non-secret metadata: project identifier, hostname and database name. Never print credentials or connection strings. Do not target `mimos-chief-of-staff` or `emdvvvwnhnjmdwiylwkd`.
3. E2E setup is separate: its destructive guard requires an explicitly authorized disposable `_test` database and matching connected identity. Do not run it against the Supabase staging `/postgres` database.
4. Apply reviewed migrations outside build and startup. The [V3.2 rebuild](../../deploy/v3/rebuild/README.md) applies baseline, venue pinning/kill switch and backend-only access controls only to the allowlisted empty Supabase staging database. It is not an upgrade path for a populated database.
5. Supply explicit operator account tiers via `V3_FEE_TIERS_JSON` and enable `V3_GOVERNOR_ENABLED=1` after reviewing budgets; otherwise public baseline/conservative fee fallbacks and ungoverned legacy HTTP apply.
6. Verify real Binance USD-M and Bybit linear public feeds in staging before trusting V3 scores in a live paper account.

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
- `scripts/v3-worker.mts` acquires a per-role PostgreSQL advisory lock on a dedicated client; a second worker of the same role fails startup (`/ready` never becomes 200). Do not disable this lock.
- Kill-switch state must use `PostgresKillSwitchStore` backed by `v3_kill_switch_state` (atomic activation, CAS reset, fail-closed `loadStrict()`); local `FileKillSwitchStore` is single-host only and must not be used with multiple replicas. New entries fail closed when kill-switch state is unknown; protective exits and monitoring remain available.
- Graceful shutdown window is 8 seconds; orchestrator should wait for `/ready` to return 200 before routing traffic.

## 5. Monitoring and alerts

Alert on: `/api/health` and worker `/ready` failures, missing heartbeats, `PROVIDER_UNAVAILABLE`, `CIRCUIT_OPEN`, `STALE_CANDLE`, `STALE_ORDER_BOOK`, `STALE_FUNDING`, `CLOCK_SKEW`, `CROSS_SOURCE_SKEW`, `PRICE_DIVERGENCE`, `CONTRACT_MISMATCH`, `ABNORMAL_SPREAD`, `MISSING_MICROSTRUCTURE`, and `Kill switch active`. Structured JSON log lines never include credentials or headers.

## 6. Rollback

Rollback is a redeploy of the previous commit on the isolated branch/environment. V3.1 introduced additive nullable venue-pin columns and the `v3_kill_switch_state` table; leave them in place during rollback (no destructive DROP), preserve kill-switch state and do not auto-reset it. Preserve kill-switch state and do not auto-reset it during rollback. If a bad setting is suspected, revert V3 candidates to legacy `decideRisk` / `engine/replay.ts` paths, which remain intact.
