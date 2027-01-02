# Checkpoint

Updated: 2027-01-02 (sixth session: study 12, signals against their baselines)
Reviewed commit: a7fde856406f04a028f2afb0d1b23bde7bed0747
Development branch: `development/v3.2-reliability` (PR 26 merged it into `main` at f80a6d4 and production runs it since 2027-01-01 08:28 UTC; later commits here are not deployed).

**Next action:** decide with the user what study 12 means before any work on the publication limits: graded H1/H4 signals show no edge, so publishing more of them cannot be expected to earn. Option A: a pre-registered study of new information (funding, order flow) judged by `scripts/baseline.mts`. Option B: the V3 approval in shadow on live setups, counting which veto stops them ([V3_2_P0_REMEDIATION_REPORT.md](../v3/V3_2_P0_REMEDIATION_REPORT.md)). Waits for the user, also for hosted staging, Aiven and any push to `main`.

## Completed and tested

On c53748a (merged as PR 27), with disposable loopback PostgreSQL 16:

- `npm run test:e2e` exit 0, 78 of 78; `npm run test:e2e:race` exit 0, 7 of 7; `npm run test:e2e:worker-recovery` exit 0, 7 of 7.
- All 32 commands of `npm test` pass; typecheck, lint and build exit 0.
- Study 12 (`a7fde85`, branch `claude/funny-ramanujan-j90g10`): `npm run test:baseline` 19 of 19; all 33 commands of `npm test`, typecheck, lint and build exit 0. Database suites not run: no rule or table changed.
- Weekly agent report (`ops/digest.ts`), final proposal (`ops/proposal.ts`) and the fifth-session audit fixes: `test:ops` 109 of 109, `test:e2e` 78 of 78 on loopback PostgreSQL. Live agents' ideas still do not reach the lab (phase 2, not started).
- Rebuild SQL also run by a non-superuser owner on real PostgreSQL: committed, and later tables stay closed to API roles.

## Verified facts

- V3 read the ATR rank (0 to 1) as a percentage. Fixed in `productionApproval.ts`.
- V3 score ceilings with perfect evidence: TREND 73.5, HIGH_VOL_PANIC 73.1, LOW_VOL_SQUEEZE 70.3, CHOP 66.1, against a threshold of 70.
- H4 is charged about 1.76% stress funding for its 72-bar maximum hold, so its own targets need a stop of about 5.6%.
- A proposed learning version can never collect its 100 paper trades: only the active version writes them.
- H1 without SR_REACTION on history: −0.059R against −0.063R, still a loss; no setting changed (Kajian 10 in `docs/KAJIAN-STRATEGI.md`).
- All H1 and H4 settings tried one by one on 2023 to 2026: no value is provably profitable, both best combinations failed the sealed period, no default changed. A wider minimum stop is the only consistent improvement (Kajian 11).
- Study 12, 2023 to June 2026: H1 (56,828 trades) and H4 (14,429) earn what the same trades earn without a signal: edge −0.002R and +0.002R over trendless prices. The loss is almost all costs (0.054R and 0.032R). None of 10 strategies passed. Kajian 12 in `docs/KAJIAN-STRATEGI.md`.
- Minimum stop of 4 ATR is followed as H1.101 and H4.101, verdict WATCH_ONLY: evidence only, refused by `promotionProblem`. The daily lab job follows them once this branch is in `main`; results count from 2026-12-31 either way.
- `smc.minBodyATR` has no effect on the graded signals.
- Live app, 2027-01-01: no Claude key is configured (0 model calls), all agents run on rules. Lab: 3 studies, 0 passed; no proposals.

- Production Aiven, read only, 2027-01-01: all 42 tables have the expected number of columns, `v3_kill_switch_state` has its one row (inactive), 4 triggers present. No candidate has been approved since V3 went live, so the V3 approval has never decided on a live setup.
- The double open signals (15 charts) were not a race: the ledger works signals out again from the candles held, and after a restart or change of exchange placed new ones over running ones. Fixed in `ledger.ts`; rows already stored stay and end by themselves.
- `scan_runs`, `signal_outcomes` and `exchanges` are empty in production. Left in the schema: dropping them is a hosted migration and changes the reviewed staging rebuild.
- Bitget, Gate and Pionex stay on REST candles: not built, they are the last reserves.

## Reported, not reproduced

- Staging Supabase project `zloevqdrrbenvzorzzgb` has no application tables while its V3.1 migration is recorded; rebuild not run (needs explicit authorization).
- Render staging service suspended on an old branch; live Render dashboard overrides unverified from the repo.
- OpenCode's synthetic reachability score 71.65 shows the threshold is reachable, not profitability.

## Blockers

| Priority | Item | Status |
| --- | --- | --- |
| P0 | PG race, H1/H4 E2E, monitor recovery, default privileges | PASS locally |
| P0 | Scanner/replay parity | 13 envelopes PASS; full scanner process on recorded observations NOT TESTED |
| P0 | Scanner and maintenance worker recovery | NOT TESTED |
| P1 | Hosted staging rebuild, grants, Data API denial, Render branch/commands | Needs explicit authorization |
| P2 | Walk-forward, calibration, net-of-cost, 500 OOS + 200 forward paper trades / 90 days / 3 regimes | Not started |
| P3 | Agent/worker/schedule/integration inventory | Not started |
| P4 | Go/no-go; live trading NOT APPROVED | Not started |

## Open questions

- Live V3 microstructure reads from Bybit: refused here with HTTP 429, so NOT TESTED from a project thread. OKX and the later reserves have no V3 adapter, so a strict signal there lacks that evidence.

## Assumptions

- `docs/projek/KEMAJUAN.md` and `BACKLOG.md` describe pre-V3 history.
- The local PG databases are disposable test infrastructure, not staging.

## Decisions

- Development stays on `development/v3.2-reliability`; no merge to `main`, deployment, hosted migration or live trading without explicit approval.
- PR 24 closed 2027-01-01: every file it adds already exists here in a later form.
- Fixture evidence must stay labelled synthetic/recorded; never lower a threshold to force a pass.
- Routing uses the four `csip-*` agents; the main session coordinates and writes this file. See `CLAUDE.md`.
