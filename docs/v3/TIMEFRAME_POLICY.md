# V3 Timeframe Policy

## 1. Policy

| Class | Timeframes | Production approval |
|---|---|---|
| Production-approved signal timeframes | **H1 (`1h`), H4 (`4h`)** | Allowed |
| Research-only signal timeframes | **M15 (`15m`)** and any other configured timeframe | Rejected |
| Macro context / lower-level processing | `1d`, `15m`, `5m` | Never starts a signal |

M15 may be used for research, experimentation, lower-level candle composition (e.g. `engine/candles.ts` 15m→1h) and MTF context, but must never enter production signal approval accidentally.

## 2. Baseline investigation of the `test:integration` mismatch

Verified sources in the baseline commit:
- `src/lib/config.ts` defines `PRODUCTION_SIGNAL_TIMEFRAMES = ["1h","4h"]`, `SIGNAL_TIMEFRAMES = ["15m","1h","4h"]`, `DEFAULT_SETTINGS.signalTimeframes = ["1h","4h"]` and `DEFAULT_SETTINGS.research.allowM15 = false`.
- `src/lib/engine/presets.ts:applyPresetToSettings` forces `PRODUCTION_SIGNAL_TIMEFRAMES` unless `options.research === true`; `rulesByTimeframe({ production: true })` scans H1/H4 only.
- `src/lib/engine/signal.ts:decideSignalForTimeframe` refuses `15m` unless `options.research === true`.
- `PRESETS.scalper` retains `signalTimeframes: ["15m"]` for research and legacy readability; in `tests/v3.test.mts:195` the non-research `applyPresetToSettings` result is asserted to be `15m,1h,4h` (display/preset vocabulary), whereas `tests/strategy.test.mts:130` asserts effective production `signalTimeframes` is `1h,4h`.
- `tests/integration.test.mts` reads `["15m","1h","4h","1d"]` candles for data-integrity checks (legitimate), calls `getEffectiveSettings()` (production H1/H4), and has **no assertion on approved production timeframe**, while failing immediately with `DATABASE_URL is required` in offline environments. The mismatch is therefore between the *preset/research vocabulary* (which includes M15) and *production approval* (H1/H4), plus the live integration test's unverified timeframe assumption — not a scanner producing M15 production signals by default.

## 3. Enforced V3 controls

`src/lib/v3/timeframePolicy.ts` centralises the distinction:
- `checkTimeframe(tf, "PRODUCTION")` allows only `1h`/`4h` and rejects `15m`.
- `checkTimeframe("15m", "RESEARCH", { allowM15Research: true })` permits M15; `allowM15Research: false` rejects it.
- `filterTimeframes` strips research-only timeframes from production lists.
- `settingsViolateProductionTimeframePolicy` detects settings that would accidentally allow M15 in production.
- `evaluateApproval` calls `checkTimeframe` on every signal and emits a `TIMEFRAME` veto; `runPortfolioReplay` uses the same gate.

## 4. Tests

- `tests/v3-operations.test.mts`: explicit H1/H4 allowed, M15 rejected in production, M15 allowed/blocked in research mode, filter and settings checks.
- `tests/v3-integration.test.mts`: end-to-end H1 and H4 approvals, M15 production rejection with `TIMEFRAME` veto, M15 explicit research approval, and replay applying the same production gate.
- Existing `tests/strategy.test.mts`, `tests/v3.test.mts` and `tests/v3-regression.test.mts` remain intact and passing; no test was weakened or deleted.
- `npm run test:integration` remains a live-data test requiring reachable exchange APIs and a dedicated `_test` database; it is **blocked** in this offline sandbox and was not modified to fake a pass.
