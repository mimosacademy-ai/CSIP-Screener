# V3 Known Limitations and Incomplete Work

This document lists implemented boundaries honestly. Do not interpret passing automated tests as live-trading readiness or quantitative validation.

## P0 gaps that remain

1. **Exchange adapters do not yet load V3 microstructure feeds.** `MarketProvider` has optional methods, but none of the six adapters implement `venuePin`, `getOpenInterestHistory`, `getAggressorFlow`, `getOrderBook`, `getSpotReference` or `getLiquidations`. Production signals therefore still have no native OI/taker/CVD/basis/liquidation values; the score penalises their absence and `MISSING_MICROSTRUCTURE` alarms fire. Real adapter implementation and exchange-specific validation are required.
2. **Venue fee schedules and account tiers are not loaded.** `fees.ts` supports them but no schedule source is wired; live execution currently falls back to `fallbackSchedule` (conservative taker on unknown tier). Real fee schedules with effective dates are required.
3. **The new `RequestGovernor` is not wired into `providers/http.ts` adapters.** Existing token buckets, weighted limits, 418/429 pauses and persisted cooldowns remain the active layer; the new circuit breaker/health scoring primitives are tested but not yet deployed in the request path.
4. **Strict `VenuePin` is enforced in V3 approval and replay, not yet on legacy live signal/position rows.** Existing `providers/registry.ts` and `engine/btcGuard.ts` already reject cross-provider candles, but a database-level migration adding immutable venue pin columns and monitoring checks against original venue/instrument is still required.
5. **Distributed kill-switch persistence is not implemented.** `FileKillSwitchStore` is single-host; multi-replica always-on deployments need a shared transactional store with a unique active-day constraint.
6. **Plain `npm run build` fails in this sandbox** because `next/font/google` cannot fetch Archivo from `fonts.googleapis.com` (outbound access is restricted to github/npm/pypi). Not a TypeScript defect: with `DATABASE_URL=postgresql://unused` (as used by `Dockerfile`) and `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` pointing to a local mocked CSS file, the full Next.js production build completes with exit 0. A self-hosted font or permitted build egress is required for an unmodified build here. `render.yaml` and `layout.tsx` were intentionally not modified.
7. **`npm run test:integration` is blocked** (no `tests/env.mts` import → `DATABASE_URL is required`; with a dummy URL it requires live exchange endpoints and a dedicated `_test` PostgreSQL database). Not weakened or skipped to obtain a green result.
8. **Regime-specific validation with real data is unavailable.** 500+ OOS trades, 200+ forward paper trades, 90 days and regime/H1/H4/long-short/ablation reports cannot be produced without real historical datasets and forward paper ledgers.

## P1 gaps that remain

- No walk-forward or block-bootstrap results on real data; see `QUANT_VALIDATION_REPORT.md` (`NOT YET VALIDATED — INSUFFICIENT DATA`).
- Scenario probabilities in `blendedRR.ts` and impact coefficients in `executionV3.ts` are uncalibrated engineering starting points.
- `deploy/v3/render.v3-blueprint.example.yaml` is a reviewed blueprint only; no always-on VMs/workers were provisioned or deployed.

## Compatibility notes

- All existing API routes, frontend components, database schema, signal fields, `decideRisk`, `scoreSetup`, `costBreakdown`, `makeLiveCostQuote`, `stepTrade` and `engine/replay.ts` contracts are preserved; V3 additions are optional/additive.
- No schema migrations, dependency additions or production configuration changes were made.
- Automated real-money execution remains disabled; no exchange order endpoint exists in the codebase.
