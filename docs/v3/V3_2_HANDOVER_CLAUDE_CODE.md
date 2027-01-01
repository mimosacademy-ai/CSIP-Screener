# V3.2 reliability — handover to Claude Code (2027-01-01)

Branch: `development/v3.2-reliability`. Last fully-green pushed commit:
`bbaa81c80f6770de47a586f0e2ccec56c8df8616` (parent `2384495015f8b23f2b5d822af5f06bc9ccbdbe97`).

**A WIP handover commit may exist on top of `bbaa81c`. It is NOT fully verified: the
real-PostgreSQL H1/H4 E2E is still red. Do not claim staging acceptance and do not
push/merge/deploy without explicit user approval. Push only
`development/v3.2-reliability`, never `main`.**

**Update 2027-01-01 (Claude Code):** §5-A, §5-B, §5-C and §5-D are done; results and
new findings are in [V3_2_P0_REMEDIATION_REPORT.md](V3_2_P0_REMEDIATION_REPORT.md).
The state described below is the one before that work.

---

## 1. Hard constraints (unchanged)

- Work only on `development/v3.2-reliability`; never merge into `main`.
- No push / merge / deploy / Render resume / hosted migration / production config or
  credential use / live trading without explicit approval.
- Never connect to Supabase (`...supabase.co`) or Aiven (`...aivencloud.com`) for
  destructive tests. Destructive E2E is loopback PostgreSQL `_test` / `_race_test` only.
- Do **not** lower the 70 score threshold, the 55% measured-weight minimum, the 25% BTC
  exposure cap, the 2% stress budget, or any approval/RLS guard. Fixture data may be made
  deterministic and strong, but it must stay explicitly labelled
  `SYNTHETIC_FIXTURE` / `RECORDED_PROVIDER`; never relabel it `LIVE_PROVIDER`.
- The empty local file `New Text Document.txt` is scratch — never commit it.
- Commit identity used previously: `OpenCode Review Agent <opencode-review@example.invalid>`.

## 2. Local PostgreSQL is already provisioned (this machine)

No Docker / WSL / Chocolatey / admin rights exist. A portable PostgreSQL 16.4 was
downloaded and initialized as the current (non-admin) user:

- Binaries: `C:\Users\abu.razak\AppData\Local\Temp\opencode\pg16\pgsql\bin`
- Data dir: `C:\Users\abu.razak\AppData\Local\Temp\opencode\pgdata`
- Log: `C:\Users\abu.razak\AppData\Local\Temp\opencode\pg.log`
- Port / host: `127.0.0.1:5432` (trust auth locally; role `csip`, superuser of these DBs)
- **Caveat:** everything is under the user Temp dir; a Windows temp cleanup can remove it.
  If `psql` cannot connect, re-create with the commands in §8.

Databases (all owned by `csip`, schema pushed via `drizzle-kit push` + explicit
`drizzle/0001_v3_venue_pin_and_kill_switch.sql`):

| Database | Purpose | State |
|---|---|---|
| `csip_test` | destructive H1/H4 E2E (truncates) | schema 42 tables + 0001 seed; E2E truncates at start |
| `csip_race_test` | multi-session race/rollback | schema 42 + seed; race suite requires empty 4 tables at start |
| `csip_rebuild_test` | rebuild SQL / security lab | roles `anon/authenticated/service_role/authenticator` + Supabase-like default ACLs; **full rebuild already applied and committed** (not replayable — drop/recreate for another run) |

URLs (password is the synthetic placeholder `synthetic-secret`; trust ignores it):

```
postgresql://csip:synthetic-secret@127.0.0.1:5432/csip_test?sslmode=disable
postgresql://csip:synthetic-secret@127.0.0.1:5432/csip_race_test?sslmode=disable
```

Node: every npm command needs the portable Node first on PATH:

```powershell
$env:PATH = "C:\Users\abu.razak\Downloads\Modul Personal Task\node-v24.21.0-win-x64;$env:PATH"
```

Stop / start the server when needed:

```powershell
$bin='C:\Users\abu.razak\AppData\Local\Temp\opencode\pg16\pgsql\bin'
& "$bin\pg_ctl.exe" -D C:\Users\abu.razak\AppData\Local\Temp\opencode\pgdata status
& "$bin\pg_ctl.exe" -D C:\Users\abu.razak\AppData\Local\Temp\opencode\pgdata stop
& "$bin\pg_ctl.exe" -D C:\Users\abu.razak\AppData\Local\Temp\opencode\pgdata -l C:\Users\abu.razak\AppData\Local\Temp\opencode\pg.log -o "-p 5432 -h 127.0.0.1 -c listen_addresses=127.0.0.1 -c fsync=off -c full_page_writes=off" -w start
```

## 3. Evidence already captured this session

### 3.1 Real PostgreSQL race/rollback suite — PASS (actual output)

Command (PowerShell):

```powershell
$env:CSIP_E2E_PG_RACE='1'
$env:CSIP_E2E_PG_RACE_DATABASE_URL='postgresql://csip:synthetic-secret@127.0.0.1:5432/csip_race_test?sslmode=disable'
$env:CSIP_E2E_PG_RACE_DISPOSABLE_TARGET='127.0.0.1:5432/csip_race_test'
$env:DISABLE_SCHEDULER='1'; $env:NEXT_TELEMETRY_DISABLED='1'
npm run test:e2e:race
```

Result on PG 16.4: **7 tests / 7 pass / 0 fail / 0 skipped**, duration ~1.7 s.
The four real-session cases passed: same-symbol capacity exclusion, H1 reservation
excludes competing H4 same symbol, duplicate plan idempotency, and a real
`select 1/0` error rolling back all four writes while the waiting session proceeds.
The two guard tests (URL policy, Supabase/Aiven rejection) also pass without a DB.

### 3.2 Rebuild SQL on real PostgreSQL — current migration set verifies

Applied `0000_v3_2_baseline.sql` + `drizzle/0001...sql` + `0002...sql` +
`verify_v3_2_rebuild.sql` to `csip_rebuild_test` in one `psql --single-transaction`
(which committed because verification is read-only and `ON_ERROR_STOP=1`).

- `verify` output: **0 false boolean rows**.
- Catalog counts: **42 base tables, 4 non-internal triggers, 11 check constraints
  (the 10 named V3 checks all true), 107 indexes total (the 2 named V3 indexes true),
  `v3_kill_switch_state` has exactly 1 row `active=false`.**
- `information_schema.role_table_grants` for the four API roles in public: **0**.
- **Demonstrated remaining gap (blocker #5):** all four API roles still have schema
  `USAGE`; there are **44** `pg_default_acl` entries granting them future objects; and a
  newly created `public.future_probe` was SELECT-able by an API role. This is exactly
  what the migration extension in §5 must close.

### 3.3 Offline suites on the WIP tree — PASS

After the uncommitted changes in §4: `npm run typecheck` exit 0;
`npm run test:v3-32` = 70 + 22 + 14 + 6 all pass;
`npm run test:v3-32-staging-security` = 7/7 pass. A full `npm test` was started on the
WIP tree with the unreachable placeholder URL; check
`%LOCALAPPDATA%\Temp\opencode\csip-handover-full.log` for the final result.

## 4. Uncommitted WIP changes (the handover code)

Modified:

- `src/lib/providers/productionEvidence.ts` — added `setVenueEvidenceSeamForTests`
  (env-gated by `CSIP_E2E_FIXTURE_EVIDENCE=1`); a seam may only return non-`LIVE_PROVIDER`
  origins; null falls through to the live loader.
- `src/lib/engine/approvalPipeline.ts` — approval `mode` is derived from evidence origin
  (`LIVE_PROVIDER` → PRODUCTION; recorded/fixture → RESEARCH), mirroring
  `src/lib/v3/replayEngine.ts` (~line 231). Live loader always returns `LIVE_PROVIDER`,
  so production behaviour is unchanged.
- `src/lib/v3/productionApproval.ts` — `ProductionApprovalOutcome` gained
  `evidenceOrigin` and `approvalMode`; both are persisted into the decision context
  (`buildDecisionContext`: `approvalMode`, `evidenceOrigin` keys).
- `src/lib/engine/v3scanner.ts` — `v3-publication-withheld` log now includes mode,
  origin, score, measured weight and per-family provenance/value (secret-free).
- `tests/e2e.test.mts` — installs the seam; deterministic trending candles; wider
  fixture ladder (entry 100 / stop 98 / targets 102,106,110 → RR 1,3,5; `netRr` 4.6);
  fixture account risk 0.2% (stricter than the 0.5% default so the tight synthetic stop
  does not create an unrealistic notional that the real 25% BTC cap rejects); flow
  timestamps refreshed at publish; lifecycle stop prints moved 98.9 → 97.9; card
  assertion updated to `firstStop === 98`, `rr.join() === "1,3,5"`; richer failure detail.
- `tests/v3-32-e2e-evidence.mts` (new) — builds Bybit-shaped OI / recent-trade /
  liquidation observations through the **real** `createBybitV3Adapter` with a
  deterministic in-memory transport + fake socket, labelled `SYNTHETIC_FIXTURE`.

## 5. Remaining work, in priority order

### P0-A — Finish the positive H1/H4 E2E (blocker #2). Current state: panel + BTC guard pass; V3 approval still rejects.

Run:

```powershell
$env:DATABASE_URL='postgresql://csip:synthetic-secret@127.0.0.1:5432/csip_test?sslmode=disable'
$env:APP_DATABASE_URL=$env:DATABASE_URL
$env:CSIP_E2E_DISPOSABLE_TARGET='127.0.0.1:5432/csip_test'
$env:CSIP_E2E_FIXTURE_EVIDENCE='1'
$env:DISABLE_SCHEDULER='1'; $env:NEXT_TELEMETRY_DISABLED='1'
npm run test:e2e
```

Latest run log: `%LOCALAPPDATA%\Temp\opencode\csip-e2e-run4.log` (runs 1–4 alongside).
Run-4 withheld vetoes (H1 and H4), with the new family dump:

- Score **42.09 (1h) / 41.23 (4h)**, threshold 70. Families:
  `PRICE_STRUCTURE:MISSING`, `TREND_MOMENTUM:MEASURED≈0.9–1`,
  `DERIVATIVES_POSITIONING:1`, `AGGRESSOR_FLOW:0.98`, `LIQUIDITY_ORDERBOOK:0`,
  `FUNDING_BASIS:0.1`, `LIQUIDATION_STRESS:1`, `VOLATILITY_REGIME:-0.15`.
- `PRICE_STRUCTURE` is MISSING because `productionFamilyEvidence` requires
  `isNum(leg.close) && leg.features.swing !== "UNKNOWN"`
  (`src/lib/v3/productionApproval.ts` ~line 185). The approval leg is
  `mtf.analyses[tf].legs[direction]` (`approvalPipeline.ts` ~line 194) — the E2E's
  `change(snap)` only mutates the **panel snapshot**, not the MTF leg.
- `VOLATILITY_REGIME` is -0.15 because the real `leg.features.atrRank` is outside
  [20,90] (the smooth trend has low ATR rank).

Recommended deterministic fix (do NOT touch thresholds): in `tests/e2e.test.mts`
`setup()`, after `analyzeMultiTimeframe`, normalize the LONG leg of the target
timeframe to the proven strong fixture leg — copy the shape from
`tests/v3-32-reliability.test.mts` `makeFacts()` (~lines 186–198: `ema.side=1`,
`smc.trendAgrees/choch`, `macd.agrees/expanding`, `asi.agrees/rising`,
`features.swing="HH_HL"`, `rangePos≈0.2`, `emaStack=1`, `slopeAtr=2`, `rsi≈70`,
`atrRank=50`) and set `leg.close` near 100. Treat this as an explicit stand-in
market-structure seam (same category as the existing snapshot overrides); add a comment
that it is synthetic. This should turn PRICE_STRUCTURE MEASURED positive and
VOLATILITY +0.25. Re-run and read the new family dump.

- `BLENDED_RR` still fails: run4 `1h 1.265 < 2` (expectancy +0.10),
  `4h 0.275 < 2.5` (expectancy -0.57). The E2E uses the **effective presets**
  (`getEffectiveSettings`): intraday `minRiskReward=2`, swing `2.5`
  (`src/lib/config.ts` ~511/535), whereas the offline reliability fixture uses
  `DEFAULT_SETTINGS.minRiskReward=1.5`. The blended model
  (`src/lib/v3/blendedRR.ts`, conservative `DEFAULT_PROBABILITIES`) weights stop/gap/time
  exits heavily, so a 1/3/5 ladder is insufficient at the stricter preset floors.
  Compute a ladder that clears with a scratch `tsx` script calling
  `blendedExpectedNetR`/`buildProductionApprovalInput` (wider targets, e.g. the
  reliability 3% stop / +5,+10,+16% targets or wider), then update the E2E levels
  **and** the coupled lifecycle prices (`97.9` stop prints), card `firstStop`/`rr`
  assertion, and `levelProblem` literals if needed. Keep the loss bound
  `|netPnl| < equityBefore*0.006` valid (the 0.2% fixture risk helps).
- `RISK: BTC/ETH stress budget measured 2.869 > 2` and
  `RISK_DATA: <SYMBOL>: insufficient aligned returns for beta estimation (498 < 30)`.
  The raw series has ~498 returns but fewer than 30 align with the factor series in
  `regressionBeta` (`src/lib/v3/portfolioRisk.ts` ~270–309; warning at ~340). Inspect
  `loadRiskSeries` (`src/lib/engine/approvalPipeline.ts` ~85–118) and the
  symbol/BTC/ETH series it returns; the stub now generates identical-shape candles for
  every symbol, so lengths/timestamps should match — verify the factor arrays
  (`factors.btc/eth`) are the same length and aligned, and that `asOfMs` does not trim
  them inconsistently. Stress % falls once notional is small (0.2% risk + wider stop)
  and betas estimate cleanly.

After the two publication fixtures pass, the rest of the E2E (MMM/BBB/CCC/FFF
publishes, review count = 4, dashboard `rows >= 9`, backup) should follow because the
seam is global. The negative fixtures (`old` data problem, `poor` netRr 1.2, `bad`
wrong-side stop, M15) must stay rejected. Do not delete the early `process.exit(1)`
guard; a withheld publication must remain a hard failure.

### P0-B — Process-level monitor worker recovery against PostgreSQL (blocker #3)

Not started. Create `csip_worker_test` like the others (`db:push` + 0001). Add
`tests/v3-32-worker-recovery-pg.mts` (standalone script, env-gated like the race suite;
reuse `disposablePgTarget` with a `csip_worker_test` URL + exact
`CSIP_E2E_DISPOSABLE_TARGET`). Spawn the real entry:

```
node node_modules/tsx/dist/cli.mjs scripts/v3-worker.mts
```

with env `V3_WORKER_ROLE=monitor`, `V3_DATABASE_HOST=127.0.0.1`,
`DATABASE_URL/APP_DATABASE_URL=...csip_worker_test?sslmode=disable`,
`V3_WORKER_PORT=3191` (unique per run), `V3_HEARTBEAT_MS=1000`,
`DISABLE_SCHEDULER=1`, `NEXT_TELEMETRY_DISABLED=1`, and point venue hosts at a dead
local port to keep it hermetic: `BYBIT_API_HOST=http://127.0.0.1:9`,
`BINANCE_FAPI_HOST=http://127.0.0.1:9`, `BYBIT_WS_URL=ws://127.0.0.1:9`,
`BINANCE_LIQUIDATION_WS_URL=ws://127.0.0.1:9`.

Cover, asserting on stdout JSON events + `pg_locks` + HTTP `/health`:

1. **Lease + duplicate prevention:** first worker logs `lease-acquired`; a second
   same-role process exits non-zero with `Duplicate monitor worker already holds the
   advisory lease` (lease is taken before `http.listen`, so the same port is fine).
   Lease key is the uint32 from
   `sha256("v3-worker:monitor").slice(0,8)` parsed hex (`scripts/v3-worker.mts` ~25).
2. **Hard kill + restart takeover:** `taskkill /PID <pid> /T /F` (Windows process tree;
   plain `child.kill("SIGKILL")` may not kill the tsx tree), wait until the advisory
   lock row disappears from `pg_locks`, start a replacement, assert `lease-acquired`
   and a `heartbeat`/lifecycle log.
3. **Lease loss:** with the worker up, find its lease backend via `pg_locks`
   (`locktype='advisory'`, the role key, `granted`), `SELECT pg_terminate_backend(pid)`;
   the worker's dedicated lease client emits end/error → `leaseLost()` →
   `shutdown("lease-lost",1)`; assert exit code 1.
4. **Persistent kill-switch:** activate via `PostgresKillSwitchStore`
   (`src/lib/v3/postgresKillSwitchStore.ts`) or SQL
   `UPDATE v3_kill_switch_state SET active=true ...`; hard-kill and restart the worker;
   assert a fresh store/connection still reads `active=true` (state survived in PG),
   then CAS deactivate and assert `version` incremented. Optionally run
   `evaluateProductionApproval` with the PG store to show `killSwitchActive`.

Add an npm script (e.g. `test:e2e:worker-recovery`) and keep a no-PG guard path.
Capture full command output for the final report.

### P0-C — Full recorded-observation scanner/replay parity (blocker #4)

The automatable core already exists: the envelope parity block in
`tests/v3-32-reliability.test.mts` (~lines 405–444) runs 4 cases
(complete / missing-factors / missing-returns / future-history) through both
`evaluateProductionApproval` and `runPortfolioReplay` and asserts identical status,
`missingInputs` and ledger length. Extend it to a **sequence of ~10–12 recorded
observations** with `origin: "RECORDED_PROVIDER"` (strong long, weak long, short,
missing each input, stale/future timestamps, kill-switch active, etc.), each serialized
once and adapted independently on both sides; assert exact status/score/veto/missing
parity across the sequence. A full scanner-process parity (real
`prepareSignalApproval`/`evaluateSignalApproval` + DB) remains a later step; say so in
the report rather than claiming it.

### P0-D — Extend the Supabase security migration (blocker #5). Design validated on real PG.

Edit `deploy/v3/rebuild/0002_v3_2_backend_only.sql` (not yet extended):

1. After the table loop, revoke schema privileges:
   `REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role, authenticator;`
2. Neutralize future-object defaults for the migration owner with a DO block using
   `current_user` (role names cannot be parameterized in ALTER DEFAULT PRIVILEGES):
   `ALTER DEFAULT PRIVILEGES FOR ROLE <owner> IN SCHEMA public REVOKE ALL ON TABLES FROM ...;`
   and the same for `SEQUENCES`, and `REVOKE EXECUTE ON FUNCTIONS`.
   Note default ACLs are per grantor; pre-existing grants to unknown roles (the
   `unexpected_inherited_grantee` case) are intentionally left and must be caught by
   verification → fail/rollback.
3. Extend `deploy/v3/rebuild/verify_v3_2_rebuild.sql` with an 8th result set auditing:
   - each API role has no schema USAGE/CREATE (`has_schema_privilege`);
   - no `pg_default_acl` entry in public grants to PUBLIC (grantee 0), the four API
     roles, or any role they inherit (recursive `pg_auth_members`);
   - no API role is a member of the object owner.
   Return one boolean column named `private_access_ready` per row.
4. Update `scripts/v3-32-staging-rebuild.mts`: `results.length !== 7` → `8`, and assert
   every new audit row is true (the existing result[6] 78-row grant audit and counts
   42/4/10/2/1 stay).
5. Add a test to `tests/v3-32-staging-security.test.mts` after the rebuild: as owner
   create a table, sequence and function **with no explicit GRANT**; `SET ROLE` each API
   role and assert 42501 on SELECT/INSERT/`nextval`/function EXECUTE; also assert the
   default-ACL catalog has no API entries. Keep the existing inherited-privilege
   rollback test green (it matches `/private_access_ready/`).
6. Re-validate on a **fresh** local DB: drop/recreate `csip_rebuild_test`, recreate the
   four roles + the three Supabase-style `ALTER DEFAULT PRIVILEGES ... GRANT` statements
   (see §8), re-run the one-transaction rebuild, and additionally prove a future table
   is denied. The PGlite suite (`test:v3-32-staging-security`) must stay green.

### P0-E — Render/build safety (blocker #7)

Already asserted by the first test in `tests/v3-32-staging-security.test.mts`
(checked-in `render.yaml` and `deploy/v3/render.v3-blueprint.example.yaml` build/start
commands; no lifecycle hooks; package.json has no install hooks; `build=next build`,
`start=next start`). Re-run after any package.json change. Live Render dashboard
overrides still cannot be verified from the repo — keep that as a documented external
check.

## 6. Final validation + delivery checklist

On the final tree, with the Node path set and scheduler/telemetry disabled:

1. `npm run typecheck`; `npm run lint`; `npm run build`.
2. `npm test` (full deterministic suite; use the unreachable placeholder
   `postgresql://unused@127.0.0.1:1/csip_unused` as prior runs did).
3. `npm run test:v3` and `npm run test:v3-32` and `npm run test:v3-32-staging-security`.
4. Real PG: `npm run test:e2e:race` (green now), `npm run test:e2e` (must go green
   after §5-A), and the new worker-recovery script (§5-B).
5. `npm audit --omit=dev` (was 0 vulnerabilities); `git diff --check`.
6. Secret scan (the prior inline Node scan over tracked+intended files passed; only
   placeholder credential URLs exist).
7. Stage intended files only (exclude `New Text Document.txt` and `.env.test.local`),
   commit, then **ask the user before pushing**. Push only
   `HEAD:refs/heads/development/v3.2-reliability` and verify with `git ls-remote`.
8. Update `docs/v3/V3_2_P0_REMEDIATION_REPORT.md` with the new SHA, actual PG outputs,
   worker evidence, and any still-open items. Do not claim staging acceptance unless
   every P0 verification (including hosted staging, which is still NOT authorized) is
   complete.

## 7. Key file map

- Destructive target policy: `tests/e2e-pg-target.mts` (literal loopback, `_test`
  suffix, exact `CSIP_E2E_DISPOSABLE_TARGET`, connected identity check).
- Race suite: `tests/e2e-pg-race.test.mts`.
- E2E: `tests/e2e.test.mts`; seam `tests/v3-32-e2e-evidence.mts`.
- Approval engine: `src/lib/v3/approval.ts`, `featureScore.ts` (70 / 55% at lines
  ~106-112), `productionApproval.ts`, `blendedRR.ts`, `portfolioRisk.ts`, `riskInput.ts`.
- Scanner publication: `src/lib/engine/v3scanner.ts` (`publishSignal` ~620);
  pipeline `src/lib/engine/approvalPipeline.ts`.
- Worker: `scripts/v3-worker.mts`; monitor `src/lib/engine/lifecycleMonitor.ts`,
  task `src/lib/engine/lifecycleTask.ts`.
- Kill switch: `src/lib/v3/postgresKillSwitchStore.ts`; table/triggers in
  `drizzle/0001_v3_venue_pin_and_kill_switch.sql`.
- Staging rebuild: `scripts/v3-32-staging-rebuild.mts`; SQL in
  `deploy/v3/rebuild/`; security test `tests/v3-32-staging-security.test.mts`.

## 8. Recreate the security-lab roles / a fresh rebuild DB

```powershell
$bin='C:\Users\abu.razak\AppData\Local\Temp\opencode\pg16\pgsql\bin'
& "$bin\psql.exe" -h 127.0.0.1 -U csip -d postgres -c "DROP DATABASE IF EXISTS csip_rebuild_test;" -c "CREATE DATABASE csip_rebuild_test OWNER csip;"
& "$bin\psql.exe" -h 127.0.0.1 -U csip -d csip_rebuild_test -v ON_ERROR_STOP=1 -c "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE ROLE authenticator NOINHERIT; GRANT anon, authenticated, service_role TO authenticator; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role, authenticator; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role, authenticator; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role, authenticator;"
```

For `csip_test` / `csip_race_test` / `csip_worker_test` schema provisioning:

```powershell
$env:DATABASE_URL='postgresql://csip:synthetic-secret@127.0.0.1:5432/<db>?sslmode=disable'
$env:APP_DATABASE_URL=$env:DATABASE_URL
npm run db:push
& "$bin\psql.exe" -h 127.0.0.1 -U csip -d <db> -v ON_ERROR_STOP=1 -f drizzle/0001_v3_venue_pin_and_kill_switch.sql
```
