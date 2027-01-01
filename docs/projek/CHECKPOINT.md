# Checkpoint

Updated: 2027-01-01 (fifth session: settings review, final proposal, open audit findings)
Reviewed commit: 99b46475582fd6b58d872a474e7d79346351cd4a
Development branch: `development/v3.2-reliability` (PR 26 merged it into `main` at f80a6d4 and production runs it since 2027-01-01 08:28 UTC; later commits here are not deployed).

**Next action:** decide with the user how to measure the two publication limits (score ceiling, H4 funding charge) in [V3_2_P0_REMEDIATION_REPORT.md](../v3/V3_2_P0_REMEDIATION_REPORT.md): run the V3 approval in shadow on recorded live setups and count which veto stops them, before any threshold is discussed. Waits for the user for hosted staging, Aiven and any push to `main`.

## Completed and tested

On c53748a (merged as PR 27), with disposable loopback PostgreSQL 16:

- `npm run test:e2e` exit 0, 78 of 78; `npm run test:e2e:race` exit 0, 7 of 7; `npm run test:e2e:worker-recovery` exit 0, 7 of 7.
- All 32 commands of `npm test` pass; typecheck, lint and build exit 0.
- Weekly report of the agents (phase 1 of agent reports to presets, approved by the user 2027-01-01): `src/lib/ops/digest.ts`, `/api/weekly`, Research page. `npm run test:ops` 91 of 91 on loopback PostgreSQL. First stored report: Monday 2027-01-04 once deployed. Phase 2, feeding live ideas to the lab, not started.
- Audit fixes (fifth session): overlapping ledger rows, alert list and dead alert settings, journal copy and restore, H1/H4 evidence on the Malay pages, short public health answer, database layout check (`src/db/layout.ts`, `npm run db:check`), optional `DATABASE_CA`. `npm run test:e2e` 78 of 78, ledger 44 of 44, trader 30, lab 82, ops 91 on loopback PostgreSQL 16; `npm test`, typecheck, lint and build exit 0. The production build ran here on live OKX data with a disposable database: 300 charts scanned, 0 failed.
- Final proposal section (requested by the user 2027-01-01): `src/lib/ops/proposal.ts`, `/api/proposal`, top of the Research page. One conclusion per H1/H4 from all 12 agents, every setting now against proposed, approval through the existing `/api/lab` guard. `npm run test:ops` 109 of 109 on loopback PostgreSQL. Live agents' ideas still do not reach the lab.
- Rebuild SQL also run by a non-superuser owner on real PostgreSQL: committed, and later tables stay closed to API roles.

## Verified facts

- V3 read the ATR rank (0 to 1) as a percentage. Fixed in `productionApproval.ts`.
- V3 score ceilings with perfect evidence: TREND 73.5, HIGH_VOL_PANIC 73.1, LOW_VOL_SQUEEZE 70.3, CHOP 66.1, against a threshold of 70.
- H4 is charged about 1.76% stress funding for its 72-bar maximum hold, so its own targets need a stop of about 5.6%.
- A proposed learning version can never collect its 100 paper trades: only the active version writes them.
- H1 without SR_REACTION on history: −0.059R against −0.063R, still a loss; no setting changed (Kajian 10 in `docs/KAJIAN-STRATEGI.md`).
- All H1 and H4 settings tried one by one on 2023 to 2026: no value is provably profitable, both best combinations failed the sealed period, no default changed. A wider minimum stop is the only consistent improvement (Kajian 11).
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
