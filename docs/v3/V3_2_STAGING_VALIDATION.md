# CSIP-Screener V3.2 isolated staging validation

Branch: `development/v3.2-reliability`. **Staging acceptance denied.** This is an infrastructure validation, not a profitability result. No push, merge, deployment, production database access, private exchange API, credentials, or orders. Production H1/H4 and research-only M15 policies are unchanged.

## 1. E2E and PostgreSQL concurrency

| Check | Classification | Evidence and scope |
| --- | --- | --- |
| Destructive E2E authorization guard | VERIFIED PASS | `npm run test:e2e` refused a synthetic loopback `_test` URL without `CSIP_E2E_DISPOSABLE_TARGET`, before opening the pool or truncating. Its nonzero exit was expected. |
| Production timeframe guard | VERIFIED PASS | Direct `publishSignal` probe before any database call: M15 rejected by timeframe even if enabled in the caller; H1 and H4 proceeded to level checks and rejected the deliberately invalid stop. Not a publication test. |
| Positive H1/H4 scanner publication fixtures | BLOCKED | The legacy harness still uses M15 and a `TEST` venue. Changing timeframe strings alone would not produce a valid fixture: the scanner cannot reach its default approval score with its current production evidence. No bypass or weakened assertion was added. |
| Venue-pin migration, kill-switch persistence, concurrent latch activation | VERIFIED PASS | Disposable **PGlite** only: existing migration applied twice; contradictory venue identities refused; latch persisted across store instances; concurrent latch activation selected a single winner. |
| Migration and latch persistence on a real PostgreSQL service | BLOCKED | No specifically authorized disposable service or local PostgreSQL tooling identified. No migration was applied to an external database. |
| Concurrent scanner publication, unique signal insertion, transactional rollback on real PostgreSQL | BLOCKED | PGlite verified idempotence of the approved-only insert callback, not independent scanner sessions or rollback of the complete publication transaction. |
| Account-wide reservation consistency | VERIFIED FAIL | Static review: `src/lib/engine/v3scanner.ts` takes a publisher lock but uses the panel's earlier account and size. `approvalPipeline.ts` reads commitments separately; monitor fills and closes do not share the publisher lock. Same-symbol exclusion also relies on the earlier panel decision. A duplicate signal ID is not the same as a competing setup for the same symbol. No database race was reproduced against a real server. |
| Transient DB errors and missing snapshots | VERIFIED PASS | Offline monitor decision tests cover skipping a transient error, using an available snapshot, and classifying missing snapshots without inventing costs. |
| Malformed non-null cost basis | VERIFIED FAIL | Static review: the monitor’s snapshot classifier treats any non-null payload as processable. `quoteFromSnapshot` can then throw on the same saved basis every pass; the monitor logs and retries without marking that basis unavailable. |
| Real monitor recovery and stale snapshot integration | BLOCKED | Not exercised through PostgreSQL. Snapshot age alone is not a reason to rewrite an immutable approval-time cost basis; fixtures must separately cover stale market observations and missing, malformed, or mismatched saved basis. |

## 2. Public exchange connectivity

BTCUSDT linear perpetual observations on **2027-01-01 UTC**; all requests were anonymous and read-only. Times below are source exchange milliseconds since epoch unless explicitly described as local time. Raw logs are `csip-v32-staging-exchange.json`, `csip-v32-staging-adapters.json`, `csip-v32-staging-ws.json`, `csip-v32-staging-app-reconnect.json`, and `csip-v32-staging-scanner-flow.json` in the OpenCode temp directory.

| Venue/source | Observation | Data quality / classification |
| --- | --- | --- |
| Binance `fapi.binance.com/fapi/v1/klines` (1h, 4h) | Latest closed candle `1798775999999` on each timeframe | VALID / VERIFIED PASS. Three aligned closed candles per adapter request; raw query also exposed a forming bar, excluded by the adapter's closed query bound. |
| Bybit `api.bybit.com/v5/market/kline` (`linear`, 60, 240) | Latest closed candle `1798775999999` on each timeframe | VALID / VERIFIED PASS. Three aligned closed candles per adapter request; raw query also exposed a forming bar. |
| Binance `fapi.binance.com/fapi/v1/depth` | `1798776840872`, 2,707 ms old; bid/ask `49211.7 / 49211.8`; midpoint spread `0.0002032035%` | VALID / VERIFIED PASS for observed freshness and spread. |
| Bybit `api.bybit.com/v5/market/orderbook` | `1798776841321`, 2,856 ms old; bid/ask `49209.5 / 49209.6`; midpoint spread `0.0002032126%` | VALID / VERIFIED PASS for observed freshness and spread. |
| Binance scanner `getFlow`, futures depth | `1798777278883`, 2,848 ms old; spread `0.0002031775%` | VALID / VERIFIED PASS. The scanner adapter's reported spread matched an independent midpoint calculation. |
| Bybit scanner `getFlow`, linear order book | `1798777279121`, 2,819 ms old; spread `0.0002031763%` | VALID / VERIFIED PASS. The scanner adapter's reported spread matched an independent midpoint calculation. |
| Binance `fapi.binance.com/fapi/v1/exchangeInfo` | Adapter received `04:14:03.771Z` local UTC; raw exchange-info server timestamp `1798703675465`, not a quote-freshness signal | VALID / VERIFIED PASS. Tick `0.1`, quantity step/min `0.001`, market max `120`, min notional `50`; `0.2317` rounded down to `0.231` with no order sent. |
| Bybit `api.bybit.com/v5/market/instruments-info` | Adapter received `04:14:04.252Z` local UTC; raw targeted response timestamp `1798776790054` | VALID / VERIFIED PASS. Tick `0.1`, quantity step/min `0.001`, market max `150`, min notional `5`; `0.2317` rounded down to `0.231`. |
| Binance `wss://fstream.binance.com/market/stream` | `1798776805007` and `1798776812479` | VALID / VERIFIED PASS for clean close, public resubscription, and aligned unconfirmed candle on both sessions. |
| Bybit `wss://stream.bybit.com/v5/public/linear` | `1798776802832` and `1798776805832` | VALID / VERIFIED PASS for clean close, public resubscription, and aligned unconfirmed candle on both sessions. |
| Application candle-stream automatic reconnect, Binance | `1798777218245` then `1798777227288` | VALID / VERIFIED PASS. Actual app stream opened a second live socket after a controlled close; forming data stayed out of the closed cache. |
| Application candle-stream automatic reconnect, Bybit | `1798777226832` then `1798777230832` | VALID / VERIFIED PASS. Actual app stream opened a second live socket after a controlled close; forming data stayed out of the closed cache. |
| Live rate-limit recovery and recovery after an unplanned network outage | No throttling or uncontrolled outage induced | NOT TESTED live. Mocked tests verified Bybit cooldown/admission recovery and simulated outage reconnect; these are not live failover results. |

The WebSocket probe used the 15-minute feed only to observe transport and forming-bar metadata. It did not generate or publish M15 signals.

## 3. Production/replay parity

See [`V3_2_STAGING_PARITY.json`](V3_2_STAGING_PARITY.json). The same synthetic facts fed the production approval adapter and the actual portfolio replay function. The complete case and missing-book veto agreed. **VERIFIED FAIL:** with missing stress history production returned `UNKNOWN` and replay approved. Replay constructs its own risk input without the production stress budget, factors, or return series. Common-input calls to the shared approval function are not proof of engine-to-engine parity.

Full comparison using identical *recorded* observations through the scanner and replay is **BLOCKED**. Independent candidate generation, direction, individual feature scores, adjusted score, regime, execution costs, entry/invalidation conditions, and final lifecycle state are **NOT TESTED** for full parity. The synthetic replay had no forward bars and does not establish fill or exit parity.

## 4. Approval/rejection diagnostics

**VERIFIED PASS** for the synthetic diagnostic: 3 candidates; 1 approved, 1 rejected, 1 `UNKNOWN`. All 3 were LONG BTCUSDT H1 in TREND; SHORT and H4 had no samples. Adjusted scores: `71.75`, `52.27`, `71.75`; raw scores: `77.56`, `57.04`, `77.56`. Missing book produced the venue veto and a below-threshold score veto. Missing factor/return history produced `UNKNOWN`. **NOT TESTED** for live scanner counts and distributions; these fixture counts are not live candidate rates.

**VERIFIED FAIL — production score reachability.** The actual scanner does not supply liquidation evidence. The scoring adapter also gives order-book quality zero directional contribution and caps volatility evidence magnitude at 0.25. Even granting full magnitude to all remaining families and ignoring correlation discounts, the highest upper bound across regimes is **65.78**, below the unchanged **70** threshold. This is a conservative bound from the configured weights and production inputs, not a sampled score. Do not change thresholds to compensate. Finish approved evidence integration and verify score reachability before attempting a positive scanner E2E.

## 5. Worker reliability

| Scenario | Classification | Evidence and scope |
| --- | --- | --- |
| Startup host pinning with `APP_DATABASE_URL` override | VERIFIED PASS after fix | Actual worker subprocess, synthetic loopback inputs, no database traffic. Before the fix, the pin inspected `DATABASE_URL` even though the pool prefers `APP_DATABASE_URL`. The worker now checks the same effective URL as the pool. |
| Single-flight, bounded intake during shutdown, heartbeat readiness, scan-lane failure/recovery | VERIFIED PASS | Local task tests; monitor lane completed while scan was in flight, both ran again after injected scan failure. Does not demonstrate worker-process failover or real DB readiness. |
| Protective monitoring after entire scanner process fails | VERIFIED FAIL | Static topology: lifecycle monitoring is in the scanner process, while the dedicated monitor probes venue health only. Independent lanes do not survive process loss. |
| Startup with healthy DB, restart, lease expiration/loss, duplicate workers, graceful process shutdown, DB/exchange disconnection, persistent latch across real worker restarts | BLOCKED | Needed an authorized disposable PostgreSQL service and isolated worker processes. Current advisory lease is session-scoped, not a timed lease; test release after session loss rather than assuming a TTL. PGlite latch and local task tests are narrower than these process scenarios. |

## 6. Regression and change scope

`npm test` (complete run), standalone `npm run test:v3`, `npm run lint`, `npm run typecheck`, `npm run build`, and `git diff --check`: **VERIFIED PASS**. The complete run reached the final V3 suite and included 102 coverage checks, 63 reliability checks, and 22 exchange/worker checks. The separate `npm run test:e2e` guard test is not part of `npm test` and is not a PostgreSQL E2E pass.

Exact paths edited or added during this validation pass:

- `scripts/v3-worker.mts` — pin the effective database URL before connecting; log mismatch without exposing the URL.
- `tests/e2e.test.mts` — add explicit disposable-target authorization and connected-database identity checks before destructive setup.
- `tests/v3-32-exchange-worker.test.mts` — mock cooldown recovery and scheduler-lane fault isolation; run the real worker's negative startup guard in a subprocess.
- `tests/v3-32-reliability.test.mts` — opt-in machine-readable synthetic adapter/replay comparison and score-ceiling diagnostic.
- `docs/v3/V3_2_STAGING_PARITY.json` — machine-readable parity and signal diagnostics.
- `docs/v3/V3_2_STAGING_VALIDATION.md` — this validation report.

Earlier V3.2 remediation was already in the uncommitted working tree. No strategy, score threshold, production timeframe policy, or deployment file was modified during this pass.

## 7. Required before another acceptance run

1. Approve and identify a disposable PostgreSQL instance in a dedicated test environment; explicitly authorize schema setup and destructive fixture reset there. Do not send credentials in the conversation.
2. Approve targeted remediation for production evidence reachability, shared replay/production risk inputs, account-state/reservation atomicity, and independent lifecycle monitoring. Do not relax thresholds or the production timeframe restriction.
3. Complete H1/H4 fixtures, then run real multi-session publication/reservation/rollback tests and two-process monitoring failure tests. Capture identical historical observations for full-path parity and gather paper-only scanner diagnostics before re-evaluating readiness.
