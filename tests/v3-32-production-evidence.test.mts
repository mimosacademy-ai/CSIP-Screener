import { suite, near } from "./v3-helpers.mts";
import { syntheticBinanceEvidence } from "./v3-32-evidence-fixture.mts";
import { DEFAULT_SETTINGS } from "../src/lib/config";
import { DEFAULT_VETO_CONFIG, scoreV3, type FeatureFamily } from "../src/lib/v3/featureScore";
import { productionFamilyEvidence, type ProductionApprovalFacts } from "../src/lib/v3/productionApproval";
import { loadProductionVenueEvidence } from "../src/lib/providers/productionEvidence";

const t = suite("V3.2 production evidence reachability (synthetic, offline)");
const atMs = Date.UTC(2027, 0, 1, 1);
const { evidence: venueEvidence, afterGap } = await syntheticBinanceEvidence(atMs);

const facts = {
  atMs, venueEvidence, exchange: "BINANCE", symbol: "BTCUSDT", mode: "RESEARCH",
  rec: { direction: "LONG" } as ProductionApprovalFacts["rec"],
  leg: {
    close: 50000, ema: { side: 1 }, smc: { trendAgrees: true, choch: true },
    macd: { agrees: true, expanding: true }, asi: { agrees: true, rising: true },
    features: { swing: "HH_HL", rangePos: 0.2, emaStack: 1, slopeAtr: 2, rsi: 70, atrRank: 0.5, volumeBalance: 1 },
  } as ProductionApprovalFacts["leg"],
  flow: {
    exchange: "BINANCE", symbol: "BTCUSDT", instrument: "USDT_PERPETUAL", bid: 49999, ask: 50001,
    spreadPct: 0.004, depthUsd: 1_000_000, imbalance: 1, fundingRate: -0.0005, turnover24h: null, openInterestUsd: null,
    exchangeTimeMs: atMs - 1000, fundingObservationMs: atMs - 2000, receivedAtMs: atMs - 500,
  },
  settings: DEFAULT_SETTINGS,
} as const;
const family = (name: FeatureFamily, patch: Partial<typeof facts> | Partial<Parameters<typeof productionFamilyEvidence>[0]> = {}) =>
  productionFamilyEvidence({ ...facts, ...patch }).find((e) => e.family === name)!;
const calculate = (patch: Partial<Parameters<typeof productionFamilyEvidence>[0]> = {}) => scoreV3({
  regime: "TREND", regimeDirection: "BULL", evidence: productionFamilyEvidence({ ...facts, ...patch }),
});

const score = calculate();
t.check("fixture is not a live market capture", venueEvidence.origin === "SYNTHETIC_FIXTURE");
t.check("the unchanged default score threshold is reachable after independence weighting", DEFAULT_VETO_CONFIG.minScore === 70
  && score.score === 71.65 && score.rawScore === 77.46 && score.independencePenalty === 5.811
  && score.direction === "LONG" && score.vetoes.length === 0, score);
t.check("L2 has measured coverage but no directional contribution", family("LIQUIDITY_ORDERBOOK").value === 0
  && family("LIQUIDITY_ORDERBOOK").provenance === "MEASURED");
t.check("taker ratio uses valid native aggregate trades, not candle/book volume", near(family("AGGRESSOR_FLOW").value!, 97 / 99));
t.check("liquidation is signed from actual force-order side; duplicates, malformed, other symbol and overlapping prints excluded",
  venueEvidence.liquidations?.rows.length === 3 && near(family("LIQUIDATION_STRESS").value!, 77 / 83), venueEvidence.liquidations);
t.check("disconnect immediately drops the prior connection's liquidation rows", afterGap === null);
const withoutLiq = calculate({ venueEvidence: { ...venueEvidence, liquidations: null } });
t.check("without liquidation the same evidence does not reach 70", withoutLiq.score === 59.09 && withoutLiq.qualityPenalty === 8
  && withoutLiq.vetoes.some((v) => /below 70/.test(v)), withoutLiq);
t.check("neither candle volume nor L2 imbalance can stand in for taker flow", family("AGGRESSOR_FLOW", {
  venueEvidence: { ...venueEvidence, aggressorFlow: null },
}).provenance === "MISSING");
t.check("mismatched contract cannot earn liquidation weight", family("LIQUIDATION_STRESS", { symbol: "ETHUSDT" }).provenance === "MISSING");
t.check("future receipts are never as-of evidence", family("AGGRESSOR_FLOW", { atMs: atMs - 1 }).provenance === "MISSING");
t.check("stale taker packets are explicit and carry no value", (() => {
  const entry = family("AGGRESSOR_FLOW", { atMs: atMs + 60_000 });
  return entry.value === null && entry.provenance === "STALE";
})());
t.check("fresh L2 cannot resuscitate stale funding", family("FUNDING_BASIS", { flow: { ...facts.flow, fundingObservationMs: atMs - 45_000 } }).provenance === "STALE");
t.check("synthetic and recorded observations are not treated as live production evidence", calculate({ mode: "PRODUCTION" }).score < 70
  && family("LIQUIDATION_STRESS", { mode: "PRODUCTION", venueEvidence: { ...venueEvidence, origin: "RECORDED_PROVIDER" } }).provenance === "ESTIMATED");
const unsupported = await loadProductionVenueEvidence({ exchange: "UNSUPPORTED", symbol: "BTCUSDT" });
t.check("unsupported exchange has no substitute venue inputs", !unsupported.openInterest && !unsupported.aggressorFlow && !unsupported.liquidations);
t.done();
