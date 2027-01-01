/**
 * V3.2 P0-4: shared production approval adapter.
 *
 * The production scanner's legacy rule score is kept as a pre-filter (it is the
 * existing validated rule set), but every setup that could become an actionable
 * signal is now passed through the same `evaluateApproval` engine used by the
 * replay harness. Nothing is published unless the shared engine returns
 * `APPROVED`; rejected and UNKNOWN decisions are not actionable.
 *
 * All mapping here is deterministic and side-effect free. Anything the venue
 * did not supply is marked MISSING; no evidence value is fabricated.
 */
import {
  clamp,
  finite,
  type ExchangeId,
  type MicrostructureFeatures,
  type TimestampedValue,
  type VenuePin,
} from "./types";
import type { ApprovalInput, ApprovalResult, ApprovalVeto } from "./approval";
import { evaluateApproval } from "./approval";
import { pinVenue } from "./venue";
import {
  DEFAULT_REGIME_CONFIG,
  REGIME_ELIGIBILITY,
  regimeEvidenceFromCandles,
  type RegimeEvidence,
  type RegimeResult,
} from "./regimeV3";
import {
  FEATURE_FAMILIES,
  DEFAULT_VETO_CONFIG,
  type FamilyEvidence,
  type FeatureFamily,
  type VetoConfig,
} from "./featureScore";
import { fallbackSchedule, type VenueFeeSchedule } from "./fees";
import { quoteExecutionLeg, roundTripExecutionQuote, type OrderBookSnapshot } from "./executionV3";
import {
  FUNDING_SCHEDULES,
  settlementTimes,
  type FundingRateObservation,
} from "./fundingV3";
import type { BlendedInput } from "./blendedRR";
import type {
  FactorSeries,
  KillSwitchStore,
  OpenMarkPosition,
  ReturnSeries,
  RiskCandidate,
} from "./portfolioRisk";
import { buildCanonicalRiskInput, riskPolicyFromSettings } from "./riskInput";
import type { Candle } from "@/lib/providers/types";
import type { MarketFlow } from "@/lib/providers/flow";
import type { ProductionVenueEvidence } from "@/lib/providers/productionEvidence";
import { NATIVE_APPROVAL_SOURCES, type V3ObservationMeta } from "@/lib/providers/v3Exchange";
import { LIQUIDATION_MAX_AGE_MS, LIQUIDATION_WINDOW_MS } from "@/lib/providers/v3LiquidationStream";
import type { AppSettings, Timeframe } from "@/lib/config";
import { TF_MS } from "@/lib/config";
import type { CandidateEvaluation } from "@/lib/engine/signal";
import type { LegState } from "@/lib/engine/confluence";
import type { AccountState } from "@/lib/agents/risk";

export type LiquidationEvidenceRow = {
  timestampMs: number;
  longLiquidationUsd: number;
  shortLiquidationUsd: number;
};

export type ProductionApprovalFacts = {
  /** Decision timestamp, epoch milliseconds. */
  atMs: number;
  timeframe: Timeframe;
  mode?: "PRODUCTION" | "RESEARCH";
  allowM15Research?: boolean;
  exchange: ExchangeId;
  symbol: string;
  instrumentId?: string;
  /** The legacy candidate that passed the existing validated rule set. */
  rec: CandidateEvaluation;
  /** Entry-timeframe leg state from the existing MTF analysis. */
  leg: LegState;
  /** Closed candles available at the decision (oldest -> newest). */
  closedCandles: readonly Candle[];
  flow: MarketFlow | null;
  /** Provenanced copies of native observations. Unavailable or stale feeds cannot earn score. */
  venueEvidence?: ProductionVenueEvidence | null;
  /** Legacy caller compatibility only: bare rows cannot earn score without venue provenance. */
  openInterest?: readonly TimestampedValue[] | null;
  liquidations?: readonly LiquidationEvidenceRow[] | null;
  previousRegime?: RegimeResult | null;
  settings: AppSettings;
  account: AccountState;
  /** Open simulated positions (from recorded fills). */
  positions: readonly OpenMarkPosition[];
  /** Other pending entries/reservations occupying the account. */
  reservations: readonly RiskCandidate[];
  riskHistoryAsOfMs?: number;
  series: readonly ReturnSeries[];
  factors: FactorSeries;
  killSwitchStore: KillSwitchStore;
  pin?: VenuePin;
  scoreConfig?: VetoConfig;
  /** Explicit execution inputs when a caller has a real multi-level book. */
  orderBook?: OrderBookSnapshot | null;
  instrument?: { tickSize?: number | null; pricePrecision?: number | null };
  /** Quantity and notional from the existing risk sizing decision. */
  quantity?: number;
  notional?: number;
};

const clamp1 = (x: number): number => clamp(x, -1, 1);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const BOOK_MAX_AGE_MS = 30_000;
const FLOW_WINDOW_MS = MINUTE_MS;

type EvidenceFacts = Pick<ProductionApprovalFacts, "atMs" | "exchange" | "symbol" | "mode" | "pin" | "rec" | "leg" | "flow" | "venueEvidence" | "settings">;
type EvidenceStatus = { provenance: FamilyEvidence["provenance"]; detail: string };

function evidenceStatus(facts: EvidenceFacts, feature: "openInterest" | "aggressorFlow" | "liquidations", meta: V3ObservationMeta | undefined, maxAgeMs: number): EvidenceStatus {
  const venue = facts.exchange === "BINANCE" ? "BINANCE" : facts.exchange === "BYBIT" ? "BYBIT" : null;
  const source = venue ? NATIVE_APPROVAL_SOURCES[venue][feature] : null;
  if (!source || !meta) return { provenance: "MISSING", detail: source ? `${source}: unavailable` : "Venue does not supply this V3 feed" };
  const info = `${meta.source}; origin=${facts.venueEvidence?.origin ?? "UNAVAILABLE"}; observedMs=${meta.observationMs}; receivedMs=${meta.receivedAtMs}`;
  if (meta.source !== source || meta.exchange !== venue || meta.instrumentId !== facts.symbol || meta.marketType !== "PERPETUAL"
    || (facts.pin && (facts.pin.exchange !== venue || facts.pin.symbol !== facts.symbol || facts.pin.marketType !== "PERPETUAL"))) {
    return { provenance: "MISSING", detail: `${info}; venue, contract or source mismatch` };
  }
  const origin = facts.venueEvidence?.origin;
  if (origin !== "LIVE_PROVIDER" && facts.mode !== "RESEARCH") return { provenance: "ESTIMATED", detail: `${info}; not eligible for production` };
  if (origin !== "LIVE_PROVIDER" && origin !== "RECORDED_PROVIDER" && origin !== "SYNTHETIC_FIXTURE") return { provenance: "MISSING", detail: `${info}; unknown origin` };
  if (!isNum(meta.observationMs) || meta.observationMs <= 0 || !isNum(meta.receivedAtMs)
    || !isNum(facts.atMs) || meta.observationMs > meta.receivedAtMs || meta.receivedAtMs > facts.atMs) {
    return { provenance: "MISSING", detail: `${info}; missing or inconsistent as-of timestamps` };
  }
  if (meta.stale || facts.atMs - meta.observationMs > maxAgeMs) return { provenance: "STALE", detail: `${info}; age exceeds ${maxAgeMs}ms` };
  return { provenance: "MEASURED", detail: info };
}

function flowIdentity(facts: EvidenceFacts): boolean {
  return Boolean(facts.flow && facts.flow.exchange === facts.exchange && facts.flow.symbol === facts.symbol
    && facts.flow.instrument === "USDT_PERPETUAL"
    && (!facts.pin || (facts.pin.exchange === facts.exchange && facts.pin.symbol === facts.symbol && facts.pin.marketType === "PERPETUAL")));
}

function flowStatus(facts: EvidenceFacts, observed: number | null | undefined, label: string): EvidenceStatus {
  const received = facts.flow?.receivedAtMs;
  const detail = `${facts.exchange}:${label}; observedMs=${observed ?? "n/a"}; receivedMs=${received ?? "n/a"}`;
  if (!flowIdentity(facts) || !isNum(observed) || observed <= 0 || !isNum(received) || observed > received || received > facts.atMs)
    return { provenance: "MISSING", detail: `${detail}; unavailable, identity mismatch or inconsistent as-of timestamps` };
  return facts.atMs - observed > BOOK_MAX_AGE_MS
    ? { provenance: "STALE", detail: `${detail}; age exceeds ${BOOK_MAX_AGE_MS}ms` }
    : { provenance: "MEASURED", detail };
}

/** Deterministic mapping of production observations to the eight V3 families. */
export function productionFamilyEvidence(facts: EvidenceFacts): FamilyEvidence[] {
  const { rec, leg, flow } = facts;
  const f = leg.features;
  const direction = rec.direction;
  const sign = direction === "LONG" ? 1 : -1;
  const out: FamilyEvidence[] = [];
  // `rel` is support for the candidate's direction in [0..1]-ish range; the
  // stored value is bullish-signed evidence (positive supports LONG).
  const add = (family: FeatureFamily, rel: number | null, provenance: FamilyEvidence["provenance"], detail: string) => {
    out.push({
      family, value: rel === null ? null : clamp1(rel * sign), weight: 10, provenance, detail,
    });
  };

  // 1. PRICE_STRUCTURE: aligned market structure / EMA side / range location.
  {
    const parts: number[] = [];
    if (isNum(leg.ema.side) && leg.ema.side !== 0) parts.push(0.35 * (leg.ema.side === sign ? 1 : -1));
    parts.push(0.25 * (leg.smc.trendAgrees ? 1 : -0.5));
    if (leg.smc.choch) parts.push(0.15);
    if (f.swing === "HH_HL") parts.push(0.15 * sign);
    else if (f.swing === "LH_LL") parts.push(-0.15 * sign);
    if (isNum(f.rangePos)) parts.push(0.10 * clamp1(sign > 0 ? (0.5 - f.rangePos) * 2 : (f.rangePos - 0.5) * 2));
    const rel = clamp1(parts.reduce((a, b) => a + b, 0));
    add("PRICE_STRUCTURE", rel, isNum(leg.close) && f.swing !== "UNKNOWN" ? "MEASURED" : "MISSING",
      `emaSide=${leg.ema.side}, trendAgrees=${leg.smc.trendAgrees}, swing=${f.swing}, rangePos=${f.rangePos ?? "n/a"}`);
  }

  // 2. TREND_MOMENTUM
  {
    let rel = 0; let seen = 0;
    if (isNum(f.emaStack)) { rel += 0.30 * sign * f.emaStack; seen++; }
    if (isNum(f.slopeAtr)) { rel += 0.15 * sign * clamp(f.slopeAtr / 2, -1, 1); seen++; }
    if (typeof leg.macd.agrees === "boolean") { rel += 0.25 * (leg.macd.agrees ? (leg.macd.expanding ? 1 : 0.6) : -0.4); seen++; }
    if (typeof leg.asi.agrees === "boolean") { rel += 0.15 * (leg.asi.agrees ? (leg.asi.rising ? 1 : 0.6) : -0.3); seen++; }
    if (isNum(f.rsi)) { rel += 0.15 * sign * clamp((f.rsi - 50) / 25, -1, 1); seen++; }
    add("TREND_MOMENTUM", seen >= 2 ? clamp1(rel) : null, seen >= 2 ? "MEASURED" : "MISSING",
      `emaStack=${f.emaStack}, slopeAtr=${f.slopeAtr ?? "n/a"}, macd=${leg.macd.agrees}, asi=${leg.asi.agrees}, rsi=${f.rsi ?? "n/a"}`);
  }

  // 3. DERIVATIVES_POSITIONING: compare adjacent hourly native quantity observations.
  {
    const oi = facts.venueEvidence?.openInterest;
    const { provenance, detail } = evidenceStatus(facts, "openInterest", oi?.meta, 2 * HOUR_MS);
    const rows = (oi?.rows ?? []).filter((r) => isNum(r.value) && r.value > 0 && isNum(r.timestampMs) && r.timestampMs > 0
      && isNum(oi?.meta.observationMs) && r.timestampMs <= oi.meta.observationMs).sort((a, b) => a.timestampMs - b.timestampMs);
    const last = rows.at(-1);
    const prev = last && rows.findLast((r) => r.timestampMs === last.timestampMs - HOUR_MS);
    const pct = prev && last?.timestampMs === oi?.meta.observationMs && oi.unit === "CONTRACTS"
      ? ((last.value - prev.value) / prev.value) * 100 : null;
    if (provenance !== "MEASURED") add("DERIVATIVES_POSITIONING", null, provenance, detail);
    else if (isNum(pct)) {
      // Rising OI alongside the candidate trend confirms participation; falling OI does not.
      add("DERIVATIVES_POSITIONING", clamp(pct / 5, -1, 1), "MEASURED", `${detail}; hourly OI change=${pct.toFixed(2)}%`);
    } else add("DERIVATIVES_POSITIONING", null, "MISSING", `${detail}; no adjacent hourly native-quantity baseline`);
  }

  // 4. AGGRESSOR_FLOW: native taker trades, no price or resting-order proxy.
  {
    const sample = facts.venueEvidence?.aggressorFlow;
    const { provenance, detail } = evidenceStatus(facts, "aggressorFlow", sample?.meta, FLOW_WINDOW_MS);
    const rows = (sample?.rows ?? []).filter((r) => r.exchange === facts.exchange && r.instrumentId === facts.symbol
      && isNum(r.timestampMs) && r.timestampMs >= facts.atMs - FLOW_WINDOW_MS
      && isNum(sample?.meta.observationMs) && r.timestampMs <= sample.meta.observationMs
      && isNum(r.takerBuyVolume) && isNum(r.takerSellVolume) && r.takerBuyVolume >= 0 && r.takerSellVolume >= 0
      && r.takerBuyVolume + r.takerSellVolume > 0);
    const buy = rows.reduce((a, r) => a + r.takerBuyVolume, 0);
    const sell = rows.reduce((a, r) => a + r.takerSellVolume, 0);
    if (provenance !== "MEASURED") add("AGGRESSOR_FLOW", null, provenance, detail);
    else if (new Set(rows.map((r) => r.timestampMs)).size >= 3 && rows.some((r) => r.timestampMs === sample?.meta.observationMs)
      && isNum(buy + sell) && buy + sell > 0) {
      out.push({ family: "AGGRESSOR_FLOW", value: clamp1((buy - sell) / (buy + sell)), weight: 10, provenance: "MEASURED",
        detail: `${detail}; taker buy=${buy}, sell=${sell} base units (${rows.length} observed seconds, bounded REST sample)` });
    } else add("AGGRESSOR_FLOW", null, "MISSING", `${detail}; insufficient recent native taker observations`);
  }

  // 5. LIQUIDITY_ORDERBOOK: execution-quality confirmation (never a directional prediction).
  {
    const spread = flow && isNum(flow.spreadPct) ? flow.spreadPct : null;
    const depth = flow && isNum(flow.depthUsd) ? flow.depthUsd : null;
    const { provenance, detail } = flowStatus(facts, flow?.exchangeTimeMs, "L2_ORDER_BOOK");
    if (provenance !== "MEASURED") add("LIQUIDITY_ORDERBOOK", null, provenance, detail);
    else if (spread !== null && spread >= 0 && depth !== null && depth >= 0 && isNum(flow?.bid) && isNum(flow?.ask)
      && flow.bid > 0 && flow.ask >= flow.bid) {
      const spreadScore = spread === null ? null : clamp(1 - spread / Math.max(0.0001, facts.settings.maxSpreadPct), -1, 1);
      const depthScore = depth === null ? null : clamp(depth / Math.max(1, facts.settings.risk.minDepthUsd) - 0.5, -1, 1);
      const quality = ((spreadScore ?? 0) + (depthScore ?? 0)) / ((spreadScore !== null ? 1 : 0) + (depthScore !== null ? 1 : 0));
      // Book quality is non-directional. It is counted as measured but never
      // converted into a fabricated bullish/bearish vote.
      out.push({
        family: "LIQUIDITY_ORDERBOOK", value: 0, weight: 10, provenance: "MEASURED",
        detail: `${detail}; spreadPct=${spread}, depthUsd=${depth}, quality=${quality.toFixed(2)}`,
      });
    } else add("LIQUIDITY_ORDERBOOK", null, "MISSING", `${detail}; invalid two-sided book`);
  }

  // 6. FUNDING_BASIS
  {
    const rate = flow && isNum(flow.fundingRate) ? flow.fundingRate : null;
    const { provenance, detail } = flowStatus(facts, flow?.fundingObservationMs, "FUNDING_TICKER");
    if (provenance !== "MEASURED") add("FUNDING_BASIS", null, provenance, detail);
    else if (rate !== null) {
      const crowdedAgainst = Math.max(0, sign * rate);
      const favorable = Math.max(0, -sign * rate);
      const rel = clamp(0.25 + (favorable / 0.0005) * 0.75 - (crowdedAgainst / 0.0005) * 0.75, -1, 1);
      add("FUNDING_BASIS", rel, "MEASURED", `${detail}; fundingRate=${rate}`);
    } else add("FUNDING_BASIS", null, "MISSING", `${detail}; funding rate unavailable`);
  }

  // 7. LIQUIDATION_STRESS: exclude the taker window so the same prints cannot earn both votes.
  {
    const sample = facts.venueEvidence?.liquidations;
    const { provenance, detail } = evidenceStatus(facts, "liquidations", sample?.meta, LIQUIDATION_MAX_AGE_MS);
    const rows = (sample?.rows ?? []).filter((r) => isNum(r.timestampMs) && r.timestampMs >= facts.atMs - LIQUIDATION_WINDOW_MS
      && r.timestampMs < facts.atMs - FLOW_WINDOW_MS && isNum(sample?.meta.observationMs) && r.timestampMs <= sample.meta.observationMs
      && isNum(r.longLiquidationUsd) && isNum(r.shortLiquidationUsd) && r.longLiquidationUsd >= 0 && r.shortLiquidationUsd >= 0
      && (r.longLiquidationUsd > 0) !== (r.shortLiquidationUsd > 0));
    const longUsd = rows.reduce((a, r) => a + r.longLiquidationUsd, 0);
    const shortUsd = rows.reduce((a, r) => a + r.shortLiquidationUsd, 0);
    if (provenance !== "MEASURED" || !sample) add("LIQUIDATION_STRESS", null, provenance, detail);
    else if (!isNum(sample.connectedAtMs) || sample.connectedAtMs <= 0 || sample.connectedAtMs > sample.meta.receivedAtMs) {
      add("LIQUIDATION_STRESS", null, "MISSING", `${detail}; connection continuity unavailable`);
    } else if (rows.some((r) => r.timestampMs >= facts.atMs - LIQUIDATION_MAX_AGE_MS)
      && isNum(shortUsd + longUsd) && shortUsd + longUsd > 0) {
      out.push({
        family: "LIQUIDATION_STRESS", value: clamp1((shortUsd - longUsd) / (shortUsd + longUsd)), weight: 10,
        provenance: "MEASURED", detail: `${detail}; connectedMs=${sample.connectedAtMs}; observed sample only, 1–60m old; long≈$${Math.round(longUsd)}, short≈$${Math.round(shortUsd)}`,
      });
    } else add("LIQUIDATION_STRESS", null, "MISSING", `${detail}; no usable liquidation observations outside the taker window`);
  }

  // 8. VOLATILITY_REGIME: context, not a directional prediction.
  {
    const rank = isNum(f.atrRank) ? f.atrRank * 100 : null;
    if (rank !== null) {
      const normal = rank >= 20 && rank <= 90;
      add("VOLATILITY_REGIME", normal ? 0.25 : -0.15, "MEASURED", `atrRank=${rank}`);
    } else add("VOLATILITY_REGIME", null, "MISSING", "ATR percentile unavailable");
  }

  // Keep deterministic family order.
  return FEATURE_FAMILIES.map((fam) => out.find((e) => e.family === fam)).filter(Boolean) as FamilyEvidence[];
}
export function productionPin(facts: Pick<ProductionApprovalFacts,
  "atMs" | "exchange" | "symbol" | "instrumentId" | "flow" | "settings"
>): VenuePin {
  return pinVenue({
    exchange: facts.exchange,
    symbol: facts.symbol,
    instrumentId: facts.instrumentId ?? `${facts.symbol}-PERP`,
    marketType: "PERPETUAL",
    quoteCurrency: facts.symbol.endsWith("USDC") ? "USDC" : "USDT",
    baseCurrency: facts.symbol.replace(/(USDT|USDC|USD)$/, ""),
    priceSource: `${facts.exchange}:CANDLE\\PRICE`,
    fundingSource: facts.flow && isNum(facts.flow.fundingRate) ? `${facts.exchange}:FUNDING` : null,
    basisSource: null,
    orderBookSource: facts.flow && isNum(facts.flow.bid) && isNum(facts.flow.ask) ? `${facts.exchange}:ORDER_BOOK` : null,
    signalCreatedAtMs: facts.atMs,
  });
}

function feeScheduleFor(settings: AppSettings, exchange: ExchangeId): VenueFeeSchedule {
  const ex = exchange.toUpperCase();
  const exec = settings.execution;
  const override = exec?.feesByExchange?.[ex] ?? exec?.feesByExchange?.[exchange];
  const maker = override?.makerPct ?? exec?.defaultMakerFeePct ?? settings.feeRatePct;
  const taker = override?.takerPct ?? exec?.defaultTakerFeePct ?? settings.feeRatePct;
  return fallbackSchedule(exchange, taker, maker);
}

/** Build the exact input the shared replay/production approval engine consumes. */
export function buildProductionApprovalInput(facts: ProductionApprovalFacts): ApprovalInput {
  const { rec, settings, flow, leg } = facts;
  const atMs = facts.atMs;
  const pin = facts.pin ?? productionPin(facts);
  const direction = rec.direction;
  const sign = direction === "LONG" ? 1 : -1;
  const observedAt = flow && isNum(flow.exchangeTimeMs) ? flow.exchangeTimeMs : null;
  const mid = flow && isNum(flow.bid) && isNum(flow.ask) && flow.ask >= flow.bid && flow.bid > 0
    ? (flow.bid + flow.ask) / 2 : null;
  // Use only candles already closed at the decision instant, including on replay.
  const closed = facts.closedCandles.filter((c) => !c.inProgress && c.closeTimeMs <= atMs);
  const lastClosed = closed.at(-1) ?? null;
  const referencePrice = mid ?? lastClosed?.close ?? rec.entryPrice;
  const priceObservedMs = mid !== null ? observedAt : lastClosed?.closeTimeMs ?? null;
  const sources: Array<{ value: unknown; exchange: ExchangeId; instrumentId: string; marketType: "PERPETUAL"; observationMs: number | null; source: string }> = [
    { value: referencePrice, exchange: pin.exchange, instrumentId: pin.instrumentId, marketType: "PERPETUAL", observationMs: priceObservedMs, source: "PRICE:LAST_MID_OR_CLOSE" },
  ];
  const bookUsable = flow && mid !== null && isNum(flow.spreadPct) && flow.spreadPct >= 0
    && isNum(flow.receivedAtMs) && atMs - flow.receivedAtMs <= 30_000 && flow.receivedAtMs - atMs <= 30_000;
  sources.push({ value: bookUsable ? flow.spreadPct : null, exchange: flow?.exchange ?? pin.exchange,
    instrumentId: flow && flow.symbol !== pin.symbol ? flow.symbol : pin.instrumentId,
    marketType: "PERPETUAL", observationMs: bookUsable ? observedAt : null, source: "ORDER_BOOK" });
  const fundingObservedAt = flow && isNum(flow.fundingObservationMs) ? flow.fundingObservationMs : null;
  const fundingUsable = flowStatus({ ...facts, pin }, fundingObservedAt, "FUNDING_TICKER").provenance === "MEASURED";
  if (flow && fundingUsable && isNum(flow.fundingRate)) {
    sources.push({ value: flow.fundingRate, exchange: pin.exchange, instrumentId: pin.instrumentId, marketType: "PERPETUAL", observationMs: fundingObservedAt, source: "FUNDING" });
  }

  // Regime from closed candles only; never use an in-progress bar.
  const regimeEvidence: RegimeEvidence = regimeEvidenceFromCandles(closed, isNum(leg.features.atrRank) ? leg.features.atrRank * 100 : null, null);
  const micro: MicrostructureFeatures | null = null;
  const familyEvidence = productionFamilyEvidence({ ...facts, pin });

  const feeSchedule = feeScheduleFor(settings, pin.exchange);
  const entered = facts.account?.equity ?? 0;
  const sizeQty = Math.max(0, Number.isFinite(rec.entryPrice) && Math.abs(rec.entryPrice - (rec.stopLoss ?? 0)) > 0
    ? (entered * Math.min(0.5, settings.risk.riskPerTradePct) / 100) / Math.abs(rec.entryPrice - (rec.stopLoss as number))
    : 0);
  // Actual quantity comes from the legacy risk decision; derive it exactly from the same risk budget when absent.
  const quantity = facts.quantity !== undefined && facts.quantity > 0 ? facts.quantity : sizeQty;
  const notional = isNum(facts.notional) ? facts.notional : quantity * referencePrice;
  const stop = rec.stopLoss;
  const book: OrderBookSnapshot | null = facts.orderBook ?? null;
  const volatilityPct = leg.atrPct > 0 ? leg.atrPct : Math.max(0.0001, Math.abs(rec.atrPct));
  const entryRawType: "LIMIT" | "MARKET" | "STOP_MARKET" = rec.triggerType === "PULLBACK" ? "LIMIT" : "STOP_MARKET";

  const entryLeg = {
    exchange: pin.exchange,
    instrumentId: pin.instrumentId,
    side: (direction === "LONG" ? "BUY" : "SELL") as "BUY" | "SELL",
    notionalUsd: notional,
    referencePrice,
    atMs,
    rawType: entryRawType,
    crossesSpread: entryRawType !== "LIMIT",
    reduceOnly: false,
    book,
    spreadPct: flow && isNum(flow.spreadPct) ? Number(flow.spreadPct) : null,
    volatilityPct,
    feeSchedule,
    feeTierId: feeSchedule.defaultTier.tierId,
  };
  const exitLeg = {
    exchange: pin.exchange,
    instrumentId: pin.instrumentId,
    side: (direction === "LONG" ? "SELL" : "BUY") as "BUY" | "SELL",
    notionalUsd: notional,
    referencePrice: stop ?? rec.entryPrice,
    atMs,
    rawType: "STOP_MARKET" as const,
    crossesSpread: true,
    reduceOnly: true,
    book,
    spreadPct: flow && isNum(flow.spreadPct) ? Number(flow.spreadPct) : null,
    volatilityPct,
    exitUrgency: "URGENT" as const,
    feeSchedule,
    feeTierId: feeSchedule.defaultTier.tierId,
  };

  const maxHoldBars = (settings as AppSettings & { maxHoldBars?: number }).maxHoldBars ?? 24;
  const expectedExitMs = atMs + Math.max(1, maxHoldBars) * TF_MS[facts.timeframe];
  const fundingObs: FundingRateObservation[] = [];
  const fundingRateNow = flow && isNum(flow.fundingRate) ? Number(flow.fundingRate) : null;
  // A current ticker rate is not a settled observation for a future window.
  const schedule = FUNDING_SCHEDULES[pin.exchange.toUpperCase()];
  const windows = schedule ? settlementTimes(schedule, atMs, expectedExitMs) : [];
  const predicted = fundingRateNow !== null && fundingUsable && windows.length
    ? new Map<number, number>([[windows[0], fundingRateNow]])
    : undefined;

  const blendedBase: Omit<BlendedInput, "entryFeePct" | "exitFeePct" | "entrySlippagePct" | "exitSlippagePct" | "fundingPct" | "fundingKind"> = {
    direction,
    entry: rec.entryPrice,
    stop: stop as number,
    tp: [rec.tp1, rec.tp2, rec.tp3],
    quantity: Math.max(quantity, 1e-12),
    stopGapPct: clamp(volatilityPct * 0.5, 0.05, 2),
    timeExitPrice: rec.entryPrice,
  };

  const risk = buildCanonicalRiskInput({
    atMs,
    policy: riskPolicyFromSettings(settings, 2 * ((feeSchedule.defaultTier.takerPct ?? settings.feeRatePct) + (settings.slippagePct ?? 0))),
    account: facts.account,
    candidate: {
      id: `candidate:${facts.symbol}:${facts.timeframe}:${direction}:${rec.anchorMs ?? atMs}`,
      symbol: facts.symbol, direction, kind: "RESERVATION", pin,
      entry: rec.entryPrice, stop, quantity, notional,
    },
    positions: facts.positions,
    reservations: facts.reservations,
    killSwitchStore: facts.killSwitchStore,
    history: { asOfMs: facts.riskHistoryAsOfMs ?? atMs, series: facts.series, factors: facts.factors },
  });

  return {
    atMs,
    mode: facts.mode ?? "PRODUCTION",
    timeframe: facts.timeframe,
    allowM15Research: facts.allowM15Research,
    pin,
    sources,
    microstructure: micro,
    regimeEvidence,
    previousRegime: facts.previousRegime ?? null,
    familyEvidence,
    scoreConfig: facts.scoreConfig ?? DEFAULT_VETO_CONFIG,
    entryLeg,
    exitLeg,
    funding: { observations: fundingObs, predicted, expectedExitMs, maxUncertainWindows: windows.length },
    blended: blendedBase,
    minBlendedNetRR: Math.max(1, settings.minRiskReward),
    risk,
  };
}

export type ProductionApprovalOutcome = {
  approved: boolean;
  status: ApprovalResult["status"];
  vetoes: ApprovalVeto[];
  result: ApprovalResult;
  input: ApprovalInput;
  /** Provenance label of the venue evidence that drove this decision. */
  evidenceOrigin: ProductionVenueEvidence["origin"] | null;
  /** Effective timeframe mode; RESEARCH only for labelled recorded/fixture evidence. */
  approvalMode: "PRODUCTION" | "RESEARCH";
};

/**
 * Run the shared approval engine on production facts. A malformed input or an
 * unexpected engine failure is reported as UNKNOWN and is never actionable.
 */
export async function evaluateProductionApproval(facts: ProductionApprovalFacts): Promise<ProductionApprovalOutcome> {
  let input: ApprovalInput | null = null;
  const evidenceOrigin = facts.venueEvidence?.origin ?? null;
  const approvalMode = facts.mode ?? "PRODUCTION";
  try {
    input = buildProductionApprovalInput(facts);
    const result = await evaluateApproval(input);
    return { approved: result.approved && result.status === "APPROVED", status: result.status, vetoes: result.vetoes, result, input, evidenceOrigin, approvalMode };
  } catch (err) {
    const reason = `Production approval failed closed: ${(err as Error).message}`;
    const veto: ApprovalVeto = { gate: "PIPELINE", reason };
    // The caller only needs an explicit non-approved outcome; a synthetic
    // result is not created when the engine itself failed before returning.
    return {
      approved: false,
      status: "UNKNOWN",
      vetoes: [veto],
      result: undefined as unknown as ApprovalResult,
      input: input as ApprovalInput,
      evidenceOrigin,
      approvalMode,
    };
  }
}

/**
 * Publication gate used by the authoritative production workflow. Only an
 * explicit APPROVED verdict from the shared engine may become actionable;
 * rejected and UNKNOWN decisions never do.
 */
export function isPublishableApproval(outcome: ProductionApprovalOutcome): boolean {
  if (!outcome || outcome.approved !== true || outcome.status !== "APPROVED") return false;
  const result = outcome.result;
  return Boolean(result && result.approved === true && result.status === "APPROVED");
}

/** The persistence callback must not run for rejection, unknown inputs or an engine failure. */
export async function persistIfApproved<T>(outcome: ProductionApprovalOutcome, persist: (result: ApprovalResult) => Promise<T>): Promise<T | null> {
  return isPublishableApproval(outcome) ? persist(outcome.result) : null;
}

/**
 * Complete trading-decision context (mission section 5) to persist with an
 * actionable signal. Every field either carries a measured value or is
 * explicitly null / "UNAVAILABLE"; nothing is fabricated.
 */
export function buildDecisionContext(args: {
  atMs: number;
  exchange: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  strategyVersion: string;
  referencePrice: number | null;
  rec: Pick<CandidateEvaluation, "triggerPrice" | "entryZoneLow" | "entryZoneHigh" | "stopLoss" | "invalidationLevel" | "tp1" | "tp2" | "tp3" | "netRr" | "score" | "rating" | "triggerType">;
  flow: MarketFlow | null;
  closedCandles: readonly Candle[];
  mtfRows: Array<{ tf: string; direction: string; score: number; ema200?: { direction?: string } }>;
  status: string;
  expiresAtMs: number;
  invalidationLevel: number | null;
  outcome: ProductionApprovalOutcome;
}): Record<string, unknown> {
  const { outcome, rec, flow } = args;
  const result = outcome.result;
  const spreadPct = flow && isNum(flow.spreadPct) ? flow.spreadPct : null;
  const lastCandleCloseMs = args.closedCandles.at(-1)?.closeTimeMs ?? null;
  const stale = result?.venueAlarms ?? [];
  return {
    pair: args.symbol,
    exchange: args.exchange,
    direction: args.direction,
    strategyVersion: args.strategyVersion,
    generationTimestampMs: args.atMs,
    generationTimestamp: new Date(args.atMs).toISOString(),
    // Explicit provenance so a fixture/research decision can never be read as
    // a live production approval after persistence.
    approvalMode: outcome.approvalMode,
    evidenceOrigin: outcome.evidenceOrigin,
    currentStatus: args.status,
    referencePrice: args.referencePrice,
    entryTriggerType: rec.triggerType,
    entryTriggerPrice: rec.triggerPrice,
    entryZone: { low: rec.entryZoneLow, high: rec.entryZoneHigh },
    executablePriceAssessment: result ? {
      classification: result.entryExecution.classification,
      entrySlippagePct: result.entryExecution.slippagePct,
      exitSlippagePct: result.exitExecution.slippagePct,
      spreadPct: result.entryExecution.spreadPct,
      depthWithinBandUsd: result.entryExecution.depthWithinBandUsd,
      liquidityTier: result.entryExecution.liquidityTier,
      entryFeePct: result.entryExecution.fee.ratePct,
      feeSource: result.entryExecution.fee.provenance,
      warnings: [...result.entryExecution.warnings, ...result.exitExecution.warnings],
    } : null,
    stopLoss: rec.stopLoss,
    takeProfit: { tp1: rec.tp1, tp2: rec.tp2, tp3: rec.tp3 },
    netRiskReward: result ? {
      blendedNetRR: result.blended.blendedNetRR,
      netExpectedR: result.blended.netExpectedR,
      legacyNetRr: rec.netRr,

    } : { legacyNetRr: rec.netRr },
    qualityScore: {
      legacyScore: rec.score,
      legacyRating: rec.rating,
      v3Score: result?.score.score ?? null,
      v3RawScore: result?.score.rawScore ?? null,
      independencePenalty: result?.score.independencePenalty ?? null,
      qualityPenalty: result?.score.qualityPenalty ?? null,
      v3Confidence: result?.score.confidence ?? null,
      families: result?.score.families ?? [],
    },
    marketRegime: result ? {
      v3Regime: result.regime.regime,
      direction: result.regime.direction,
      confidence: result.regime.confidence,
      evidenceCount: result.regime.evidenceCount,
      scoreV3Regime: result.score.regime,
    } : null,
    higherTimeframeConfirmation: args.mtfRows,
    dataFreshness: {
      evaluatedAtMs: args.atMs,
      lastClosedCandleCloseMs: lastCandleCloseMs,
      candleAgeMs: lastCandleCloseMs === null ? null : args.atMs - lastCandleCloseMs,
      flowReceivedAtMs: flow ? flow.receivedAtMs : null,
      flowExchangeTimeMs: flow ? flow.exchangeTimeMs : null,
      spreadPct,
      venueAlarms: stale,
      missingInputs: result?.missingInputs ?? [],
    },
    executionCostEstimate: result ? {
      totalPct: result.cost.totalPct,
      entryFeePct: result.cost.feePct ?? null,
      slippagePct: result.cost.slippagePct ?? null,
      fundingPct: result.funding.costPct,
      fundingKind: result.funding.kind,
      fundingConfidence: result.funding.confidence,
    } : null,
    portfolioRiskApproval: {
      status: outcome.status,
      approved: outcome.approved,
      killSwitchActive: result?.killSwitchActive ?? null,
      missingInputs: result?.missingInputs ?? [],
      vetoes: (result?.riskVetoes ?? []).filter((v) => !v.pass).map((v) => ({ rule: v.rule, measured: v.measured, threshold: v.threshold })),
      riskDataVetoes: outcome.vetoes.filter((v) => v.gate === "RISK_DATA" || v.gate === "PIPELINE").map((v) => v.reason),
    },
    invalidationRules: {
      invalidationLevel: args.invalidationLevel,
      stopLoss: rec.stopLoss,
      rule: "Invalidated when price reaches the invalidation level or structure turns before entry",
    },
    expiration: {
      expiresAtMs: args.expiresAtMs,
      expiresAt: new Date(args.expiresAtMs).toISOString(),
      rule: "Signal expires at expiresAt if entry has not been filled",
    },
    approvalGate: {
      engine: "V3_UNIFIED_APPROVAL",
      status: outcome.status,
      approved: outcome.approved,
      vetoes: outcome.vetoes,
      regimeEligible: result ? (args.direction === "LONG" ? REGIME_ELIGIBILITY[result.regime.regime].allowLong : REGIME_ELIGIBILITY[result.regime.regime].allowShort) : false,
      minEvidence: DEFAULT_REGIME_CONFIG.minEvidence,
    },
  };
}

/** Quote one execution leg using the same helper the approval engine uses (for API/UI surfaces). */
export function quoteProductionLeg(facts: ProductionApprovalFacts, side: "entry" | "exit") {
  const input = buildProductionApprovalInput(facts);
  const leg = side === "entry" ? input.entryLeg : input.exitLeg;
  const quote = quoteExecutionLeg(leg);
  return { quote, cost: roundTripExecutionQuote(quote, quote, 0) };
}
