# V3.1 Known Limitations and Incomplete Work

This document lists implemented boundaries honestly. Passing automated tests are **not** live-trading readiness or quantitative validation.

## P0 blockers that remain for staging/live readiness

1. **Live public exchange egress unavailable in this sandbox.** Read-only probes to `fapi.binance.com/fapi/v1/time` and `api.bybit.com/v5/market/time` both failed. The real V3 adapters, governed transport and fee providers are validated with mocked HTTP/WS fixtures only; live feed, skew and rate-limit behaviour must be verified in staging.
2. **`npm run test:integration` remains blocked.** It requires live exchange endpoints and a dedicated remote `_test` PostgreSQL database; no `psql`/`postgres`/`initdb`/`docker` and no exchange egress exist in this sandbox. The test was **not** weakened or skipped. A reproducible isolated PGLite integration suite (`npm run test:v3-31-db`, `test:v3-31-replay`) exercises the same V3 pipeline with real PostgreSQL engine semantics.
3. **Production/protected database migration not applied.** `drizzle/0001_v3_venue_pin_and_kill_switch.sql` is additive and reviewed but must be applied to a verified dedicated staging database by an operator; the protected Supabase project `mimos-chief-of-staff` must never be targeted. Legacy unpinned rows remain nullable/backfill-pending until their venue can be verified.
4. **Authenticated account fee tiers require explicit operator configuration** (`V3_FEE_TIERS_JSON`). Without it, public baselines or conservative fallback rates apply and are labelled accordingly.
5. **Venue microstructure coverage is Binance + Bybit only.** OKX, BITGET, GATE and PIONEX keep their existing market providers; V3 scoring penalises missing microstructure rather than fabricating it.
6. **Regime-specific validation with real data is unavailable.** 500+ OOS trades, 200+ forward paper trades, 90 days and regime/H1/H4/long-short/ablation reports cannot be produced without real historical datasets and forward paper ledgers. Status: `NOT YET VALIDATED — INSUFFICIENT DATA`.
7. **Always-on workers not deployed.** `deploy/v3/render.v3-blueprint.example.yaml` and `scripts/v3-worker.mts` are reviewed-only; no Render/DNS/env changes were made.
8. **Plain `npm run build` fails in this sandbox** because `next/font/google` cannot fetch Archivo from `fonts.googleapis.com` (outbound access restricted to github/npm/pypi). With `DATABASE_URL=postgresql://unused` and `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` pointing to a local CommonJS map of the exact Google Fonts CSS URL → CSS (with `src:url(/path/to/local.woff2)`), the Next.js production build completes with exit 0. A self-hosted font or permitted build egress is required for an unmodified build here; `render.yaml` and `layout.tsx` were intentionally not modified.

## P1 gaps that remain

- No walk-forward or block-bootstrap results on real data; see `QUANT_VALIDATION_REPORT.md`.
- Scenario probabilities in `blendedRR.ts` and impact coefficients in `executionV3.ts` are uncalibrated engineering starting points.
- `npm audit` reports 4 moderate dev-only advisories via `drizzle-kit`/`@esbuild-kit`; production audit (`npm audit --omit=dev`) reports 0.

## Compatibility notes

- All existing API routes, frontend components, DB compatibility and legacy provider contracts are preserved; V3.1 additions are additive/optional and governed transport is opt-in via `V3_GOVERNOR_ENABLED=1` or `setGovernedHook`.
- Dependency addition justified by P0-F: `@electric-sql/pglite@0.6.4` (dev-only, disposable local PostgreSQL for migration/integration verification).
- Automated real-money execution remains disabled; no exchange order endpoint exists in the codebase.
