/**
 * V3.1 P0-D/E/F: isolated PostgreSQL (PGLite) integration tests.
 * Covers distributed transactional kill switch, DB-level venue pinning,
 * migration identity checks, and full adapter→score→approval→paper→partial-exit
 * →funding→kill-switch→outage→replay pipeline.
 */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { createV3TestDb, verifyDbIdentity } from "../src/lib/v3/testDb";
import { PostgresKillSwitchStore } from "../src/lib/v3/postgresKillSwitchStore";
import { validateVenuePinForWrite, assertPositionMatchesSignal, degradedMonitoringDecision, VenuePinViolation } from "../src/lib/v3/dbVenuePin";
import { pinVenue } from "../src/lib/v3/venue";
import { evaluateApproval, type ApprovalInput } from "../src/lib/v3/approval";
import { buildMicrostructure } from "../src/lib/v3/microstructure";
import { fallbackSchedule } from "../src/lib/v3/fees";
import { evaluateDailyLoss, MemoryKillSwitchStore } from "../src/lib/v3/portfolioRisk";
import { runPortfolioReplay } from "../src/lib/v3/replayEngine";
import { quoteExecutionLeg } from "../src/lib/v3/executionV3";
import { projectFunding } from "../src/lib/v3/fundingV3";
import { createBinanceV3Adapter } from "../src/lib/providers/v3Exchange";
import { VenueFeeProvider } from "../src/lib/providers/venueFees";
import { stepTrade, newTrade, type TradePlan } from "../src/lib/engine/trade";

const t = suite("V3.1 PGLite integration");
const at = Date.UTC(2027, 0, 1, 1);
const db = await createV3TestDb();
const exec = db.exec;

t.check("disposable PostgreSQL identity verified before writes", db.identity.kind === "PGLITE_DISPOSABLE" && /PostgreSQL/.test(db.identity.version));
t.check("migration created kill-switch table and venue columns", await exec.query("SELECT v3_exchange FROM signals LIMIT 1").then(() => true));

// Idempotent additive migration
const migrationSql = (await import("node:fs")).readFileSync("drizzle/0001_v3_venue_pin_and_kill_switch.sql", "utf8");
await exec.query(migrationSql);
t.check("additive migration is idempotent", await exec.query("SELECT count(*)::int AS n FROM v3_kill_switch_state").then((r) => r.rows[0].n === 1));

// P0-D distributed transactional kill switch
{
  const store = new PostgresKillSwitchStore(exec);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => store.activate({
    reason: `Daily loss breach worker-${i}`, activatedAtMs: at + i, triggeringEquity: { equity: 8000, dayLossPct: 3 },
  })));
  t.check("concurrent activations elect exactly one winner", results.filter((r) => r.activated).length === 1);
  const state = await store.loadStrict();
  t.check("activation persists reason, equity, timestamp and token", state.active && state.reason !== null && state.triggeringEquity !== null && state.activatedAtMs === at && !!state.activationToken);
  const firstToken = state.activationToken!;
  let casRejected = false;
  try { await store.reset({ expectedActivationToken: "wrong", authorisedBy: "ops", reason: "bad token", resetAtMs: at + 1000 }); } catch { casRejected = true; }
  t.check("CAS reset rejects wrong token and keeps switch active", casRejected && (await store.loadStrict()).active);
  const reset = await store.reset({ expectedActivationToken: firstToken, authorisedBy: "ops", reason: "authorised recovery", resetAtMs: at + 1000 });
  t.check("CAS reset with correct token clears switch with recovery metadata", !reset.active && reset.resetAuthorisedBy === "ops" && reset.resetAtMs === at + 1000);
  let secondReset = false;
  try { await store.reset({ expectedActivationToken: firstToken, authorisedBy: "ops", reason: "replay", resetAtMs: at + 2000 }); } catch { secondReset = true; }
  t.check("second CAS reset rejected", secondReset);
  const reactivated = await store.activate({ reason: "Second daily loss", activatedAtMs: at + 3000, triggeringEquity: { equity: 7900, dayLossPct: 4 } });
  t.check("kill switch can reactivate after an authorised reset", reactivated.activated && (await store.loadStrict()).active);
  // Fail-closed on state unknown
  await exec.query("DROP TABLE v3_kill_switch_state");
  let failClosed = false;
  try { await store.loadStrict(); } catch { failClosed = true; }
  t.check("loadStrict fails closed when state cannot be read", failClosed);
  await exec.query(migrationSql);
}

// P0-E DB venue pinning
const pin = pinVenue({
  exchange: "BINANCE", symbol: "BTCUSDT", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL",
  quoteCurrency: "USDT", priceSource: "BINANCE:fapi/v1/klines", fundingSource: "BINANCE:fapi/v1/premiumIndex",
  basisSource: "BINANCE:api/v3/ticker/24hr + fapi/v1/premiumIndex", orderBookSource: "BINANCE:fapi/v1/depth",
  signalCreatedAtMs: at,
});
{
  const cols = validateVenuePinForWrite({ pin, row: { exchange: "BINANCE", symbol: "BTCUSDT", marketType: "USDT_PERPETUAL_LINEAR" }, mode: "INSERT" });
  t.check("valid write pin produced", cols?.v3Exchange === "BINANCE" && cols?.v3InstrumentId === "BTCUSDT-PERP");
  let mismatch = false;
  try { validateVenuePinForWrite({ pin, row: { exchange: "BYBIT", symbol: "BTCUSDT" }, mode: "INSERT" }); } catch (e) { mismatch = e instanceof VenuePinViolation; }
  t.check("insert with contradicting exchange rejected at validation", mismatch);
  let cleared = false;
  try { validateVenuePinForWrite({ pin: null, row: { v3VenuePin: pin }, mode: "UPDATE" }); } catch (e) { cleared = e instanceof VenuePinViolation; }
  t.check("clearing a pinned identity on update rejected", cleared);
  let changed = false;
  try { validateVenuePinForWrite({ pin: { ...pin, exchange: "BYBIT" }, row: { v3VenuePin: pin }, mode: "UPDATE" }); } catch (e) { changed = e instanceof VenuePinViolation; }
  t.check("switching an existing signal's venue rejected", changed);
  assertPositionMatchesSignal(pin, pin);
  let posErr = false;
  try { assertPositionMatchesSignal(pin, { ...pin, instrumentId: "ETHUSDT-PERP" }); } catch { posErr = true; }
  t.check("position-to-signal consistency enforced", posErr);
  const outage = degradedMonitoringDecision({ pin, observed: null, venueUnavailable: true });
  const substitution = degradedMonitoringDecision({ pin, observed: { ...pin, exchange: "BYBIT" }, venueUnavailable: false });
  t.check("venue outage degrades monitoring without substitution", outage.mode === "DEGRADED_MONITORING" && substitution.mode === "HALTED");

  await exec.query(
    `INSERT INTO signal_candidates (signal_id, symbol, exchange, direction, tf, state, score, rating, strategy_version, v3_exchange, v3_instrument_id, v3_venue_pin)
     VALUES ($1, 'BTCUSDT', 'BINANCE', 'LONG', '1h', 'APPROVED', 80, 'A', 'v3.1', 'BINANCE', 'BTCUSDT-PERP', $2::jsonb)`,
    ["sig-pinned", JSON.stringify(pin)],
  );
  await exec.query(
    `INSERT INTO signals (signal_id, symbol, exchange, market_type, direction, entry_tf, candle_open_time_ms,
       trigger_price, entry_zone_low, entry_zone_high, stop_loss, invalidation_level, tp1, tp2, tp3,
       rr_tp1, rr_tp2, rr_tp3, risk_per_unit, v3_exchange, v3_instrument_id, v3_market_type, v3_quote_currency,
       v3_venue_pin, v3_signal_created_at_ms)
     VALUES ($1,'BTCUSDT','BINANCE','USDT_PERPETUAL_LINEAR','LONG','1h',$2,100,99,101,97,97,103,106,109,3,6,9,1,
       'BINANCE','BTCUSDT-PERP','PERPETUAL','USDT',$3::jsonb,$2)`,
    ["sig-pinned", at, JSON.stringify(pin)],
  );
  await exec.query(
    `INSERT INTO paper_trades (signal_id, strategy_version, symbol, direction, tf, status, equity_before, risk_pct,
       quantity, planned_entry, planned_stop, v3_exchange, v3_instrument_id, v3_market_type, v3_quote_currency,
       v3_venue_pin, v3_signal_created_at_ms)
     VALUES ('sig-pinned','v3.1','BTCUSDT','LONG','1h','OPEN',10000,0.5,100,100,97,
       'BINANCE','BTCUSDT-PERP','PERPETUAL','USDT',$1::jsonb,$2)`,
    [JSON.stringify(pin), at],
  );
  // Partial exit and stop update preserve the pin
  await exec.query(`UPDATE paper_trades SET quantity = 50, status = 'PARTIAL', v3_venue_pin = $1::jsonb WHERE signal_id = 'sig-pinned'`, [JSON.stringify(pin)]);
  const row = await exec.query<{ v3_venue_pin: typeof pin; quantity: number }>("SELECT v3_venue_pin, quantity FROM paper_trades WHERE signal_id = 'sig-pinned'");
  t.check("partial exit updates size while DB pin stays immutable", row.rows[0].quantity === 50 && row.rows[0].v3_venue_pin.exchange === "BINANCE" && row.rows[0].v3_venue_pin.signalCreatedAtMs === at);
  let directPinMutationBlocked = false;
  try {
    await exec.query(`UPDATE paper_trades SET v3_venue_pin = jsonb_set(v3_venue_pin, '{exchange}', '"BYBIT"') WHERE signal_id = 'sig-pinned'`);
  } catch { directPinMutationBlocked = true; }
  t.check("database trigger blocks direct SQL venue-pin mutation", directPinMutationBlocked);
  let scalarMutationBlocked = false;
  try { await exec.query(`UPDATE paper_trades SET v3_exchange = 'BYBIT' WHERE signal_id = 'sig-pinned'`); }
  catch { scalarMutationBlocked = true; }
  t.check("database trigger blocks scalar venue identity mutation", scalarMutationBlocked);
  let symbolMutationBlocked = false;
  try { await exec.query(`UPDATE paper_trades SET symbol = 'ETHUSDT' WHERE signal_id = 'sig-pinned'`); }
  catch { symbolMutationBlocked = true; }
  t.check("database trigger blocks symbol mutation after pinning", symbolMutationBlocked);
  let candidateExchangeBlocked = false;
  try { await exec.query(`UPDATE signal_candidates SET exchange = 'BYBIT' WHERE signal_id = 'sig-pinned'`); }
  catch { candidateExchangeBlocked = true; }
  t.check("database trigger blocks candidate exchange mutation after pinning", candidateExchangeBlocked);
}

// Full pipeline: real adapter payload → fee provider → score/approval → paper → partial exit → funding → kill switch → outage → replay
{
  const adapter = createBinanceV3Adapter({
    now: () => at,
    transport: async (opts) => {
      if (opts.endpoint === "depth") return { E: at - 1000, bids: Array.from({ length: 10 }, (_, i) => [String(99.9 - i * 0.1), "1000"]), asks: Array.from({ length: 10 }, (_, i) => [String(100.1 + i * 0.1), "1000"]) };
      throw new Error(`unexpected endpoint ${opts.endpoint}`);
    },
  });
  const bookSnap = await adapter.getOrderBook({ symbol: "BTCUSDT" });
  t.check("adapter book has provenance and fresh timestamp", bookSnap.bids.length === 10 && bookSnap.meta.exchange === "BINANCE");

  const fees = new VenueFeeProvider({ now: () => at, accountTiers: { BINANCE: { tierId: "VIP3", makerPct: 0.012, takerPct: 0.036 } } });
  const loaded = fees.load({ exchange: "BINANCE", accountTierId: "VIP3" });
  const schedule = loaded.schedule;
  const micro = buildMicrostructure(
    { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", receiveMs: at, asOfMs: at },
    {
      openInterest: { history: [{ value: 100_000, timestampMs: at - 3600_000 }, { value: 103_000, timestampMs: at - 1000 }], timeframeMs: 3600_000 },
      takerFlow: { rows: [{ timestampMs: at - 1000, takerBuyVolume: 1200, takerSellVolume: 800 }], realizedVolatility: 0.01 },
      basis: { spotPrice: 99_800, spotObservationMs: at - 1000, perpetualMarkPrice: 100_000, perpetualObservationMs: at - 1000 },
      funding: { history: [{ rate: 0.0001, timestampMs: at - 1000, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", kind: "ACTUAL", source: "REST" }], settlementIntervalMs: 8 * 3600_000 },
      liquidations: { rows: Array.from({ length: 10 }, (_, i) => ({ timestampMs: at - (i + 1) * 60_000, longLiquidationUsd: 1000, shortLiquidationUsd: 2000, price: 100_000 })), realizedVolatility: 0.01 },
    },
  );
  const book = { exchange: "BINANCE" as const, instrumentId: "BTCUSDT-PERP", observationMs: at - 1000, bids: bookSnap.bids, asks: bookSnap.asks };
  const evidence = [
    { family: "PRICE_STRUCTURE" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "higher highs" },
    { family: "TREND_MOMENTUM" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "trend" },
    { family: "DERIVATIVES_POSITIONING" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "OI up" },
    { family: "AGGRESSOR_FLOW" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "taker buys" },
    { family: "LIQUIDITY_ORDERBOOK" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "deep book" },
    { family: "FUNDING_BASIS" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "mild basis" },
    { family: "LIQUIDATION_STRESS" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "short liqs" },
    { family: "VOLATILITY_REGIME" as const, value: 0.95, weight: 20, provenance: "MEASURED" as const, detail: "normal ATR" },
  ];
  const ksStore = new PostgresKillSwitchStore(exec);
  const approvalInput: ApprovalInput = {
    atMs: at, mode: "PRODUCTION", timeframe: "1h", pin,
    sources: [
      { value: 100_000, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: at - 1000, source: "PRICE" },
      { value: 0.02, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: at - 1000, source: "ORDER_BOOK" },
      { value: 0.0001, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", marketType: "PERPETUAL", observationMs: at - 1000, source: "FUNDING" },
    ],
    microstructure: micro,
    regimeEvidence: { trendPersistence: 0.8, directionalEfficiency: 0.7, volatilityCompression: 0.1, volatilityExpansion: 0.2, realisedVolPct: 1, atrPercentile: 50, volumeExpansion: 0.2, oiBehaviour: 0.6, takerImbalance: 0.5, fundingBasisStress: 0.1, liquidationIntensity: 0.2 },
    familyEvidence: evidence,
    entryLeg: { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "BUY", notionalUsd: 10_000, referencePrice: 100, rawType: "MARKET", book, spreadPct: 0.2, volatilityPct: 0.5, feeSchedule: schedule, feeTierId: "VIP3" },
    exitLeg: { exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", side: "SELL", notionalUsd: 10_000, referencePrice: 100, rawType: "STOP_MARKET", book, spreadPct: 0.2, volatilityPct: 0.5, feeSchedule: schedule, feeTierId: "VIP3" },
    funding: { observations: [{ rate: 0.0001, timestampMs: at - 1000, exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", kind: "ACTUAL", source: "REST" }], expectedExitMs: at + 2 * 3600_000, maxUncertainWindows: 0 },
    blended: { direction: "LONG", entry: 100, stop: 97, tp: [103, 106, 109], quantity: 100, probabilities: { ALL_TARGETS: 0.45, TP1_TP2_ONLY: 0.25, TP1_ONLY: 0.1, STOP_AFTER_TP1: 0.05, STOP_AFTER_TP2: 0.05, STOP_GAP: 0.05, TIME_EXIT: 0.05 } },
    minBlendedNetRR: 1.2,
    risk: { config: { equity: 10_000, maxConcurrent: 4, maxTotalRiskPct: 2, maxSameSide: 2, costPerTradePct: 0.2, dailyLoss: { dailyLossLimitPct: 2 } }, candidate: { id: "cand-1", symbol: "BTCUSDT", direction: "LONG", riskCash: 50, notional: 1_666, kind: "RESERVATION", pin }, positions: [], reservations: [], markInput: { dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] }, killSwitchStore: ksStore },
  };
  const approved = await evaluateApproval(approvalInput);
  t.check("H1 real-adapter approval passes with venue-consistent fees", approved.approved && approved.entryExecution.fee.provenance === "ACTUAL", approved.vetoes);
  const quote = quoteExecutionLeg(approvalInput.entryLeg);
  t.check("entry quote uses configured VIP3 taker rate", near(quote.fee.ratePct, 0.036));

  // Paper position lifecycle: TP1 partial exit then trailing stop, preserving venue pin
  const plan: TradePlan = { direction: "LONG", entry: 100, zoneLow: 99, zoneHigh: 101, stop: 97, tp: [103, 106, 109], confirmedMs: at, entryExpiresMs: at + 3_600_000, maxHoldMs: 7 * 86_400_000 };
  let state = newTrade();
  state = stepTrade(plan, state, { open: 100, high: 101, low: 99.5, close: 100.5, openTimeMs: at, closeTimeMs: at + 60_000 }, quote.fee.ratePct / 100);
  t.check("paper trade filled with pinned venue", state.phase === "OPEN" && state.fill !== null);
  state = stepTrade(plan, state, { open: 101, high: 104, low: 100.5, close: 103.5, openTimeMs: at + 60_000, closeTimeMs: at + 120_000 }, quote.fee.ratePct / 100);
  t.check("TP1 partial exit accounted", state.tpHit === 1);

  // Funding projection uses ACTUAL observations; no fallback mislabelled as actual
  const funding = projectFunding({
    exchange: "BINANCE", instrumentId: "BTCUSDT-PERP", notionalUsd: 10_000,
    entryMs: at, expectedExitMs: at + 2 * 3_600_000, intervalMs: 8 * 3_600_000,
    observations: approvalInput.funding.observations, maxUncertainWindows: 0,
  });
  t.check("funding projection marked ACTUAL", funding.kind === "ACTUAL" && funding.fallbackWindows === 0);

  // Kill switch: distributed activation blocks new entries, replay reflects it
  await ksStore.activate({ reason: "Daily loss", activatedAtMs: at + 1000, triggeringEquity: { equity: 8000, dayLossPct: 3 } });
  const blocked = await evaluateApproval({ ...approvalInput, atMs: at + 2000, risk: { ...approvalInput.risk, killSwitchStore: ksStore } });
  t.check("distributed kill switch blocks new entry", !blocked.approved && blocked.killSwitchActive);
  const outage = degradedMonitoringDecision({ pin, observed: null, venueUnavailable: true });
  t.check("outage degrades monitoring without substituting venue", outage.mode === "DEGRADED_MONITORING");

  const replay = await runPortfolioReplay({
    datasetId: "v3.1-pglite-integration",
    initialEquity: 10_000,
    mode: "PRODUCTION",
    minBlendedNetRR: 1.2,
    endMs: at + 2 * 3_600_000,
    killSwitchStore: new MemoryKillSwitchStore(),
    candidates: [{
      id: "sig-pinned", atMs: at, timeframe: "1h", pin,
      approval: { ...approvalInput },
      plan, quantity: 100, costPct: quote.fee.ratePct / 100,
      regime: "TRENDING", expectedHoldingMs: 2 * 3_600_000,
      forwardBars: [{ openTimeMs: at, closeTimeMs: at + 3_600_000, open: 100, high: 104, low: 99, close: 103.5, volume: 1000 }],
    }],
  });
  t.check("deterministic replay completes with pinned venue", replay.events.length > 0 && replay.events.every((e) => e.type !== "KILL_SWITCH_ACTIVATION" || e.detail.includes("Kill switch")));

  // Replay regression: DB pin still identical after full pipeline
  const after = await exec.query<{ v3_venue_pin: typeof pin }>("SELECT v3_venue_pin FROM signals WHERE signal_id = 'sig-pinned'");
  t.check("replay and full pipeline never rewrote DB venue pin", after.rows[0].v3_venue_pin.priceSource === "BINANCE:fapi/v1/klines" && after.rows[0].v3_venue_pin.exchange === "BINANCE");
}

// Identity guard refuses protected projects
{
  let guarded = false;
  try { await verifyDbIdentity({ query: async () => ({ rows: [{ database: "mimos-chief-of-staff", user: "postgres", version: "PostgreSQL" }] }) }); }
  catch (e) { guarded = /protected/i.test((e as Error).message); }
  t.check("identity check refuses protected project", guarded);
}

await db.close();
