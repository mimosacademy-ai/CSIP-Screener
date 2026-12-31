# V3 Microstructure Model

**Implemented in:** `src/lib/v3/types.ts`, `src/lib/v3/microstructure.ts`, `src/lib/v3/venue.ts`, `src/lib/v3/featureScore.ts`, `src/lib/v3/regimeV3.ts`; optional provider capabilities in `src/lib/providers/types.ts`, multi-level book reader in `src/lib/providers/flow.ts`, additive V3 fields in `src/lib/engine/score.ts` and `src/lib/agents/rules.ts`.

## 1. Observation envelope

Every microstructure value is wrapped in `Observation<T>` with: `value`, `exchange`, `instrumentId`, `marketType`, `observationMs`, `receiveMs`, `ageMs`, `status` (`OK|STALE|INCOMPLETE|INCONSISTENT|UNSUPPORTED|INVALID`), `method` (`EXCHANGE_NATIVE|DERIVED|FALLBACK_ESTIMATE|UNKNOWN`), `missing`, `stale`, optional `reason`. `makeObservation` derives `ageMs` from a supplied decision/reference timestamp and flags future-dated observations as `INCONSISTENT`. Configurable thresholds live in `DEFAULT_FRESHNESS` (candle 5m, book 30s, funding 12h, OI 15m, trade flow 60s, liquidations 60s, basis 30s, cross-source skew 60s, clock skew 120s).

All feature functions filter history with `asOf(rows, asOfMs)` and return `null`/`UNSUPPORTED` when inputs are absent. No candle-derived CVD is fabricated.

## 2. Feature families

| Feature | Function | Implementation |
|---|---|---|
| Open interest | `computeOpenInterest` | Current OI, absolute and % change over configurable windows, acceleration (second difference), timeframe-aligned change. Explicitly non-directional. |
| Taker flow | `computeTakerFlow` | Native taker buy/sell volumes, imbalance `(B-S)/(B+S)`, aggressor delta, volatility-normalised imbalance clamped to [-5,5], rolling windows. |
| CVD | `computeCvd` | Session and rolling cumulative delta from native aggressor-side rows; explicit UTC session reset; feed gaps beyond `maxGapMs` set `INCOMPLETE` and null the accumulation. |
| Basis | `computeBasis` | Spot vs perpetual mark/index, absolute and % basis, acceleration, divergence in bps vs rolling mean, cross-venue list. Rejects mixed spot/perp market types and timestamp skew >60s as `INCONSISTENT`. |
| Funding | `computeFundingFeature` | Actual rate, delta, acceleration, optional estimated next rate, venue settlement interval, annualised and holding-period projections. Distinguishes `ACTUAL`, `ESTIMATED`, `FALLBACK`. |
| Liquidations | `computeLiquidationFeature` | Long/short USD volume, imbalance, rolling intensity, percentile against prior non-overlapping windows, volatility-normalised price displacement, `NORMAL|ELEVATED|CASCADE|UNKNOWN`. Missing feed → `UNKNOWN`. |

`buildMicrostructure` combines available parts and `summarizeMicrostructure` reports available, missing and stale families plus the worst status. `microstructureVetoes` rejects stale/inconsistent/skewed observations; funding is checked against `fundingMs` rather than the synchronous cross-source skew limit because settlements are hours apart.

## 3. Explainable scoring and evidence independence

`scoreV3` uses 8 families across 5 regime weight tables (`REGIME_WEIGHTS`, each summing to 100): price structure, trend/momentum, derivatives positioning, aggressor flow, liquidity/order book, funding/basis, liquidation stress, volatility/regime. `PRICE_DRIVEN_FAMILIES` are assumed correlated (rho 0.7) unless a measured correlation matrix is supplied; same-sign correlated evidence receives an `independenceDiscount`, reported in `correlatedPairs` and `independencePenalty`. Missing weight lowers the score and confidence (`qualityPenalty`) and triggers a `minMeasuredWeightPct` veto (default 55%). Hard vetoes: stale/inconsistent observations, liquidation cascade, basis divergence >100bps, UNCERTAIN regime, regime-disallowed direction, score below threshold. `scoreSetup` optionally attaches the V3 decomposition and applies a 15% per stale/inconsistent family penalty while leaving legacy callers unchanged.

## 4. Regime classification

`classifyRegime` takes closed-candle evidence (trend persistence, directional efficiency, volatility compression/expansion, realised vol, ATR percentile, volume expansion) plus OI, taker imbalance, funding/basis and liquidation intensity. It emits `TREND|CHOP|LOW_VOL_SQUEEZE|HIGH_VOL_PANIC|UNCERTAIN`, confidence, evidence count, transition records, scores per regime and reasons. Requires ≥4 finite evidence fields and confidence ≥0.55; otherwise `UNCERTAIN`. Hysteresis requires 2 consecutive confirmations before leaving a stable regime. `assertClosedCandles` rejects forming or future candles. `REGIME_ELIGIBILITY` restricts CHOP and UNCERTAIN entirely and disallows LONG in HIGH_VOL_PANIC (SHORT requires score ≥85). No predictive value is claimed without out-of-sample evidence.

## 5. Provider integration status

`MarketProvider` now declares **optional** methods `venuePin`, `getOpenInterestHistory`, `getAggressorFlow`, `getOrderBook`, `getSpotReference`, `getLiquidations`, `fundingIntervalMs`. **No exchange adapter implements these V3 methods at this commit**: adapters continue to serve candles, tickers, spreads, funding and `getFlow`. Consequently, production signals currently have no native microstructure features until adapters are implemented; `approval.evaluateApproval` treats missing families as an operational alarm (`MISSING_MICROSTRUCTURE`) and penalises their weight in `scoreV3`. This is an explicit P0 gap documented in `KNOWN_LIMITATIONS.md`.
