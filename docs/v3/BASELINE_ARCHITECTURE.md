# CSIP Screener — V3 Baseline Architecture

**Baseline commit:** `32140da825492b405530bcb99fa98db42feb14ff` (`main`, merge of PR #22 `upgrade/v2-quant-hardening`)
**Scope of this document:** verified implementation at the baseline, before any V3 edits. All claims below were checked against source, not inferred from filenames.

## 1. System overview

Next.js 16 / React 19 / TypeScript 5.9 application with PostgreSQL (Drizzle ORM). Public exchange REST/WebSocket market data only; **no API credentials and no exchange order endpoints** are used anywhere. Paper trading is simulated in `src/lib/engine/trade.ts` and persisted in `paperTrades`.

```mermaid
flowchart LR
  EX[Public exchange REST/WS] --> PR[providers/* adapters]
  PR --> REG[providers/registry.ts\nhealth + controlled failover]
  REG --> CAND[engine/candles.ts\nbounded cache + 15m->1h composition]
  CAND --> MTF[engine/mtf.ts + engine/frame.ts]
  PR --> FLOW[providers/flow.ts\nbook/spread/funding/OI]
  MTF --> IND[indicators/* + engine/confluence.ts]
  FLOW --> SCORE[engine/score.ts]
  IND --> SCORE
  SCORE --> SIG[engine/signal.ts + agents/panel.ts]
  SIG --> RISK[agents/risk.ts + engine/btc.ts]
  RISK --> PAPER[engine/paper.ts + engine/lifecycle.ts]
  PAPER --> DB[(PostgreSQL / Drizzle)]
  CAND --> REP[engine/replay.ts + engine/costing.ts]
  REP --> BT[engine/backtest.ts + research/*]
  SCHED[engine/scheduler.ts + ops/jobs.ts] --> SIG
  HUB[stream/priceHub.ts] --> UI[Next.js API + React components]
```

## 2. Signal lifecycle (verified)

1. **Market data:** `src/lib/providers/{binance,bybit,okx,bitget,gate,pionex}.ts` implement `MarketProvider` (`providers/types.ts`). `getKlines`, `listTickers`, `listInstruments`, `getFundingRate`, optional `getFundingHistory`, `listSpreads`, `getFlow`. Candles are validated by `validateCandles` (monotonic, spaced ~1 interval, OHLC coherent) and `closedCandles` filters forming bars.
2. **Registry / failover:** `providers/registry.ts` keeps Binance primary, probes secondary exchanges only when primary cannot serve live data, and caches candles **keyed by provider** so two venues are never blended. `providers/http.ts` implements token buckets, per-IP weighted accounting (`x-mbx-used-weight-1m`), HTTP 418/429 cooldowns with `Retry-After`, persisted pauses (`pauses.ts`), `pooledMap` bounded concurrency, and `RateLimitedError`.
3. **Indicators / features:** `indicators/core.ts`, `features.ts`, `smc.ts`, `macd.ts`, `asi.ts`, `wavetrend.ts`, `side.ts`. `engine/frame.ts` caches indicator frames keyed by a fingerprint; `engine/candles.ts` holds a bounded `__candleCache` with gap healing and 15m→1h composition.
4. **Confluence:** `engine/confluence.ts` (`buildSeries`, `readLeg`, `evaluateConfluence`, `planFrom`) applies gates for Data, Ultimate SMC, VuManChu, EMA, MACD, ASI, ATR, higher timeframes; produces stop/TP1/TP2/TP3 and risk-reward.
5. **Score:** `engine/score.ts` (`scoreSetup`) computes six 100-point parts: `mtf`, `structure`, `momentum`, `flow`, `entry`, `risk`. Missing `FlowInput` entries earn **half points** and are listed in `missing` — this is a V2 weakness for microstructure evidence.
6. **Regime:** `engine/regime.ts` (`regimeOf` → `TRENDING_BULL`, `TRENDING_BEAR`, `HIGH_VOLATILITY_ANOMALY`, `RANGING_CHOP`, `UNKNOWN`) derived from EMA stack, 10-bar slope in ATR, and ATR rank. `lib/regimes.ts` supplies canonical names. `intel/regime.ts` provides H4 BTC/market context.
7. **Agents & risk:** `agents/rules.ts` (rule-based votes; optional Claude), `agents/risk.ts` (`decideRisk`): checks freshness, cost basis, level order, `netRr >= max(1.5, s.minRiskReward)`, stop distance, volatility, spread, depth, price validity, size/leverage, daily loss (`dayPnl` from **closed** paper trades), concurrent positions, total risk, same-side count, one-per-pair. `engine/btc.ts` (`btcCorrelationGuard`) estimates BTC beta/correlation exposure on closed candles.
8. **Execution / paper:** `engine/trade.ts` (`stepTrade` conservative `STOP_FIRST`, `stepTradeWithOrdering`, `stepTradeDual`, `blendedR` with `EXIT_FRACTIONS=[0.5,0.25,0.25]`), `engine/lifecycle.ts` (DB transaction state machine), `engine/paper.ts` (`accountState`, `paperResult`, `syncPaper`).
9. **Replay:** `engine/replay.ts` (`replay`, `summarize`, `mergeRuns`), `engine/costing.ts` (`makeReplayCost`), `engine/funding.ts` (`fundingCostDetails`, `fundingWindowsBetween`), `engine/fundingHistory.ts` (`loadFundingHistory`). Same confluence + trade lifecycle as live; one position at a time per pair/frame; **does not apply live account risk limits** (explicit in assumptions).

## 3. Existing risk controls

- Position risk capped at `min(0.5%, s.risk.riskPerTradePct)` of equity; `maxTotalRiskPct = 2%`, `maxConcurrent = 4`, `maxOpenPerSide = 2`, `maxLeverage = 10`, `minDepthUsd = 25_000`, `maxSpreadPct = 0.08`.
- Daily loss limit `2%` of day-start equity, computed from **closed** `paperTrades.netPnl` since 00:00 UTC (`engine/paper.ts:accountState`). No mark-to-market loss, no unrealised PnL, no persistent kill switch.
- BTC correlation guard (`risk.btcCorrelation`): 100-bar lookback, 30 min samples, min correlation 0.2, max correlated exposure 25%. Uses `correlation × notional` plus projected beta as a supplementary field.

## 4. Fee, slippage and funding assumptions at baseline

- `DEFAULT_SETTINGS`: `feeRatePct = 0.06` per side, `slippagePct = 0.03` per side, `fundingReservePct = 0.01` **whole-trade**.
- `engine/execution.ts` already supports `feesByExchange`, `defaultMakerFeePct`, `defaultTakerFeePct`, volatility/spread slippage multipliers (default `0` = disabled), `limitSlippageFactor = 1`, `fundingMode: HYBRID|HISTORICAL|ESTIMATED`, `missingFundingWindowPct = 0.01`.
- `OrderType` is only `LIMIT | MARKET`; a limit is always charged the maker fee (`feeRateFor`), regardless of marketability, and stop/stop-limit/reduce-only orders do not exist.
- `roundTripCostPct(s, {})` preserves the legacy formula for backward compatibility.
- `engine/funding.ts` uses an 8-hour UTC grid for all venues, with no venue-specific settlement schedules, no funding acceleration, and no uncertainty measure. `fundingCostDetails` refuses partial history without an explicit estimate and labels fallback `ESTIMATED`.
- `engine/liveCosting.ts` builds a `PUBLICATION_SNAPSHOT` quote at signal publication with `fundingPct = s.fundingReservePct`, `fundingSource = ESTIMATED`, `fundingComplete = false`. `isLiveCostQuote` validates numbers and component sums.

## 5. Provider fallback behaviour

- `providers/registry.ts`: Binance primary; fallback order Bybit → OKX → Bitget → Gate → Pionex. Primary is re-probed every 30s (unless paused), takes back over after 5 minutes without fault, with doubling backoff on repeated drops within 6 hours. `reportNoPrices` quarantines a venue for 5 minutes.
- Candle cache is provider-scoped; `engine/btcGuard.ts` and `engine/costing.ts` reject candles or funding from a different provider/exchange.
- **Not yet pinned:** signal records do not enforce a single immutable `VenuePin` covering price, funding, basis, order book and instrument ID; failover's effect on existing positions and monitoring is not explicitly modelled.

## 6. Timeframes

- `PRODUCTION_SIGNAL_TIMEFRAMES = ["1h", "4h"]`; `SIGNAL_TIMEFRAMES = ["15m", "1h", "4h"]`; `DEFAULT_SETTINGS.signalTimeframes = ["1h", "4h"]`; `DEFAULT_SETTINGS.research.allowM15 = false`.
- `applyPresetToSettings` forces `PRODUCTION_SIGNAL_TIMEFRAMES` unless `options.research === true`; `decideSignalForTimeframe` refuses M15 unless `options.research === true`; `rulesByTimeframe({ production: true })` scans H1/H4 only.
- `PRESETS.scalper` (M15) remains in the registry for research and legacy readability; it cannot start production signals through those paths.

## 7. Baseline verification results (2026-12-31, this sandbox)

| Command | Result | Notes |
|---|---|---|
| `npm ci --include=dev` | PASS | 4 moderate npm audit advisories |
| `npm run typecheck` | PASS | `tsc --noEmit` exit 0 |
| `npm run lint` | PASS | `eslint .` exit 0 |
| `npm test` | PASS | 15 test scripts chained; e.g. `test:ops` 34 passed |
| `npm run build` | **FAIL** | `next/font/google` cannot fetch Archivo from `fonts.googleapis.com` — outbound network is restricted to github/npm/pypi. Environment limitation, not a code defect. |
| `npm run test:integration` | **FAIL** | Immediately throws `DATABASE_URL is required` (no `tests/env.mts` import); with a dummy URL it requires a live PostgreSQL database and public exchange endpoints, neither reachable in this sandbox. |

## 8. Testing limitations

- No test runner framework: tests are standalone `tsx` scripts printing `ok/FAIL` and exiting non-zero on failure.
- Most suites import `tests/env.mts` to set `DATABASE_URL` and `DISABLE_SCHEDULER`; database-writing tests are guarded by `tests/test-db-guard.mts` (requires `_test` DB name or explicit Supabase test project ref opt-in; the protected project `mimos-chief-of-staff` is not permitted).
- No live exchange access or historical dataset is bundled (`src/lib/lab/seed.json` is a small fixture, not OOS market data). Therefore 500+ OOS trades and 200+ forward paper trades / 90 days **cannot be produced** here.

## 9. Production operational constraints

- `render.yaml` defines one `confluence-signals` web service on the **free** plan with `DISABLE_SCHEDULER=0`, plus a free `confluence-db` Postgres database. Render free plans sleep after 15 minutes without visitors and its free database expires after 30 days — **no guaranteed 24/7 execution**.
- `Dockerfile` builds with `npm ci --include=dev` and runs `npm start`; health check hits `/api/health`. Schema changes must be applied explicitly by the operator.
- `DISABLE_SCHEDULER=1` on additional replicas; `engine/scheduler.ts` owns the single primary's periodic work.
- Protected production service (`confluence-signals`) and Supabase project (`mimos-chief-of-staff` / `emdvvvwnhnjmdwiylwkd`) are out of scope; no deployments, migrations or remote writes are permitted.
