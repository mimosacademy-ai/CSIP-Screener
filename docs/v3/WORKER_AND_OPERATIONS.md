# V3 Worker and Operations

**Implemented in:** `scripts/v3-worker.mts`, `src/lib/v3/rateGovernance.ts`, `src/lib/v3/scannerPerformance.ts`, `src/lib/v3/venue.ts`; reviewed-only blueprint `deploy/v3/render.v3-blueprint.example.yaml`. Root `render.yaml` and `Dockerfile` were **not** modified.

## 1. Baseline operational constraints

`render.yaml` defines a single free `confluence-signals` web service (`DISABLE_SCHEDULER=0`, `npm start`, health `/api/health`) and a free `confluence-db` Postgres database. Render Free plans sleep after 15 minutes without visitors and free databases expire after 30 days. **Render Free does not provide guaranteed 24/7 execution.** `src/instrumentation.ts` starts the existing scheduler in the Node runtime on boot; `DISABLE_SCHEDULER=1` disables it on extra web replicas.

## 2. V3 24/7 worker responsibilities (reviewed configuration)

`scripts/v3-worker.mts` provides role-separated supervisors selected by `V3_WORKER_ROLE`:
1. `scanner` — calls `ensureScheduler()` from `engine/scheduler.ts` (the authoritative scan scheduler) and emits heartbeats.
2. `monitor` — emits periodic venue health evaluations and heartbeats.
3. `maintenance` — calls `workOnce()` from `ops/clock.ts` idempotently.

All roles bind an HTTP health/readiness server (`/health`, `/ready`) to `0.0.0.0:$V3_WORKER_PORT` (default 3100) and handle `SIGTERM`/`SIGINT` with an 8-second graceful shutdown window. Heartbeats are structured JSON lines with ticks, error count and last tick timestamp. Jobs are idempotent under restart because they delegate to the existing scheduler and operations clock.

**Environment variables:** `V3_WORKER_ROLE`, `V3_WORKER_PORT`, `V3_HEARTBEAT_MS`, `V3_PRIMARY_VENUE`, `DISABLE_SCHEDULER`, `DATABASE_URL`, `APP_PASSWORD`, `MCP_AUTH_TOKEN`. No exchange API keys are used.

## 3. Request governance

`RequestGovernor` implements per-venue weighted minute budgets, endpoint-specific limits, in-flight caps, exponential backoff with jitter, `Retry-After` handling, HTTP 418/429 cooldown (418 base 5 minutes, capped at 24h), circuit breaker (`CLOSED|OPEN|HALF_OPEN`), failure classification, a single recovery probe in `HALF_OPEN`, and a `healthScore`. It is pure and injectable; it does not send requests. The existing `providers/http.ts` token bucket, `x-mbx-used-weight-1m` accounting and persisted pauses remain active. The governor is wired through `providers/http.ts` and the Binance provider when `V3_GOVERNOR_ENABLED=1` (or when the hook is explicitly set). The V3 Binance/Bybit adapters use the governed transport directly. This is opt-in by default; mocked transport tests verify routing, retry ownership, 418/429 cooldown and diagnostics. Live exchange behaviour remains unverified in this sandbox.

## 4. Scanner efficiency and benchmark

`BoundedCache` (TTL + LRU + explicit invalidation), `RequestDeduplicator` (in-flight dedup), `scanPooled` (bounded concurrency via `pooledMap`) and `benchmarkWorkload` are implemented in `src/lib/v3/scannerPerformance.ts`. Reproducible offline benchmark on 24 tasks / 6 distinct keys / concurrency 4 runs inside `test:v3-operations`; the baseline implementation already had `__candleCache`, indicator frame fingerprints and bounded `pooledMap`. No unbounded caches or unbounded parallel requests are introduced.

## 5. Venue pinning and alarms

`pinVenue`, `sameVenue`, `assertSameVenue`, `checkVenueConsistency` and `evaluateVenueHealth` enforce exact exchange/instrument/market-type identity and emit alarms for provider unavailable, circuit open, stale candle/book/funding, clock skew, cross-source skew, price divergence, contract mismatch, abnormal spread and missing microstructure features. Existing `providers/registry.ts` caches candles by provider and `engine/btcGuard.ts` rejects candles from another provider; the V3 pin and alarm layer is not yet enforced on live signal rows/positions in the database (see `KNOWN_LIMITATIONS.md`).

## 6. Deployment procedure (not executed here)

1. Provision paid always-on infrastructure with a dedicated database; verify project identifier, hostname and database name before any migration or write.
2. Apply reviewed schema separately from build and startup. For the allowlisted fresh V3.2 Supabase staging project, follow the [staging rebuild](../../deploy/v3/rebuild/README.md) rather than `db:push`. E2E setup remains separate and is not authorized by the rebuild.
3. Deploy the web service with `DISABLE_SCHEDULER=1` and each worker role as a separate always-on process.
4. Verify `/api/health` and worker `/ready` endpoints, heartbeat interval, circuit state and kill-switch state.
5. Configure operational alerts for `PROVIDER_UNAVAILABLE`, `CIRCUIT_OPEN`, `STALE_*`, `CLOCK_SKEW`, `CROSS_SOURCE_SKEW`, `CONTRACT_MISMATCH`, `MISSING_MICROSTRUCTURE` and `Kill switch active`.

No production service, environment variable, DNS record, webhook, scheduled job or protected database was changed by this upgrade.
