# V3.1 Exchange Data Coverage (P0-A / P0-B / P0-C)

**Status:** implemented and unit-tested. The V3.2 public read-only smoke check reached Binance and Bybit REST and connected to both WS routes without observing a liquidation event in the brief check. No market data has been fabricated. See [V3.2 evidence](V3_2_PRODUCTION_EVIDENCE.md) for the distinction between fixture and live verification.

## 1. Real public microstructure adapters

`src/lib/providers/v3Exchange.ts` attaches real V3 methods to the Binance and Bybit providers via `attachV3Adapter` in `src/lib/providers/registry.ts`. Only public, read-only market-data endpoints are called. No API keys, no order endpoints, no authenticated account endpoints.

| Family | Binance USD-M Futures | Bybit V5 Linear Perps | Notes |
|---|---|---|---|
| Open interest | `GET /futures/data/openInterestHist` (contract quantity) | `GET /v5/market/open-interest` (linear base quantity via `openInterest`) | Never infer direction from OI alone |
| Aggressor flow | `GET /fapi/v1/aggTrades` (`m` flag) | `GET /v5/market/recent-trade` (`Buy`/`Sell`) | Native taker buy/sell; CVD never fabricated |
| Multi-level book | `GET /fapi/v1/depth` | `GET /v5/market/orderbook` | Crossed/one-sided books rejected |
| Spot reference | `GET /api/v3/ticker/24hr` (explicit SPOT host) | `GET /v5/market/kline?category=spot` | Explicit `marketType: "SPOT"`; never relabel perp as spot |
| Liquidations | Public `/market/ws/!forceOrder@arr` sampled `FILLED` force orders | Public linear `allLiquidation` WebSocket | No REST fallback; returns `null` before usable observations or after a disconnect. See [V3.2 evidence](V3_2_PRODUCTION_EVIDENCE.md). |
| Price / funding | Existing provider klines / `premiumIndex` / `fundingRate` | Existing provider klines / `funding/history` | Exact source strings pinned in `VenuePin` |

Every V3 observation bundle carries `V3ObservationMeta`: `exchange`, `instrumentId`, `marketType`, `source`, `receivedAtMs`, `observationMs`, `stale`, `maxAgeMs`. Production scoring disallows future observations and receipts, and checks staleness at decision time. Bounded caches avoid repeating recent REST calls. The liquidation receivers use one socket per supported venue, bounded instrument/row retention, and exponential reconnect backoff; a disconnect clears that venue’s buffered evidence.

Other venues (OKX, BITGET, GATE, PIONEX) retain their existing market providers and have **no V3 microstructure adapters** — their absence is reported as `MISSING_MICROSTRUCTURE`, not filled with placeholder values.

## 2. Governed transport (P0-B)

`src/lib/providers/v3Governor.ts` is the single governed request layer. When enabled (`V3_GOVERNOR_ENABLED=1` or `setGovernedHook(governedFetchJson)`), `providers/http.ts` routes every exchange request with an inferable venue through `RequestGovernor`:

- per-venue weighted minute budget (`V3_GOVERNOR_VENUE_BUDGET`) and per-endpoint buckets (`klines`, `ticker`, `book`, `funding`, `trades`, `liquidations`);
- bounded in-flight cap (`V3_GOVERNOR_MAX_INFLIGHT`) and identical in-flight GET dedupe;
- `Retry-After` and 418/429 cooldown, circuit breaker, half-open recovery probe, health score;
- **one retry owner**: the governed layer calls low-level `fetchJsonDirect` with `retries: 0`; Binance host rotation is disabled when governance is active to avoid nested retry amplification;
- secret-free `governorDiagnostics()` for `/diagnostics` and health reporting.

Legacy tests that copy `http.ts` standalone remain supported: the hook is registered on `globalThis` with no static import dependency.

## 3. Venue fee schedules (P0-C)

`src/lib/providers/venueFees.ts` (`VenueFeeProvider`) supplies `VenueFeeSchedule` to `quoteExecutionLeg`:

- explicit operator-configured account tiers via `V3_FEE_TIERS_JSON` (`CONFIGURED_ACCOUNT_TIER`), never obtained from unauthenticated endpoints;
- documented public baseline schedules with effective dates (`PUBLIC_SCHEDULE`);
- conservative 0.10% taker fallback for unknown venues/tiers (`CONSERVATIVE_FALLBACK`), never a fabricated maker rate;
- operator overrides and explicit tier validation; TTL-bounded cache.

Marketable limit orders are classified `MARKETABLE_LIMIT` (taker), passive resting limits `PASSIVE_RESTING_LIMIT` (maker).

## 4. Validation performed

`tests/v3-31-adapters.test.mts` covers mocked valid/empty/malformed/stale/skew/missing-endpoint responses, WebSocket malformed frame and disconnect, 418 IP ban, 429 cooldown, and proof that real `fetchJson` calls from the Binance adapter pass through `RequestGovernor`. `tests/v3-31-fees.test.mts` proves identical orders cost differently by venue, tier and classification. See [V3.2 evidence](V3_2_PRODUCTION_EVIDENCE.md) for the latest public endpoint smoke results and the offline score-decomposition test.
