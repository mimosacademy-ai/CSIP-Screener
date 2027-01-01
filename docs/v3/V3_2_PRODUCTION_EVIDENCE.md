# V3.2 production score evidence

## Scanner integration

The production loader now calls `loadProductionVenueEvidence({ exchange, symbol })` alongside risk-series preparation, outside the account transaction, and passes the provenanced bundle into the shared approval facts. Exchange I/O is not performed while holding the account lock. Publication remains dependent on the same final shared approval and unchanged 70-point threshold; missing, stale, incorrectly pinned, or future-dated observations do not earn weight.

## What each venue actually supplies

- **Binance USD-M:** Hourly contract quantity via `/futures/data/openInterestHist`; native taker trades via `/fapi/v1/aggTrades` (`m` is buyer-is-maker); public sampled liquidations via [`!forceOrder@arr`](https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/All-Market-Liquidation-Order-Streams) at `wss://fstream.binance.com/market/ws/!forceOrder@arr`. The stream sends at most the largest snapshot per symbol per second. Filled size × average fill price gives observed notional, not market-wide total. SELL force orders close longs; BUY closes shorts. Non-USD-M stream messages are excluded.
- **Bybit linear USDT:** Hourly base quantity via `/v5/market/open-interest` (`openInterest`, not `openInterestValue`); native taker trades via `/v5/market/recent-trade` (`side`, `time`); public [`allLiquidation`](https://bybit-exchange.github.io/docs/v5/websocket/public/all-liquidation) stream. `S=Buy` is a liquidated long; the field `p` is bankruptcy price, so size × `p` is a notional proxy from reported values, not actual fill notional.
- L2 spread and depth remain **non-directional**; they contribute measured coverage, not directional points. Native taker trades are not substituted with candle volume or resting L2 imbalance. Funding uses its own endpoint timestamp, not the book timestamp. No spot or other-venue fallback can populate the pinned perpetual’s missing family.
- Liquidation observations come from the current connection only, with bounded in-memory history. A cold, silent, or disconnected feed is not evidence of zero liquidation. Events in the last minute are excluded from liquidation scoring so the same prints cannot also contribute to the latest taker window. At least one usable liquidation outside that window must be no more than 15 minutes old. These are observed samples, not full-session totals.

## What the evidence demonstrates

Provider acceptance tests use **synthetic fixture payloads**, explicitly differentiated from **live provider** or **recorded provider** data. Synthetic/recorded bundles can exercise the scorer in research; they are not admitted as live production evidence. The public read-only smoke check returned native REST payloads from both venues, connected to both WS routes, and observed Bybit’s subscription acknowledgment. It did not observe a liquidation event in that brief window, and no live positive scanner publication or live reachability frequency is claimed.

The offline test [`tests/v3-32-production-evidence.test.mts`](../../tests/v3-32-production-evidence.test.mts) exercises a strong **synthetic TREND / LONG** setup through the native payload parsers and production mapping:

| Family | Signed value | Regime weight | Effective weight | Adjusted contribution |
|---|---:|---:|---:|---:|
| Price structure | 0.96 | 16 | 13.44 | 12.902 |
| Trend momentum | 0.97 | 18 | 15.12 | 14.666 |
| Derivatives positioning | 1.00 | 12 | 12 | 12.000 |
| Aggressor flow | 97/99 | 14 | 14 | 13.717 |
| L2 liquidity | 0.00 | 10 | 10 | 0.000 |
| Funding | 1.00 | 8 | 8 | 8.000 |
| Liquidation stress | 77/83 | 8 | 8 | 7.422 |
| Volatility regime | 0.25 | 14 | 11.76 | 2.940 |

Raw **77.46**, three correlated price-family pairs discount **5.811** points, measured coverage **100%**, adjusted **71.65**. Remove liquidation evidence, and measured coverage falls to **92%** and the adjusted result to **59.09**, rejected at **70**. No threshold, regime weight, or independence rule is changed. This establishes score mapping reachability, not observed market conditions, positive production scanner E2E, or approval frequency.
