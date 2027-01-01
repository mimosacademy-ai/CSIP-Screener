# V3.1 Exchange Data Coverage (P0-A / P0-B / P0-C)

**Status:** implemented and unit-tested; **live feeds unverified in this sandbox** (public read-only endpoints `fapi.binance.com` and `api.bybit.com` unreachable). No market data has been fabricated.

## 1. Real public microstructure adapters

`src/lib/providers/v3Exchange.ts` attaches real V3 methods to the Binance and Bybit providers via `attachV3Adapter` in `src/lib/providers/registry.ts`. Only public, read-only market-data endpoints are called. No API keys, no order endpoints, no authenticated account endpoints.

| Family | Binance USD-M Futures | Bybit V5 Linear Perps | Notes |
|---|---|---|---|
| Open interest | `GET /fapi/v1/openInterestHist` (CONTRACTS) | `GET /v5/market/open-interest` (USD) | `unit` explicit; never infer direction from OI alone |
| Aggressor flow | `GET /fapi/v1/aggTrades` (`m` flag) | `GET /v5/market/recent-trade` (`Buy`/`Sell`) | Native taker buy/sell; CVD never fabricated |
| Multi-level book | `GET /fapi/v1/depth` | `GET /v5/market/orderbook` | Crossed/one-sided books rejected |
| Spot reference | `GET /api/v3/ticker/24hr` (explicit SPOT host) | `GET /v5/market/kline?category=spot` | Explicit `marketType: "SPOT"`; never relabel perp as spot |
| Liquidations | `GET /fapi/v1/allForceOrders` (`FILLED` force orders) | Public `allLiquidation` WebSocket (`BybitLiquidationStream`) | Bybit REST has no liquidation history → returns `null` until WS data arrives |
| Price / funding | Existing provider klines / `premiumIndex` / `fundingRate` | Existing provider klines / `funding/history` | Exact source strings pinned in `VenuePin` |

Every observation carries `V3ObservationMeta`: `exchange`, `instrumentId`, `marketType`, `source`, `receivedAtMs`, `observationMs`, `stale`, `maxAgeMs`. Future timestamp skew >120s is rejected; stale observations are flagged and bounded per-feature caches (`BoundedCache`) deduplicate repeated calls. Bybit's WebSocket buffer is bounded (500 rows) with exponential reconnect backoff and drops stale/disconnected snapshots rather than emitting synthetic liquidations.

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

`tests/v3-31-adapters.test.mts` covers mocked valid/empty/malformed/stale/skew/missing-endpoint responses, WebSocket malformed frame and disconnect, 418 IP ban, 429 cooldown, and proof that real `fetchJson` calls from the Binance adapter pass through `RequestGovernor`. `tests/v3-31-fees.test.mts` proves identical orders cost differently by venue, tier and classification. Live feed smoke tests attempted once (read-only `/fapi/v1/time`, `/v5/market/time`): both unreachable from this sandbox.
