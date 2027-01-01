# CSIP-Screener V3.2 P0 remediation report

Branch: `development/v3.2-reliability`
Base commit: `2384495015f8b23f2b5d822af5f06bc9ccbdbe97`
Date: 2027-01-01

## Verdict

The offline implementation and regression work is complete enough for independent code review, but **staging acceptance is not claimed**. The full deterministic suite, V3 suites, lint, typecheck, production build, dependency audit, and offline security tests pass. Real PostgreSQL E2E/race tests, hosted Supabase migration execution, live evidence frequency, and process-level worker failover remain unverified because no authorized disposable PostgreSQL instance was available.

No merge, deployment, Render resume, hosted migration, production access, credential use, or order placement occurred.

## P0 status

| Item | Code status | Verification status |
|---|---|---|
| 1. Production/replay parity | Implemented a shared canonical risk-input builder and replay observation envelope. Replay now maps the same production facts through `buildProductionApprovalInput`; missing factors, returns, or future history produce `UNKNOWN` in both paths. | Deterministic complete, missing-factor, missing-return, and future-history cases pass through both adapters and the portfolio replay engine. Full recorded-observation scanner/replay parity remains blocked. |
| 2. Score reachability | Native Binance/Bybit OI, taker-flow, and liquidation evidence are integrated with provenance, staleness, duplicate/window exclusion, and unchanged 70 threshold. | Synthetic strong evidence reaches 71.65 after independence discounts; removing liquidation evidence gives 59.09. This proves mapping reachability, not live market frequency or positive scanner E2E. |
| 3. Atomic account risk | Publication, fills, closes, and reservations use the shared account advisory lock and re-read commitments/account state inside the transaction. Same-symbol exclusion is enforced by the shared risk gate. | Offline tests pass. A real multi-session PostgreSQL race/rollback suite is prepared but skipped without an authorized empty loopback `_race_test` database. |
| 4. Independent lifecycle monitor | A dedicated `monitor` worker owns lifecycle passes and venue-health probes; scanner role disables embedded lifecycle monitoring. Lease ownership is checked from `pg_locks`; shutdown drains the task. | Task topology, readiness, single-flight, drain, and lease-check unit tests pass. Actual scanner-process kill, container restart, lease loss, and two-process PostgreSQL behavior are not tested. |
| 5. Cost snapshot | Full snapshot identity and cost-quote schema validation now runs before processing. Wrong owner/symbol/exchange/timeframe/direction/snapshot, malformed metadata, invalid quotes, and missing saved quotes are classified unavailable without repricing. | Deterministic regression tests pass. Real PostgreSQL monitor recovery remains unverified. |
| 6. PostgreSQL E2E | Legacy M15 publication calls were replaced with H1/H4 fixtures and a negative M15 guard. The destructive target helper permits only a literal loopback `_test` database with exact target authorization and connected identity. | The E2E entry point refuses without a valid authorized target. The positive H1/H4 lifecycle E2E and race suite were not run; the offline fixture does not supply live native evidence and may still be withheld by the unchanged approval gate. |
| 7. Supabase security | Added `0002_v3_2_backend_only.sql`: RLS enabled on all 42 tables, no API policies, and privileges revoked from `PUBLIC`, `anon`, `authenticated`, `service_role`, and `authenticator` for app tables, sequences, and trigger functions. | PGlite security tests pass, including role denial, owner access, rollback, stale-routine refusal, and identity mismatch. Hosted Supabase grants, dashboard Data API settings, and TLS reachability were not tested. |
| 8. Render/build safety | Normal build remains `next build`; checked-in Render build/start commands do not run `db:push`, E2E, or migrations. A separate allowlisted staging rebuild command and operator procedure were added. | Build and static command checks pass. Live Render dashboard overrides cannot be verified from the repository. |

## Test evidence

Commands run against the final code/test tree with external database URLs replaced by an unreachable loopback placeholder and scheduler/telemetry disabled:

- `npm test` — **exit 0**. All deterministic groups passed, including 145 strategy, 142 agents, 102 coverage, 96 intel, 60 lab, 63 feed, 44 data, 43 infra, and the complete V3 aggregate.
- `npm run test:v3` — **exit 0**. V3 groups passed: 43 microstructure, 37 execution, 24 risk, 41 operations, 25 integration, 19 regression, 25 adapters, 16 fees, 70 V3.2 reliability, 22 exchange/worker, 14 production evidence, 6 lifecycle-worker node tests, and 7 staging-security node tests.
- `npm run test:v3-32` — **exit 0**; includes reliability, exchange/worker, production evidence, and lifecycle worker suites.
- `npm run lint` — **exit 0**.
- `npm run typecheck` — **exit 0**.
- `npm run build` — **exit 0**.
- `git diff --check` — **exit 0**; Git emitted line-ending warnings only.
- `npm audit --omit=dev --json` — **exit 0**, zero production vulnerabilities.
- `npm run test:e2e` without an authorized target — **refused before database setup/truncation**, as designed.
- `npm run test:e2e:guard` — 2 guard tests passed; the real PostgreSQL race test was skipped because `CSIP_E2E_PG_RACE=1` and an authorized empty `_race_test` database were absent.

The final `npm test` run was executed after all runtime, test, package, migration, and documentation files were present in the working tree, and exited 0. A later wording-only correction to this report does not affect runtime code or tests.

## Database and deployment safety

- No migration was executed against Supabase, Aiven, production, or any hosted database.
- The Supabase project reference appears only in the explicitly allowlisted staging rebuild tool and documentation; it is not a credential.
- `.env.test.local` is ignored and was not read or printed.
- The empty untracked `New Text Document.txt` was not committed.
- The staging rebuild is intentionally separate from application build/startup and requires exact project, direct host, `/postgres`, TLS verification, empty `public`, and explicit confirmation.
- Destructive E2E remains separate from staging schema rebuild and requires a dedicated loopback database ending in `_test`.

## Remaining blockers before staging acceptance

Items 1, 2 and 4 (monitor role) are closed locally; see the update below.

1. Provision an authorized disposable local/loopback PostgreSQL `_test` database and a separate empty `_race_test` database; run the updated E2E and multi-session race/rollback suite.
2. Resolve positive H1/H4 E2E evidence fixtures without weakening the 70 threshold or fabricating live evidence. Use recorded, provenanced observations or a dedicated deterministic evidence seam.
3. Run the ordered baseline → `0001` → `0002` → verification rebuild on the authorized Supabase staging project only, then verify catalog grants and actual Data API denial.
4. Test real worker process kill/restart, lease loss, duplicate-worker prevention, and persistent kill-switch behavior against PostgreSQL.
5. Measure live paper-only approval/rejection distributions and full scanner/replay parity from identical recorded observations.
6. Verify hosted TLS/network reachability and Render dashboard command overrides outside the repository.

## Update 2027-01-01: local P0 evidence

PostgreSQL 16, disposable loopback databases. Market data in these tests is synthetic
or labelled as such; none of it says anything about profitability.

| Check | Command | Result |
| --- | --- | --- |
| H1/H4 publication to closed paper trade, reviews, versions, backup, reconnection | `npm run test:e2e` | PASS, 78 of 78 |
| Multi-session race and rollback | `npm run test:e2e:race` | PASS, 7 of 7 |
| Monitor worker: lease, duplicate, SIGKILL and restart, lease loss, kill switch across restarts, clean stop | `npm run test:e2e:worker-recovery` | PASS, 7 of 7 |
| Adapter and replay give the same status, score, vetoes and missing inputs over 13 observation envelopes | `npm run test:v3-32` | PASS |
| Rebuild closes current and future objects to the Data API roles | `npm run test:v3-32-staging-security` | PASS, 9 of 9 |
| The same rebuild by a non-superuser owner, with open defaults of a second administrator | scratch script, real PostgreSQL | PASS |

The E2E replaces the structure readings of the entry candle and uses wide synthetic
targets, because generated candles alone do not reach the 70 threshold. Score, costs,
risk, kill switch and database writes are the production code.

NOT TESTED: full scanner-process parity on recorded live observations, scanner and
maintenance worker recovery, hosted staging (needs authorization), and whether Supabase
lets `postgres` revoke every grant on `public`. If it does not, verification fails and
the rebuild rolls back.

### Defect fixed: ATR rank read in the wrong unit

`features.atrRank` is a fraction from 0 to 1. V3 compared it with 20 and 90. Every setup
therefore counted as abnormal volatility (-0.15 instead of +0.25) and as a low-volatility
squeeze, and `HIGH_VOL_PANIC` could not be reached through ATR. Test fixtures used 50, which
hid it. The conversion is now made once, in `productionApproval.ts`. Thresholds and weights
are unchanged. `main` does not contain this code.

### Open findings, not changed: V3 may publish almost nothing

These need a decision backed by recorded data, so nothing was tuned.

1. **Score ceiling.** The order book family always contributes 0 and volatility at most
   0.25, while their weights stay in the denominator. With every other family at its
   maximum the score is at most 73.5 in TREND, 73.1 in HIGH_VOL_PANIC, 70.3 in
   LOW_VOL_SQUEEZE and 66.1 in CHOP. The threshold is 70, so CHOP can never pass and the
   others only with near-perfect evidence.
2. **Funding for the whole maximum hold.** All settlements after the first are charged at
   the 0.05% stress rate for `maxHoldBars` (72): about 1.76% of notional on H4 and 0.41%
   on H1. With estimated fees and slippage of 0.085% a side, the swing preset's own ladder
   (1.5/3/4.5R, floor 2.5) then needs a stop of about 5.6% or wider and the intraday one
   (1/2/3R, floor 2) about 3.7%.
3. **Learning versions cannot collect evidence.** A proposed version needs 100 closed paper
   trades of its own, but the scanner writes paper trades only for the active version
   (`v3scanner.ts`). The gate is right; the path that feeds it is missing. The lab's shadow
   configurations do not have this problem.
