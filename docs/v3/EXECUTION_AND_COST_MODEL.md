# V3 Execution and Cost Model

**Implemented in:** `src/lib/v3/fees.ts`, `src/lib/v3/executionV3.ts`, `src/lib/v3/blendedRR.ts`; additive V3 inputs in `src/lib/engine/liveCosting.ts`. Existing `src/lib/engine/execution.ts`, `costing.ts` and `trade.ts` remain unchanged for backward compatibility.

## 1. Venue/tier-aware fees

`VenueFeeSchedule` holds `exchange`, `defaultTier`, named `tiers`, `accountTierId` and optional `accountOverrides`. `FeeTier` carries `tierId`, `makerPct`, `takerPct`, `feeCurrency`, `effectiveDateMs`, `source` and optional `byInstrument` overrides. `classifyOrder` distinguishes `PASSIVE_RESTING_LIMIT`, `MARKETABLE_LIMIT`, `MARKET`, `STOP_MARKET`, `STOP_LIMIT` and `REDUCE_ONLY_EXIT`; a limit crossing the spread is **taker**, never maker. `feeFor` returns a `FeeQuote` with `provenance` (`ACTUAL|CONSERVATIVE_TAKER|REJECTED`); unknown tiers use the conservative taker rate or reject when `rejectUnknown` is true. `fallbackSchedule` provides a clearly labelled 0.02% maker / 0.06% taker fallback. No venue-specific fee schedules or account tiers are loaded from exchanges at this commit — operators must supply them.

## 2. Dynamic execution costs

`quoteExecutionLeg` combines:
- Observed bid/ask spread (`spreadCapture` for crossing orders).
- Full multi-level book walking (`walkBook`) giving VWAP, consumed levels, depth within a configurable band and fill ratio.
- Participation rate `notional / depthWithinBandUsd` and square-root market impact scaled by volatility pressure.
- Liquidity tier (`DEEP|NORMAL|THIN|ILLIQUID|UNKNOWN`).
- Adverse selection surcharge for taker orders in elevated volatility.
- Stop-market/stop-limit gap risk (`stopGapBasePct + stopGapVolatilityMultiplier * vol`, multiplied by exit urgency `NORMAL|URGENT|PANIC`).
- Expected partial fill when participation exceeds `partialFillParticipation` or the book is exhausted.
- A configurable per-leg slippage cap (`maxLegSlippagePct = 2%`) with an explicit cap warning.

`provenance` is `OBSERVED_BOOK`, `CALIBRATED` or `FALLBACK`; stale books (>30s) are never used as observed. `roundTripExecutionQuote` aggregates both legs plus funding into an `ExecutionCostQuote`-compatible object. OHLC candles cannot establish queue position or intrabar tick order; replay uses conservative calibrated/fallback assumptions, never claiming observed fills.

## 3. Partial-exit realism

`blendedExpectedNetR` evaluates distinct outcome paths (`ALL_TARGETS`, `TP1_TP2_ONLY`, `TP1_ONLY`, `STOP_AFTER_TP1`, `STOP_AFTER_TP2`, `STOP_GAP`, `TIME_EXIT`, `PARTIAL_ENTRY`) with configurable exit fractions (default `[0.5, 0.25, 0.25]`), per-target fill fractions and entry fill fraction. `evaluatePath` charges entry fee, exit fees, entry/exit slippage and funding to each cash flow, tracking `residualQuantity` after each partial exit. Stop-gap exits use an adverse price beyond the stop. The legacy `trade.ts:stepTrade` retains `STOP_FIRST` conservative intrabar ordering and `stepTradeDual` remains available for uncertainty bounds.

## 4. Blended expected net R:R

Outputs: `grossExpectedR`, `netExpectedR`, `expectedWinR`, `expectedLossR`, `blendedNetRR = expectedWinR / expectedLossR`, `plannedRiskCash`, itemised `entryFeeCash`, `exitFeesCash`, `entrySlippageCash`, `exitSlippageCash`, `fundingCash`, per-scenario outcomes, `vetoes` and `provenance`. Approval (`approval.ts`) requires `blendedNetRR >= minBlendedNetRR` **and** `netExpectedR > 0`; a signal with an attractive TP3 R:R but poor blended expectancy is rejected. `evaluateApproval` populates entry/exit fee and slippage rates from `quoteExecutionLeg` and funding from `projectFunding`, so the approval calculation and the cost quote cannot diverge.

## 5. Current limitation

Scenario probabilities are supplied by the caller (`DEFAULT_PROBABILITIES` is a conservative starting point, not a calibrated edge estimate), and real venue fee tiers/depth feeds are not yet wired into live adapters. These are calibration gaps, not undisclosed assumptions.
