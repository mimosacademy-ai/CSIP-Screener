# V3 Funding Model

**Implemented in:** `src/lib/v3/fundingV3.ts`, `src/lib/v3/microstructure.ts:computeFundingFeature`, additive V3 projection support in `src/lib/engine/liveCosting.ts`. Existing `src/lib/engine/funding.ts` and `fundingHistory.ts` remain intact for historical 8-hour replay.

## 1. Venue settlement schedules

`FUNDING_SCHEDULES` records public 8-hour UTC schedules (00:00, 08:00, 16:00) for BINANCE, BYBIT, OKX, BITGET, GATE and PIONEX with `source: EXCHANGE_PUBLIC_SCHEDULE`. `settlementTimes(schedule, fromMs, toMs)` returns all settlement timestamps strictly inside `(fromMs, toMs)` on that venue's grid. Unknown venues receive an explicit `FALLBACK_8H_SCHEDULE` and an approval veto; no venue's schedule is silently assumed verified.

## 2. Projections and provenance

`projectFunding` takes exchange, instrument, direction, expected holding window, observed `FundingRateObservation[]` (`ACTUAL|ESTIMATED`), optional predicted next rates keyed by settlement timestamp, and `maxUncertainWindows` (default 1). For each expected settlement:
- The first window may use the latest actual rate observed before entry (`kind: ACTUAL`, `dataTimestampMs` recorded).
- A caller-supplied predicted rate is `ESTIMATED`.
- All remaining windows use a conservative stress rate (`kind: FALLBACK`), defined as the 95th percentile of adverse historical rates when ≥10 actual observations are available, otherwise 0.05% per settlement.

Direction convention: positive rate means longs pay shorts, so `costPct = sign(LONG=+1, SHORT=-1) * rate * 100` per settlement. The output records `costPct`, `kind`, `exchange`, `instrumentId`, `settlementSchedule`, `dataTimestampMs`, window counts, `confidence`, `stressRate`, `stressCostPct`, `annualisedObservedPct`, `holdingPeriodObservedPct`, `rejectReasons` and a per-settlement `breakdown`. A fallback estimate is **never** labelled actual. When fallback windows exceed `maxUncertainWindows` or the schedule is unverified, `rejectReasons` blocks approval through `evaluateApproval`.

## 3. Relationship to the legacy whole-trade reserve

`DEFAULT_SETTINGS.fundingReservePct = 0.01` is retained only as the legacy fallback for callers that do not supply a V3 projection (e.g. old stored snapshots). `makeLiveCostQuote` accepts an optional `fundingProjection`, uses its `costPct`, labels `fundingSource: ESTIMATED`, and records `estimatedFundingWindows` and `fundingComplete`. No fallback is described as observed funding.

## 4. Missing data

If a venue has no funding history, `projectFunding` produces a `FALLBACK` projection with the documented stress rate and a rejection reason, rather than assuming zero cost or treating a fixed 0.01% reserve as actual funding. `computeFundingFeature` additionally reports funding rate `delta`, `acceleration`, `estimatedNextRate`, `annualisedRatePct` and `holdingPeriodProjectionPct` with an `Observation` envelope.
