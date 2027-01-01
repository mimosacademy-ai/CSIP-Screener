# Checkpoint

Updated: 2027-01-01 (second session, handover to Claude Code)
Reviewed commit: f88eab386099aaf681c3adfde7c430f2f0f24a06
Development branch: `development/v3.2-reliability` (pushed; not merged to `main`, which is production).

**Next action:** open [V3_2_HANDOVER_CLAUDE_CODE.md](../v3/V3_2_HANDOVER_CLAUDE_CODE.md) §5-A and make the real-PostgreSQL H1/H4 `npm run test:e2e` go green. A portable PostgreSQL 16.4 is already running on loopback with `csip_test` / `csip_race_test` / `csip_rebuild_test`; commands, env and the exact remaining vetoes are in the handover. Then do §5-B (worker kill/restart/lease/kill-switch), §5-C (recorded parity sequence), §5-D (default-ACL migration). Waits for the user only for hosted staging/Supabase or Aiven access and any push to `main`.

## Completed and tested

- On the f88eab3 tree (content-identical to the tested WIP tree): `npm test` exit 0 (all offline groups, incl. V3), `npm run typecheck` exit 0, `npm run test:v3-32` = 70+22+14+6 pass, `test:v3-32-staging-security` 7/7, `npm audit --omit=dev` 0. Logs in `%LOCALAPPDATA%\Temp\opencode\csip-handover-*.log`.
- **Real PostgreSQL race/rollback suite PASS:** `npm run test:e2e:race` with `CSIP_E2E_PG_RACE=1` and an authorized loopback `csip_race_test` → 7 tests / 7 pass / 0 fail (advisory-lock serialization, duplicate idempotency, rollback of all four writes).
- **Rebuild SQL verified on real PostgreSQL 16.4** (`csip_rebuild_test`, one `psql --single-transaction`): verify script 0 false rows; 42 tables, 4 triggers, the 10 named check constraints, 2 named indexes, kill-switch seed `active=false`, and 0 API-role table grants.

## Verified facts (this session)

- Local PG is a portable non-admin install under `%LOCALAPPDATA%\Temp\opencode\pg16` (data `...\pgdata`, port 5432, role `csip`, trust). Temp cleanup can remove it; recreate via handover §8.
- The H1/H4 E2E now gets panel APPROVED and passes the BTC guard; the V3 approval still rejects (run 4): score ~42 (<70), `PRICE_STRUCTURE` MISSING because the approval reads `mtf.analyses[tf].legs[dir]` while the E2E only mutates the panel snapshot; blended RR 1.27 (H1) / 0.28 (H4) below preset floors 2 / 2.5; risk stress 2.87% > 2% and a beta-alignment warning (498 raw returns, <30 aligned). Family dump and fixes: handover §5-A.
- Security gap demonstrated on real PG: API roles retain schema USAGE, 44 default-ACL entries grant future objects, and a newly created table was API-readable. Extension design (schema revoke + `ALTER DEFAULT PRIVILEGES` + 8th verify result set + future-object test): handover §5-D.
- The WIP adds an env-gated `SYNTHETIC_FIXTURE` venue-evidence seam (`tests/v3-32-e2e-evidence.mts`), origin-derived RESEARCH mode in `approvalPipeline`, and persisted `approvalMode`/`evidenceOrigin` labels. The 70 threshold and all caps are unchanged.

## Reported, not reproduced

- Staging Supabase project `zloevqdrrbenvzorzzgb` has no application tables while its V3.1 migration is recorded; rebuild not run (needs explicit authorization).
- Render staging service suspended on an old branch; live Render dashboard overrides unverified from the repo.
- OpenCode's synthetic reachability score 71.65 shows the threshold is reachable, not profitability.

## Blockers

| Priority | Item | Status |
| --- | --- | --- |
| P0 | Multi-session PG race/rollback | **PASS on local PG 16.4** |
| P0 | Positive H1/H4 E2E on real PG | IN PROGRESS / FAIL — handover §5-A |
| P0 | Worker kill, restart, lease loss, duplicate worker, kill-switch restart | NOT TESTED — plan handover §5-B |
| P0 | Scanner/replay parity on recorded observations | PARTIAL: 4 envelope cases pass; full sequence pending — §5-C |
| P0 | Default privileges, future objects, inherited roles migration | Gap proven locally; SQL extension designed, not written — §5-D |
| P1 | Hosted staging rebuild, grants, Data API denial, Render branch/commands | Needs explicit authorization |
| P2 | Walk-forward, calibration, net-of-cost, 500 OOS + 200 forward paper trades / 90 days / 3 regimes | Not started |
| P3 | Agent/worker/schedule/integration inventory | Not started |
| P4 | Go/no-go; live trading NOT APPROVED | Not started |

## Open questions

- 2027-01-01 live app: 13 charts showed two same-direction open signals. The concurrency mechanism is now verified by the real PG race suite (shared advisory key 724004 + locked recheck); whether the live duplicates came from the older scan-only path or another source remains unconfirmed.
- PR 24 (`arena/b8fd049a-csip-screener`) conflicts with `main` and looks like an older form of merged PR 23; user decides whether to close.

## Assumptions

- `docs/projek/KEMAJUAN.md` and `BACKLOG.md` describe pre-V3 history.
- The portable PG databases are disposable test infrastructure, not staging.

## Decisions

- Development stays on `development/v3.2-reliability`; no merge to `main`, deployment, hosted migration or live trading without explicit approval.
- Fixture evidence must stay labelled synthetic/recorded; never lower a threshold to force a pass.
- Routing uses the four `csip-*` agents; the main session coordinates and writes this file. See `CLAUDE.md`.
