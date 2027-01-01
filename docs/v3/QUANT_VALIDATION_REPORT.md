# V3 Quantitative Validation Report

**Status:** `NOT YET VALIDATED — INSUFFICIENT DATA`

This report separates engineering correctness from quantitative trading evidence. No historical market dataset, forward paper ledger or exchange feed snapshot is bundled with the baseline commit `32140da`, and outbound access to public exchange endpoints is blocked in this sandbox. No performance statistics have been fabricated or inferred from code correctness.

## 1. Evidence inventory

| Evidence category | Available | Sample size |
|---|---|---|
| Baseline automated unit/integration test suites | Yes (offline) | 15 scripts, all passed |
| V3 automated unit/offline integration/regression suites | Yes (deterministic fixtures) | 182 assertions, all passed |
| V3.1 adapter/governor/fee/PGLite/replay suites | Yes (mocked feeds, real PGLite engine) | 72 assertions, all passed |
| Historical OOS trade results from real candles | **No** | 0 |
| Forward paper trades | **No** | 0 |
| Forward paper observation days | **No** | 0 |
| Distinct regimes in real OOS data | **No** | 0 |
| Real venue fee tiers / order-book depth / funding history | **No** (operator tier config supported; live egress blocked) | 0 |

The deterministic synthetic trade sequence in `tests/v3-integration.test.mts` validates the *statistical machinery* (bootstrap CI, folds, ablation, subgrouping, insufficient-data gate) and is explicitly excluded from performance reporting.

## 2. Acceptance target status

| Metric | Target | Actual | Status |
|---|---:|---:|---|
| Out-of-sample trade count | ≥ 500 | 0 | NOT YET VALIDATED |
| Forward paper trade count | ≥ 200 | 0 | NOT YET VALIDATED |
| Forward observation duration | ≥ 90 days | 0 | NOT YET VALIDATED |
| Net profit factor | ≥ 1.30 | n/a | NOT YET VALIDATED |
| Net expectancy | ≥ +0.15R/trade | n/a | NOT YET VALIDATED |
| Maximum drawdown | ≤ 10% | n/a | NOT YET VALIDATED |
| Bootstrap expectancy lower CI bound | > 0 | n/a | NOT YET VALIDATED |
| Profitable OOS segments | ≥ 3 of 4 | n/a | NOT YET VALIDATED |
| Regimes represented | ≥ 3 | 0 | NOT YET VALIDATED |
| H1 / H4 and Long / Short breakdowns | separately | n/a | NOT YET VALIDATED |

## 3. Methodology ready to run once real data is available

1. Load real H1 and H4 closed candles plus venue-native funding history, order-book depth and microstructure feeds for a defined pair universe and date range, recording dataset identifiers and timestamps.
2. Run `runPortfolioReplay` with the exact `evaluateApproval` gates, venue fee schedules, dynamic execution quotes, funding projections and portfolio risk limits; freeze configuration before evaluating the chronological holdout.
3. Feed `ReplayReport.ledger` (converted to `ValidationTrade[]` with `regime`, `timeframe`, `direction`, `pair`, `venue`, `liquidityTier`) into `validateStrategy`, `walkForwardFolds`, `subgroupPerformance`, `featureAblation` and `tradeStats`.
4. Report out-of-sample statistics separately from in-sample tuning; report forward paper results separately from historical replay.
5. Perform robustness checks: parameter sensitivity, funding stress, taker-heavy execution, slippage stress, correlation spike, BTC/ETH shock, missing-data scenarios and concentration checks.

## 4. Cost assumptions used by the implemented machinery (not calibrated)

- Fee schedules (`venueFees.ts`): explicit operator-configured account tiers (`CONFIGURED_ACCOUNT_TIER`), documented public baselines with effective dates (`PUBLIC_SCHEDULE`), or conservative 0.10% taker fallback (`CONSERVATIVE_FALLBACK`) when venue/tier is unknown. `fees.ts:fallbackSchedule` (0.02% maker / 0.06% taker) remains for direct legacy callers.
- Dynamic slippage: spread capture, square-root impact (`impactCoefficient 0.25`), adverse selection (`0.02`), stop gap (`0.03% + 0.06% × volatility`), capped at 2% per leg (`executionV3.ts:DEFAULT_EXECUTION_MODEL`).
- Funding: venue 8-hour schedules with ACTUAL first window and 95th-percentile adverse stress fallback (minimum 0.05% per 8h) for later windows (`fundingV3.ts`).
- Blended R:R: default scenario weights and `[0.5, 0.25, 0.25]` exit fractions (`blendedRR.ts`). These are starting assumptions, **not** calibrated probabilities.

## 5. Distinction of readiness dimensions

- **Code correctness:** TypeScript compiles, lints and passes 182 V3 assertions plus 68 V3.1 assertions and all baseline suites.
- **Simulation correctness:** deterministic multi-position event ordering, no look-ahead filtering, shared approval gates, DB-level venue pin preservation and real-adapter-driven cost decomposition are implemented and unit-tested; real-data reconciliation is pending.
- **Historical statistical evidence:** none.
- **Forward paper evidence:** none.
- **Operational readiness:** partial — worker blueprint and health/alarm primitives exist, but always-on infrastructure is not deployed.
- **Real-money execution readiness:** **NO**. Automated real-money execution is disabled and no exchange order endpoint is used anywhere in this repository.
