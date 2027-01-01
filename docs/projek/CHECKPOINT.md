# Checkpoint

Updated: 2027-01-01
Reviewed commit: bbaa81c80f6770de47a586f0e2ccec56c8df8616
Development branch: `development/v3.2-reliability`, two commits ahead of `main` (ca6b4c6). `main` is production.

**Next action:** compare the next OpenCode report with "Blockers" below, review only the commits after the reviewed commit, and continue there. Waits for: the user to provide that report (their instruction).

## Completed and tested

On bbaa81c plus the AI workflow files, 2027-01-01, in a cloud container: `npm test` (includes `test:v3` and `test:v3-32`), `npm run typecheck`, `npm run lint`, `npm run build` and `npm audit --omit=dev` all exit 0, 0 production vulnerabilities. This reproduces OpenCode's offline results and nothing beyond them.

## Verified facts (read in the repository)

- V3.2 adds a shared risk input for production and replay, native Binance and Bybit evidence, an account lock, a separate monitor worker and cost snapshot checks. Status per item: [V3_2_P0_REMEDIATION_REPORT](../v3/V3_2_P0_REMEDIATION_REPORT.md).
- H1 and H4 publish; M15 is research only: [TIMEFRAME_POLICY](../v3/TIMEFRAME_POLICY.md). Approval threshold is 70.
- `npm run test:e2e*` erases its database and accepts only an explicitly authorized loopback `_test` database.
- No strategy is proven profitable after costs: [KAJIAN-STRATEGI](../KAJIAN-STRATEGI.md), [QUANT_VALIDATION_REPORT](../v3/QUANT_VALIDATION_REPORT.md).
- `render.yaml` on this branch runs no migration at build or start. Rebuild files: [deploy/v3/rebuild](../../deploy/v3/rebuild/README.md).

## Reported, not reproduced (user handover, 2027-01-01)

- The staging database has no application tables, while its V3.1 migration is still recorded. Cause unknown. The rebuild has not run.
- The Render staging service is suspended and follows an old branch.
- OpenCode's live exchange checks and the synthetic score of 71.65. That score shows the threshold can be reached, not that it predicts anything.

## Blockers

| Priority | Item | Status |
| --- | --- | --- |
| P0 | E2E and multi-session race tests on real PostgreSQL | NOT TESTED |
| P0 | Worker kill, restart, lease loss, duplicate worker, kill switch after restart | NOT TESTED |
| P0 | Production/replay parity on identical recorded observations | NOT TESTED |
| P0 | Staging SQL: default privileges, future objects, inherited roles | Review pending; do not run on the hosted database before it |
| P1 | Staging rebuild, grants and Data API denial, Render staging branch and commands | Needs explicit authorization |
| P2 | Rolling walk-forward, score calibration, net-of-cost results, 500 out-of-sample and 200 forward paper trades over 90 days and 3 regimes | Not started |
| P3 | Inventory of every agent, worker, schedule and integration: keep, fix, merge or remove | Not started |
| P4 | Go/no-go report. Live trading: NOT APPROVED | Not started |

## Open questions

- Daily health check, 2027-01-01: 13 charts had two open signals in the same direction on the live app. Cause not confirmed. By code reading only, V3.2 allows one open commitment per symbol, over-limit signals included, at scan, publish and fill (`agents/risk.ts:89`, `v3/portfolioRisk.ts:673`, `v3scanner.ts:1077`). `main` has the scan check, but without the locked recheck at publish. A real PostgreSQL race test decides it.
- PR 24 (`arena/b8fd049a-csip-screener`) is open and conflicts with `main`. It looks like an older form of the merged PR 23. The user decides whether to close it.

## Assumptions

- `docs/projek/KEMAJUAN.md` and `BACKLOG.md` describe the system before V3. Use them as history.

## Decisions

- 2027-01-01, user: development stays on `development/v3.2-reliability`. No merge to `main`, deployment, hosted migration or live trading without explicit approval.
- 2027-01-01: routing uses four model-specific agents; the main session is the coordinator and writes this file. See `CLAUDE.md`.
