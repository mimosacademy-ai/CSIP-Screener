# V3 Replay and Validation

**Implemented in:** `src/lib/v3/replayEngine.ts`, `src/lib/v3/approval.ts`, `src/lib/v3/quantValidation.ts`, `tests/v3-integration.test.mts`. Existing `src/lib/engine/replay.ts` and `backtest.ts` remain unchanged.

## 1. Event-driven portfolio replay

`runPortfolioReplay` processes events in deterministic order via `sortEvents`: ascending `timestampMs`, then `EVENT_PRIORITY` (market observation 10, funding settlement 20, candle close 30, order submission 40, acceptance 50, partial fill 60, full fill 65, target fill 70, stop trigger 75, position update 80, position close 85, risk breach 90, kill switch 95), then `tieKey`, then stable insertion order. Event types cover the full lifecycle required by §6.1.

Every candidate is evaluated through `evaluateApproval` — the **same** gate function used by the live-readiness pipeline — before any simulated fill. History passed into the gates is restricted to `atMs` (no look-ahead); funding projections use expected holding duration (`expectedHoldingMs`, default 4h) and actual rates observed before entry; positions are sized from `initialEquity * riskPerTradePct / |entry - stop|` (default 0.5%), so replay cannot inflate size to bypass risk limits. Forward trade simulation uses `stepTradeWithOrdering(..., "STOP_FIRST")` (conservative when a candle touches both stop and target).

## 2. Enforced constraints

Replay enforces timeframes, venue pin consistency, microstructure freshness, regime eligibility, V3 score/vetoes, venue-specific funding projections with rejection reasons, dynamic execution costs, blended expected net R:R, mark-to-market daily loss/kill switch, concurrent commitments, total open risk, same-side exposure, beta and stress budgets, and pending/reserved orders. Failed gates are recorded in `vetoes` with gate and reason, and emit `RISK_LIMIT_BREACH` / `KILL_SWITCH_ACTIVATION` events.

## 3. Outputs

`ReplayReport` contains `runConfig` (`equity`, `mode`, `minBlendedNetRR`, `datasetId`, `generatedAtMs`), `events`, `ledger` (per-trade entry/exit/status/tpHit/R/fees/slippage/funding/ambiguity), `vetoes`, daily `equityCurve` with drawdown, and `metrics` including trade counts, wins/losses, net R, cash PnL, profit factor, max drawdown %, total fees/slippage/funding, and breakdowns by `regime`, `pair`, `venue`, `timeframe` and `direction`.

## 4. Quantitative validation machinery

`quantValidation.ts` provides deterministic seeded block bootstrap (95% expectancy CI), chronological holdout, walk-forward folds, subgroup performance, four chronological segments, feature ablation and `validateStrategy` with the §7 acceptance targets (≥500 OOS trades, ≥200 forward paper trades, ≥90 days, PF ≥1.30, expectancy ≥+0.15R, max DD ≤10%, bootstrap lower CI >0, ≥3/4 profitable segments, ≥3 regimes, H1/H4 and long/short separately). Insufficient sample returns `NOT YET VALIDATED — INSUFFICIENT DATA`; it never passes on missing data.

The synthetic fixture in `tests/v3-integration.test.mts` is used **only** to test the validation code paths, never as performance evidence. No real historical dataset or forward paper ledger is bundled with the repository.

## 5. Validation status

`NOT YET VALIDATED — INSUFFICIENT DATA`. See `QUANT_VALIDATION_REPORT.md`.
