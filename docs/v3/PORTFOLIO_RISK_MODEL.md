# V3 Portfolio Risk Model

**Implemented in:** `src/lib/v3/portfolioRisk.ts`, `src/lib/v3/fileKillSwitchStore.ts`, `src/lib/v3/approval.ts`. Existing `src/lib/agents/risk.ts`, `engine/paper.ts`, `engine/btc.ts` and `btcGuard.ts` remain unchanged and compatible.

## 1. Mark-to-market daily loss

`markToMarket` computes account equity as `dayStartEquity + realisedPnlUtcDay + unrealisedPnl - entryFees - exitFees - accruedFunding - estimatedExitCosts`, with per-quote-currency FX conversion and explicit separation of open vs pending notional. The daily reset boundary is 00:00 UTC (`utcDayStartMs`). It also returns `intradayHighWaterMark`, `intradayDrawdown` and `dayLossPct`.

`evaluateDailyLoss` persists state through the `KillSwitchStore` interface (`MemoryKillSwitchStore` for offline tests, `FileKillSwitchStore` for durable local state). On threshold breach it activates once (duplicate activation protection preserves the original `activatedAtMs` and `triggeringEquity`), blocks new entries and records a reason. A new UTC day or a process restart **never** clears an active kill switch. `resetKillSwitch` requires an exact authorisation token and an equity recovery condition; it records `resetAtMs` and `resetAuthorisedBy`.

## 2. Regression beta and covariance

`regressionBeta` estimates multivariate OLS betas to BTC and ETH on winsorised (1%/99%) aligned return series with a configurable `minSamples` (default 30), returning `betaBtc`, `betaEth`, `alpha`, `r2`, `residualVol` and `samples`. `portfolioExposure` aggregates gross and net notional, directional concentration, beta-weighted BTC/ETH exposure, altcoin cluster notional, a pairwise covariance matrix and average absolute off-diagonal residual correlation. Missing or short series emit explicit warnings; correlation alone is never used as a beta proxy.

## 3. Pending-order inclusion and reservations

`RiskReservationTable` provides atomic per-id reservations. `decidePortfolioRisk` sums open positions (including pending/partially filled), pending reservations and the candidate when checking `Concurrent commitments`, `Total open risk` and `Same-side exposure`, preventing two simultaneous approvals from independently consuming the same budget.

## 4. BTC/ETH stress testing

`DEFAULT_STRESS_SCENARIOS` defines 8 clearly documented hypothetical shocks: BTC ±20%, ETH independent −25%, ETH/BTC divergence, altcoin correlation spike, high-volatility liquidity deterioration, funding squeeze and stop gap. `stressPortfolio` applies per-position regression betas, cluster shocks, funding and liquidity slippage shocks, returning `projectedLossCash` (positive = loss), `projectedLossPctOfEquity`, `breachesLimit` and per-symbol contributions. These are scenario analyses, not statistical forecasts.

## 5. Explainable vetoes

Every veto in `RiskVeto` carries `rule`, `measured`, `threshold`, `relevant` (positions/orders), `estimatedImpact` and `timestampMs`. `decidePortfolioRisk` checks kill switch, concurrency, total open risk, same-side exposure, beta exposure, gross exposure and stress budget. `evaluateApproval` surfaces failed risk checks in the unified approval veto list while preserving `decideRisk`'s existing response contract for legacy callers.

## 6. Operational caveat

`FileKillSwitchStore` writes JSON (mode 0600) to the operator-specified path only. It is not a distributed lock: multi-replica deployments must use a shared transactional store with a uniqueness constraint on the active-day kill-switch row before enabling concurrent approval workers. This is an unresolved P0 scaling limitation.
