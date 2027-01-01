# V3.1 Worker Operational Readiness (P0-G)

**Status:** implemented in reviewed scripts/config; **not deployed**. No Render, DNS, webhook, cron, production env or protected Supabase resource was modified.

## 1. Worker supervisor (`scripts/v3-worker.mts`)

| Capability | Implementation |
|---|---|
| Startup validation | `V3_WORKER_ROLE` ∈ {scanner, maintenance, monitor}; valid `V3_WORKER_PORT`; `DATABASE_URL` and exact `V3_DATABASE_HOST` hostname pin required before opening a DB connection; protected production project markers rejected |
| Role separation | scanner optionally enables `ensureScheduler()` (unless `DISABLE_SCHEDULER=1`); maintenance runs `workOnce`; monitor evaluates venue health alarms; interleaved ticks are prevented by single-flight |
| Duplicate-job prevention | Per-role PostgreSQL `pg_try_advisory_lock` on a dedicated client plus in-process lease guard; startup fails (exit 1) if another worker holds the lease |
| Liveness / readiness | `/health` (200 while alive), `/ready` (monitor role additionally requires a recent HEALTHY market snapshot; degraded, missing, stale or future-dated observations return 503), `/diagnostics` (bounded to 30 req/min, secret-free `governorDiagnostics()` + last 25 errors) |
| Heartbeats | `V3_HEARTBEAT_MS` ≥ 1000 ms (default 15 s); bounded single-flight tick |
| Bounded memory / requests | Bounded recent-error ring (25), HTTP concurrency cap (32), diagnostics rate cap, no unbounded caches |
| DB connection management | Existing `pg.Pool` (`max: 5`); advisory client released and `pool.end()` awaited on graceful SIGTERM/SIGINT |
| Shutdown | 8 s grace, stops tick timer, closes HTTP server, releases advisory lock, closes pool |
| Logging | Structured JSON events; **never logs `DATABASE_URL`, tokens, headers or credentials** |

## 2. Reviewed deployment configs

- `Dockerfile` (unchanged): Node 22 multi-stage build, non-root `node` user, healthcheck on `/api/health`, schema migrations applied explicitly by operator before startup. Note: plain `npm run build` needs Google Fonts egress in this sandbox; see `KNOWN_LIMITATIONS.md`.
- `render.yaml` (unchanged): live free-tier single-service config; `DISABLE_SCHEDULER=0` for its single web service.
- `deploy/v3/render.v3-blueprint.example.yaml` (reviewed-only): three dedicated worker roles + separate web service with `DISABLE_SCHEDULER=1`, paid standard plans and a separate database. Comments now call out applying `drizzle/0001_v3_venue_pin_and_kill_switch.sql` to a dedicated database first, and enabling `V3_GOVERNOR_ENABLED=1` / `V3_FEE_TIERS_JSON` only after fee tiers are configured.

## 3. Required staging review before any deployment

1. Provision a dedicated staging PostgreSQL database; verify project identity, hostname and database name before connecting. Never target `mimos-chief-of-staff`.
2. Apply `drizzle/0001_v3_venue_pin_and_kill_switch.sql` explicitly (additive nullable columns, new `v3_kill_switch_state` table).
3. Configure `V3_FEE_TIERS_JSON` for the staging account tier and set `V3_GOVERNOR_ENABLED=1`.
4. Start exactly one worker per role; verify `/ready` returns 200 and that a duplicate second worker of the same role fails its advisory lock check.
5. Verify `/diagnostics` has no secrets and check `governorDiagnostics().metrics` and kill-switch state.
6. Run a supervised staging rehearsal of the full pipeline using public read-only exchange data before considering any always-on operation.

None of these staging steps were executed here.


## 4. Review caveat

The monitor worker now polls the configured Binance or Bybit V3 adapter for a timestamped order book and recent aggressor-flow observations. It derives book freshness, flow freshness, future-clock skew, cross-source skew, spread, provider availability and the venue circuit state from those results. Missing, stale or future-dated observations are reported as degraded/unhealthy; worker heartbeat time is never substituted for market-data time. The monitor `/ready` endpoint returns 503 unless the latest market snapshot is HEALTHY and within two heartbeat intervals. Candle and funding freshness are not currently claimed by this monitor, and venues other than Binance/Bybit are rejected explicitly. Live public-exchange behaviour remains unverified until a separately approved live probe.


## 5. Kill-switch persistence safeguards

- The migration seeds the singleton inactive row so strict reads can distinguish a known inactive state from a missing table/row.
- PostgreSQL activation uses an atomic conflict update only when the existing row is inactive, allowing a later breach to reactivate the switch after an authorised CAS reset.
- PostgreSQL reads fail closed when the row/table is missing or malformed; reset writes require the current activation token and explicit recovery metadata.

- Venue pinning is enforced at the database layer as well: CHECK constraints validate JSON/scalar consistency, and update triggers prevent changing or clearing an assigned pin or its scalar identity columns across signals, candidates and paper trades. The PGLite integration suite includes direct-SQL mutation attempts.
