/**
 * Signal generation engine.
 *
 * Produces LONG / SHORT / WAIT, recommends an entry timeframe, derives the
 * trigger price from actual market structure, computes SL + TP1/2/3 and scores
 * the setup 0-100 with mandatory safety gates that a high weighted score can
 * never override.
 */
import {
  type AppSettings,
  type Direction,
  type SignalStatus,
  type Timeframe,
  ENTRY_TIMEFRAMES,
  TF_LABEL,
  ratingForScore,
} from "@/lib/config";
import { isNum } from "@/lib/indicators";
import { structuralStopLoss, type SmcSnapshot, type Zone } from "@/lib/indicators/smc";
import { type MtfResult } from "./mtf";

export type InstrumentMeta = { symbol: string; tickSize: number; pricePrecision: number };

export type GateResult = { name: string; pass: boolean; reason: string };

export type ScoreComponent = { key: string; label: string; weight: number; raw: number; weighted: number; detail: string };

export type CandidateEvaluation = {
  tf: Timeframe;
  direction: Direction;
  setup: boolean;
  score: number;
  rating: string;
  breakdown: ScoreComponent[];
  reasons: string[];
  conflicts: string[];
  gates: GateResult[];
  triggerType: "BREAKOUT" | "PULLBACK";
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number;
  stopLoss: number | null;
  invalidationLevel: number | null;
  slSource: string;
  tp1: number;
  tp2: number;
  tp3: number;
  rrTp1: number;
  rrTp2: number;
  rrTp3: number;
  structuralTargets: { tp1?: number; tp2?: number; tp3?: number };
  structuralBarrier: number | null;
  rrStructural: number | null;
  atr: number;
  atrPct: number;
  barsSinceStructure: number | null;
  notes: string[];
};

export type SignalDecision = {
  symbol: string;
  action: "LONG" | "SHORT" | "WAIT";
  status: SignalStatus;
  recommendedTf: Timeframe | null;
  recommended: CandidateEvaluation | null;
  bestCandidate: CandidateEvaluation | null;
  candidates: CandidateEvaluation[];
  score: number;
  rating: string;
  explanation: string[];
  invalidationReasons: string[];
  entryConfirmation: string[];
  provider: string;
};

function roundToTick(price: number, tickSize: number, up: boolean): number {
  if (!Number.isFinite(price) || !Number.isFinite(tickSize) || tickSize <= 0) return price;
  const steps = price / tickSize;
  const rounded = up ? Math.ceil(steps) : Math.floor(steps);
  const p = rounded * tickSize;
  const decimals = Math.max(0, Math.min(12, (String(tickSize).split(".")[1] ?? "").length));
  return Number(p.toFixed(decimals));
}

function clampPct(v: number) {
  return Math.max(0, Math.min(100, v));
}

/** ATR suitability: never direction-deciding, only volatility gating. */
function atrScore(atrPct: number, settings: AppSettings): { raw: number; detail: string } {
  if (!Number.isFinite(atrPct)) return { raw: 0, detail: "ATR unavailable" };
  const { minAtrPctOfPrice: min, maxAtrPctOfPrice: max, idealAtrMinPct: iMin, idealAtrMaxPct: iMax } = settings;
  if (atrPct < min) {
    return { raw: clampPct((atrPct / min) * 60), detail: `ATR ${atrPct.toFixed(3)}% below the ${min}% floor (dead market)` };
  }
  if (atrPct > max) {
    return { raw: 0, detail: `ATR ${atrPct.toFixed(3)}% above the ${max}% ceiling (chaotic volatility)` };
  }
  if (atrPct >= iMin && atrPct <= iMax) {
    return { raw: 100, detail: `ATR ${atrPct.toFixed(3)}% inside the ideal band (${iMin}%-${iMax}%)` };
  }
  const raw =
    atrPct < iMin
      ? 60 + 40 * ((atrPct - min) / (iMin - min))
      : 60 + 40 * ((max - atrPct) / (max - iMax));
  return {
    raw: clampPct(raw),
    detail: `ATR ${atrPct.toFixed(3)}% acceptable but outside the ideal band (${iMin}%-${iMax}%)`,
  };
}

function componentScore(direction: Direction, componentDir: string, confirmed: boolean): number {
  const base = componentDir === "BULLISH" ? 100 : componentDir === "BEARISH" ? 0 : 50;
  const aligned = direction === "LONG" ? componentDir === "BULLISH" : componentDir === "BEARISH";
  const opposed = direction === "LONG" ? componentDir === "BEARISH" : componentDir === "BULLISH";
  let raw = base;
  if (aligned && confirmed) raw = Math.min(100, base + 10);
  if (opposed) raw = Math.min(raw, 20);
  return clampPct(raw);
}

function findZone(snapshot: SmcSnapshot, side: Direction): Zone | null {
  const type = side === "LONG" ? ["BULL_OB", "BULL_FVG"] : ["BEAR_OB", "BEAR_FVG"];
  return snapshot.bullOrderBlock && snapshot.bullOrderBlock.type === type[0]
    ? snapshot.bullOrderBlock
    : snapshot.bullFVG && snapshot.bullFVG.type === type[1]
      ? snapshot.bullFVG
      : side === "LONG"
        ? (snapshot.bullFVG ?? snapshot.bullOrderBlock)
        : (snapshot.bearFVG ?? snapshot.bearOrderBlock);
}

/**
 * Core candidate evaluation for one (timeframe, direction) pair.
 */
export function evaluateCandidate(
  tf: Timeframe,
  direction: Direction,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
): CandidateEvaluation {
  const analysis = mtf.analyses[tf];
  const daily = mtf.analyses["1d"];
  const h4 = mtf.analyses["4h"];
  const reasons: string[] = [];
  const conflicts: string[] = [];
  const gates: GateResult[] = [];
  const notes: string[] = [];

  const current = analysis.close;
  const snapshot = analysis.smc;
  const atrVal = analysis.atr.value;
  const buffer = settings.slAtrBuffer;

  const breakdown: ScoreComponent[] = [];
  const push = (key: string, label: string, weight: number, raw: number, detail: string) => {
    breakdown.push({ key, label, weight, raw: Math.round(raw), weighted: (weight * raw) / 100, detail });
  };

  // ---------- EMA 200 ----------
  const emaTfs = ["1d", "4h", "1h", tf].filter((t) => mtf.analyses[t]);
  const emaAligned = emaTfs.filter((t) => (direction === "LONG" ? mtf.analyses[t].ema200.above : mtf.analyses[t].ema200.below)).length;
  const emaRaw = emaTfs.length ? (emaAligned / emaTfs.length) * 100 : 0;
  push(
    "ema200",
    "EMA200 confirmation",
    settings.weights.ema200,
    emaRaw,
    `${emaAligned}/${emaTfs.length} evaluated TFs price ${direction === "LONG" ? "above" : "below"} EMA${settings.emaPeriod}`,
  );

  // ---------- MTF alignment ----------
  const agree = direction === "LONG" ? mtf.alignment.longAgreement : mtf.alignment.shortAgreement;
  let mtfRaw = agree * 100;
  const htfSupports = direction === "LONG" ? mtf.alignment.htfBias === "BULLISH" : mtf.alignment.htfBias === "BEARISH";
  if (htfSupports) mtfRaw = Math.min(100, mtfRaw + 10);
  if (direction === "LONG" && mtf.alignment.htfBias === "BEARISH") mtfRaw = Math.min(mtfRaw, 35);
  if (direction === "SHORT" && mtf.alignment.htfBias === "BULLISH") mtfRaw = Math.min(mtfRaw, 35);
  if (mtf.alignment.htfBias === "MIXED") mtfRaw = Math.min(mtfRaw, 70);
  push(
    "mtfAlignment",
    "Multi-timeframe alignment",
    settings.weights.mtfAlignment,
    mtfRaw,
    `${mtf.alignment.summary} · HTF bias ${mtf.alignment.htfBias}`,
  );

  // ---------- Ultimate SMC ----------
  const smcBullConfirm = snapshot.bullSweepActive || snapshot.lastStructure?.side === "BULL";
  const smcBearConfirm = snapshot.bearSweepActive || snapshot.lastStructure?.side === "BEAR";
  let smcRaw = componentScore(direction, snapshot.direction, direction === "LONG" ? smcBullConfirm : smcBearConfirm);
  // marketTrend 0 means "no confirmed BOS yet on this timeframe" — that is NEUTRAL,
  // not opposed, so it must not be penalised like a counter-trend setup.
  if (direction === "LONG" && snapshot.marketTrend < 0) smcRaw = Math.min(smcRaw, 20);
  if (direction === "SHORT" && snapshot.marketTrend > 0) smcRaw = Math.min(smcRaw, 20);
  push(
    "smc",
    "Ultimate SMC structure",
    settings.weights.smc,
    smcRaw,
    `Entry TF structure ${snapshot.direction} (trend ${snapshot.marketTrend}) · last ${snapshot.lastStructure ? `${snapshot.lastStructure.side} ${snapshot.lastStructure.kind}` : "none"}`,
  );

  // ---------- VuManChu ----------
  const vmcConfirmed = direction === "LONG" ? analysis.vuManChu.crossUp || analysis.vuManChu.bullishDivergence : analysis.vuManChu.crossDown || analysis.vuManChu.bearishDivergence;
  let vmcRaw = componentScore(direction, analysis.vuManChu.direction, vmcConfirmed);
  if (direction === "LONG" && analysis.vuManChu.bearishDivergence) vmcRaw = Math.min(vmcRaw, 25);
  if (direction === "SHORT" && analysis.vuManChu.bullishDivergence) vmcRaw = Math.min(vmcRaw, 25);
  push(
    "vuManChu",
    "VuManChu momentum",
    settings.weights.vuManChu,
    vmcRaw,
    `WT1 ${fmt(analysis.vuManChu.wt1)} / WT2 ${fmt(analysis.vuManChu.wt2)} · RSI ${fmt(analysis.vuManChu.rsi)} · MFI ${fmt(analysis.vuManChu.rsiMFI)} · ${analysis.vuManChu.direction}`,
  );

  // ---------- MACD ----------
  push(
    "macd",
    "MACD confirmation",
    settings.weights.macd,
    componentScore(direction, analysis.macd.direction, direction === "LONG" ? analysis.macd.crossUp : analysis.macd.crossDown),
    `MACD ${fmt(analysis.macd.macd)} vs signal ${fmt(analysis.macd.signal)} · hist ${fmt(analysis.macd.histogram)} · ${analysis.macd.direction}`,
  );

  // ---------- ASI ----------
  push(
    "asi",
    `ASI(${settings.asi.period}) confirmation`,
    settings.weights.asi,
    componentScore(direction, analysis.asi.direction, Math.abs(analysis.asi.slope) > 0),
    `ASI(${settings.asi.period}) ${fmt(analysis.asi.asiSmooth)} · slope ${fmt(analysis.asi.slope)} · ${analysis.asi.direction}`,
  );

  // ---------- ATR ----------
  const a = atrScore(analysis.atr.pctOfPrice, settings);
  push("atr", "ATR volatility suitability", settings.weights.atr, a.raw, a.detail);

  const weighted = breakdown.reduce((sum, c) => sum + c.weighted, 0);
  const baseScore = Math.round(clampPct(weighted));

  // ---------- structural stop loss ----------
  const slInfo = structuralStopLoss(direction, snapshot, buffer);
  const zone = findZone(snapshot, direction);
  let invalidation = slInfo.invalidation;
  let stopLoss = slInfo.stopLoss;
  let slSource = slInfo.source;
  if (zone && Number.isFinite(atrVal)) {
    if (direction === "LONG" && zone.bottom - buffer * atrVal < (stopLoss ?? Infinity)) {
      stopLoss = zone.bottom - buffer * atrVal;
      invalidation = zone.bottom;
      slSource = `${zone.type} low + ATR${settings.atrPeriod} buffer`;
    }
    if (direction === "SHORT" && zone.top + buffer * atrVal > (stopLoss ?? -Infinity)) {
      stopLoss = zone.top + buffer * atrVal;
      invalidation = zone.top;
      slSource = `${zone.type} high + ATR${settings.atrPeriod} buffer`;
    }
  }

  // ---------- trigger price derivation ----------
  let triggerType: "BREAKOUT" | "PULLBACK" = "BREAKOUT";
  let triggerPrice = NaN;
  let entryZoneLow = current;
  let entryZoneHigh = current;
  let entryPrice = current;
  const entryConfirmation: string[] = [];

  const atr = isNum(atrVal) ? atrVal : 0;
  if (direction === "LONG") {
    const structure = snapshot.lastSwingHigh;
    const zoneCandidate = zone && zone.top < current ? zone : null;
    const structureBelow = isNum(structure) && structure < current ? structure : null;
    if (zoneCandidate) {
      triggerType = "PULLBACK";
      triggerPrice = zoneCandidate.top;
      entryZoneLow = zoneCandidate.bottom;
      entryZoneHigh = zoneCandidate.top;
      entryConfirmation.push(`Price must return into the ${zoneCandidate.type} zone ${fmt(zoneCandidate.bottom)}-${fmt(zoneCandidate.top)}`);
      entryConfirmation.push("Close inside the zone with a bullish VuManChu/MACD turn");
      notes.push("Pullback entry into an unmitigated SMC demand zone (order block / FVG)");
    } else if (structureBelow) {
      triggerType = "PULLBACK";
      triggerPrice = structureBelow;
      entryZoneLow = structureBelow - 0.25 * atr;
      entryZoneHigh = structureBelow + 0.1 * atr;
      entryConfirmation.push(`Price must retest the broken bullish structure at ${fmt(structureBelow)} and hold above it`);
      notes.push("Retest entry at the most recently broken swing high (SMC pullback)");
    } else if (isNum(structure) && structure > current) {
      triggerType = "BREAKOUT";
      triggerPrice = structure;
      entryZoneLow = structure;
      entryZoneHigh = structure + 0.1 * atr;
      entryConfirmation.push(`A confirmed entry-TF close above ${fmt(structure)} (last swing high) is required`);
      notes.push("Breakout entry over the most recent confirmed swing high");
    }
  } else {
    const structure = snapshot.lastSwingLow;
    const zoneCandidate = zone && zone.bottom > current ? zone : null;
    const structureAbove = isNum(structure) && structure > current ? structure : null;
    if (zoneCandidate) {
      triggerType = "PULLBACK";
      triggerPrice = zoneCandidate.bottom;
      entryZoneLow = zoneCandidate.bottom;
      entryZoneHigh = zoneCandidate.top;
      entryConfirmation.push(`Price must return into the ${zoneCandidate.type} zone ${fmt(zoneCandidate.bottom)}-${fmt(zoneCandidate.top)}`);
      entryConfirmation.push("Close inside the zone with a bearish VuManChu/MACD turn");
      notes.push("Pullback entry into an unmitigated SMC supply zone (order block / FVG)");
    } else if (structureAbove) {
      triggerType = "PULLBACK";
      triggerPrice = structureAbove;
      entryZoneLow = structureAbove - 0.1 * atr;
      entryZoneHigh = structureAbove + 0.25 * atr;
      entryConfirmation.push(`Price must retest the broken bearish structure at ${fmt(structureAbove)} and hold below it`);
      notes.push("Retest entry at the most recently broken swing low (SMC pullback)");
    } else if (isNum(structure) && structure < current) {
      triggerType = "BREAKOUT";
      triggerPrice = structure;
      entryZoneLow = structure - 0.1 * atr;
      entryZoneHigh = structure;
      entryConfirmation.push(`A confirmed entry-TF close below ${fmt(structure)} (last swing low) is required`);
      notes.push("Breakout entry under the most recent confirmed swing low");
    }
  }

  // ---------- targets ----------
  // The planned fill is the trigger price (breakout level or pullback zone edge),
  // so risk is measured from there, not from the last traded price.
  const plannedEntry = Number.isFinite(triggerPrice) ? triggerPrice : entryPrice;
  const risk = Number.isFinite(stopLoss) ? Math.abs(plannedEntry - stopLoss!) : NaN;
  const [r1, r2, r3] = settings.tpR;
  const dirSign = direction === "LONG" ? 1 : -1;
  const tp1 = roundToTick(plannedEntry + dirSign * risk * r1, meta.tickSize, false);
  const tp2 = roundToTick(plannedEntry + dirSign * risk * r2, meta.tickSize, false);
  const tp3 = roundToTick(plannedEntry + dirSign * risk * r3, meta.tickSize, false);
  const rrTp1 = risk > 0 ? Math.abs(tp1 - plannedEntry) / risk : 0;
  const rrTp2 = risk > 0 ? Math.abs(tp2 - plannedEntry) / risk : 0;
  const rrTp3 = risk > 0 ? Math.abs(tp3 - plannedEntry) / risk : 0;

  // SMC liquidity / structural targets (documented recommendation layer)
  const structuralTargets: { tp1?: number; tp2?: number; tp3?: number } = {};
  if (direction === "LONG") {
    if (isNum(h4?.smc.lastSwingHigh)) structuralTargets.tp2 = h4!.smc.lastSwingHigh;
    if (isNum(daily?.smc.lastSwingHigh)) structuralTargets.tp3 = daily!.smc.lastSwingHigh;
    if (isNum(snapshot.lastSwingHigh) && snapshot.lastSwingHigh > current) structuralTargets.tp1 = snapshot.lastSwingHigh;
  } else {
    if (isNum(h4?.smc.lastSwingLow)) structuralTargets.tp2 = h4!.smc.lastSwingLow;
    if (isNum(daily?.smc.lastSwingLow)) structuralTargets.tp3 = daily!.smc.lastSwingLow;
    if (isNum(snapshot.lastSwingLow) && snapshot.lastSwingLow < current) structuralTargets.tp1 = snapshot.lastSwingLow;
  }

  // ---------- reasons & conflicts ----------
  const dirText = direction === "LONG" ? "bullish" : "bearish";
  if (htfSupports) reasons.push(`Higher-timeframe bias is ${dirText} (${mtf.alignment.htfBias})`);
  else conflicts.push(`Higher-timeframe bias ${mtf.alignment.htfBias} does not support a ${dirText} entry`);
  if (emaRaw >= 60) reasons.push(`Price ${direction === "LONG" ? "above" : "below"} EMA${settings.emaPeriod} on ${emaAligned}/${emaTfs.length} timeframes`);
  else conflicts.push(`EMA${settings.emaPeriod} confirmation weak (${emaAligned}/${emaTfs.length} timeframes)`);
  if (smcRaw >= 60) reasons.push(`SMC structure ${snapshot.direction}${snapshot.lastStructure ? ` (${snapshot.lastStructure.side} ${snapshot.lastStructure.kind})` : ""}`);
  else conflicts.push("SMC market structure is not aligned");
  if (vmcRaw >= 60) reasons.push(`VuManChu momentum ${analysis.vuManChu.direction}`);
  else conflicts.push(`VuManChu momentum ${analysis.vuManChu.direction} does not confirm`);
  if (analysis.macd.direction === (direction === "LONG" ? "BULLISH" : "BEARISH")) reasons.push(`MACD ${analysis.macd.direction}`);
  else conflicts.push(`MACD ${analysis.macd.direction} does not confirm`);
  if (analysis.asi.direction === (direction === "LONG" ? "BULLISH" : "BEARISH")) reasons.push(`ASI(${settings.asi.period}) ${analysis.asi.direction}`);
  else conflicts.push(`ASI(${settings.asi.period}) ${analysis.asi.direction} does not confirm`);
  if (a.raw >= 90) reasons.push(a.detail);
  else conflicts.push(a.detail);
  for (const v of direction === "LONG" ? analysis.vuManChu.bearVotes : analysis.vuManChu.bullVotes) {
    if (v.includes("divergence")) conflicts.push(`VuManChu: ${v}`);
  }

  // ---------- structural barrier (used by the risk-to-reward gate) ----------
  // TP1/TP2/TP3 are R-based by definition, so a "RR >= X" check against them is
  // tautological. The meaningful risk-to-reward question is whether MARKET
  // STRUCTURE leaves room for the target: we measure the distance to the nearest
  // unmitigated opposing structural level (1D/4H/entry-TF swing) versus the stop.
  const opposingSwings: number[] = [];
  if (direction === "LONG") {
    for (const t of [tf, "4h", "1d"] as const) {
      const v = mtf.analyses[t]?.smc.lastSwingHigh;
      if (isNum(v) && v > plannedEntry) opposingSwings.push(v);
    }
  } else {
    for (const t of [tf, "4h", "1d"] as const) {
      const v = mtf.analyses[t]?.smc.lastSwingLow;
      if (isNum(v) && v < plannedEntry) opposingSwings.push(v);
    }
  }
  const structuralBarrier = opposingSwings.length
    ? direction === "LONG"
      ? Math.min(...opposingSwings)
      : Math.max(...opposingSwings)
    : null;
  const rrStructural =
    structuralBarrier && risk > 0
      ? Math.abs(structuralBarrier - plannedEntry) / risk
      : null;

  // Critical conflicts are the ones a high weighted score must never override.
  const criticalConflicts: string[] = [];
  if (direction === "LONG" && snapshot.marketTrend < 0) criticalConflicts.push("SMC market structure is bearish on the entry timeframe");
  if (direction === "SHORT" && snapshot.marketTrend > 0) criticalConflicts.push("SMC market structure is bullish on the entry timeframe");
  if (direction === "LONG" && analysis.vuManChu.bearishDivergence) criticalConflicts.push("Active VuManChu bearish divergence");
  if (direction === "SHORT" && analysis.vuManChu.bullishDivergence) criticalConflicts.push("Active VuManChu bullish divergence");
  if (!Number.isFinite(atrVal)) criticalConflicts.push("ATR unavailable (missing data)");

  // ---------- mandatory safety gates ----------
  const dataOk = Boolean(analysis) && analysis.bars >= Math.max(60, settings.emaPeriod + 5) && Boolean(mtf.analyses["4h"]);
  gates.push({
    name: "DATA_COMPLETE",
    pass: dataOk,
    reason: dataOk ? `Entry TF has ${analysis.bars} closed bars; 1D/4H available` : "Insufficient candle history on the entry timeframe or missing 1D/4H data",
  });
  // A stop reference must exist (never fabricated), and the stop must sit on the
  // correct side of the planned entry. Neutral structure (trend 0) is acceptable.
  const stopOnCorrectSide =
    Number.isFinite(stopLoss) && (direction === "LONG" ? stopLoss! < plannedEntry : stopLoss! > plannedEntry);
  const trendOpposed = direction === "LONG" ? snapshot.marketTrend < 0 : snapshot.marketTrend > 0;
  const structureOk = stopOnCorrectSide && !trendOpposed;
  gates.push({
    name: "MARKET_STRUCTURE_VALID",
    pass: structureOk,
    reason: structureOk
      ? `Market structure ${snapshot.direction} (trend ${snapshot.marketTrend}) with SL ${fmt(stopLoss)} ${direction === "LONG" ? "below" : "above"} the planned entry ${fmt(plannedEntry)} (${slSource})`
      : trendOpposed
        ? `SMC market structure (trend ${snapshot.marketTrend}) opposes a ${direction} entry on ${tf.toUpperCase()}`
        : `No valid structural stop reference (${slSource}) — the platform refuses to fabricate a stop`,
  });
  /**
   * Structural risk-to-reward gate.
   *   rrStructural >= preset RR        -> PASS (full credit)
   *   0.6 x preset RR <= rr < preset RR -> PASS but the score is reduced (tight
   *                                        structure, target likely to be reached
   *                                        only with reduced confidence)
   *   rr < 0.6 x preset RR             -> HARD FAIL (no room for the target)
   * A null barrier means no opposing structural level was found: unobstructed.
   */
  const rrFloor = settings.minRiskReward * 0.6;
  const rrOk = Number.isFinite(risk) && risk > 0 && (rrStructural === null || rrStructural >= rrFloor);
  const rrTight = rrStructural !== null && rrStructural < settings.minRiskReward;
  gates.push({
    name: "RISK_REWARD_OK",
    pass: rrOk,
    reason: rrOk
      ? `Structure allows ${rrStructural === null ? "an unobstructed" : `${rrStructural.toFixed(2)}R`} move to TP1${rrTight ? ` (below the ${settings.minRiskReward}R preference — score reduced)` : ` (>= ${settings.minRiskReward}R required)`}`
      : `The nearest opposing structural level (${fmt(structuralBarrier)}) is only ${rrStructural?.toFixed(2) ?? "n/a"}R away, below the ${(rrFloor).toFixed(2)}R hard floor for a ${settings.minRiskReward}R target`,
  });
  const stopAtr = isNum(atrVal) && atrVal > 0 ? risk / atrVal : Infinity;
  const stopSane = Number.isFinite(stopAtr) && stopAtr <= settings.maxStopAtrMultiple;
  gates.push({
    name: "STOP_DISTANCE_SANE",
    pass: stopSane,
    reason: stopSane
      ? `Stop distance is ${stopAtr.toFixed(2)}×ATR${settings.atrPeriod} (max ${settings.maxStopAtrMultiple}×)`
      : `Stop distance ${Number.isFinite(stopAtr) ? stopAtr.toFixed(2) : "n/a"}×ATR${settings.atrPeriod} exceeds the ${settings.maxStopAtrMultiple}× limit for a short-term setup`,
  });
  const bias = mtf.alignment.htfBias;
  const htfOk = bias === (direction === "LONG" ? "BULLISH" : "BEARISH") || bias === "MIXED";
  gates.push({
    name: "HTF_TREND_SUPPORT",
    pass: htfOk,
    reason: htfOk
      ? `1D/4H bias ${bias}${bias === "MIXED" ? " — confidence reduced, setup retained" : " supports the setup"}`
      : `1D/4H bias ${bias} opposes the setup`,
  });
  // A setup is hard-rejected only when BOTH higher timeframes oppose the direction
  // (counter-trend against 1D+4H). A 1D/4H disagreement on its own reduces
  // confidence (MIXED bias) but does not ban trend-reversal plays confirmed on H4.
  const d1Dir = mtf.analyses["1d"]?.smc.direction ?? "NEUTRAL";
  const h4Dir = mtf.analyses["4h"]?.smc.direction ?? "NEUTRAL";
  const bothOppose =
    direction === "LONG" ? d1Dir === "BEARISH" && h4Dir === "BEARISH" : d1Dir === "BULLISH" && h4Dir === "BULLISH";
  const criticalGateOk = !bothOppose && criticalConflicts.length === 0;
  gates.push({
    name: "NO_CRITICAL_CONFLICT",
    pass: criticalGateOk,
    reason: criticalGateOk
      ? `${conflicts.length} minor conflict(s) reduce the score but none are critical${mtf.alignment.criticalConflict ? " (1D/4H disagreement already reflected in the alignment score)" : ""}`
      : [
          ...(bothOppose ? [`Both 1D (${d1Dir}) and 4H (${h4Dir}) oppose a ${direction} entry`] : []),
          ...criticalConflicts,
        ].join("; "),
  });
  const triggerValid = Number.isFinite(triggerPrice) && (direction === "LONG" ? triggerPrice > 0 : triggerPrice > 0);
  gates.push({
    name: "TRIGGER_DERIVABLE",
    pass: triggerValid,
    reason: triggerValid ? `${triggerType} trigger at ${fmt(triggerPrice)} derived from market structure` : "No valid trigger price could be derived from market structure",
  });
  const volGate = a.raw >= 50;
  gates.push({ name: "VOLATILITY_OK", pass: volGate, reason: a.detail });

  const gateFailed = gates.find((g) => !g.pass);
  const setup = !gateFailed && smcRaw >= 50 && mtfRaw >= 50;
  // Tight structural room reduces the score even though the setup is allowed.
  const tightPenalty = rrTight ? Math.min(12, Math.max(0, (settings.minRiskReward - (rrStructural ?? 0)) * 10)) : 0;
  // A failed gate is a hard stop: the reported score is capped so a high weighted
  // score can never be presented as a tradeable setup.
  const score = Math.round(
    clampPct(setup ? baseScore - tightPenalty : Math.min(baseScore, 55)),
  );
  const rating = ratingForScore(score);

  return {
    tf,
    direction,
    setup,
    score,
    rating,
    breakdown,
    reasons,
    conflicts,
    gates,
    triggerType,
    triggerPrice: Number.isFinite(triggerPrice) ? roundToTick(triggerPrice, meta.tickSize, direction === "SHORT") : NaN,
    entryZoneLow: roundToTick(entryZoneLow, meta.tickSize, false),
    entryZoneHigh: roundToTick(entryZoneHigh, meta.tickSize, true),
    entryPrice: roundToTick(plannedEntry, meta.tickSize, false),
    stopLoss: Number.isFinite(stopLoss) ? roundToTick(stopLoss!, meta.tickSize, direction === "LONG") : null,
    invalidationLevel: isNum(invalidation) ? roundToTick(invalidation, meta.tickSize, direction === "LONG") : null,
    slSource,
    tp1,
    tp2,
    tp3,
    rrTp1,
    rrTp2,
    rrTp3,
    structuralTargets,
    structuralBarrier,
    rrStructural,
    atr: atrVal,
    atrPct: analysis.atr.pctOfPrice,
    barsSinceStructure: null,
    notes,
    ...(entryConfirmation.length ? {} : {}),
  };
}

function fmt(v: number | null | undefined): string {
  if (!isNum(v)) return "n/a";
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 1) return v.toFixed(4);
  return v.toPrecision(6);
}

/**
 * Picks the best entry timeframe from the candidates and returns the final decision.
 * Timeframe choice is driven by HTF alignment, SMC quality, momentum confirmation,
 * volatility, RR and signal freshness — never a hardcoded "15M is always best".
 */
export function decideSignal(
  symbol: string,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
  historical?: { winRate: number | null; sampleSize: number | null; periodDays: number } | null,
): SignalDecision {
  // Every (timeframe, direction) pair is evaluated so that a WAIT decision can be
  // explained with the exact gate that failed.
  const evaluated: CandidateEvaluation[] = [];
  for (const tf of ENTRY_TIMEFRAMES) {
    if (!mtf.analyses[tf]) continue;
    for (const direction of ["LONG", "SHORT"] as Direction[]) {
      evaluated.push(evaluateCandidate(tf, direction, mtf, settings, meta));
    }
  }
  const candidates = evaluated.filter((c) => c.setup);
  const nearest = [...evaluated].sort((a, b) => b.score - a.score)[0];

  const explanation: string[] = [];
  if (candidates.length === 0) {
    const failedGates = nearest
      ? nearest.gates.filter((g) => !g.pass).map((g) => `${g.name}: ${g.reason}`)
      : ["No entry timeframe produced a complete analysis (missing candles)."];
    return {
      symbol,
      action: "WAIT",
      status: "SETUP_DETECTED",
      recommendedTf: null,
      recommended: null,
      candidates: evaluated,
      bestCandidate: nearest ?? null,
      score: nearest?.score ?? 0,
      rating: nearest?.rating ?? "D",
      explanation: [
        "No (timeframe, direction) candidate passed the mandatory safety gates.",
        `MTF alignment: ${mtf.alignment.summary}.`,
        "Priority is signal quality over quantity — the platform returns WAIT instead of forcing a trade.",
        ...failedGates.map((g) => `✗ ${g}`),
      ],
      invalidationReasons: failedGates,
      entryConfirmation: [],
      provider: mtf.provider,
    };
  }

  const best = candidates
    .map((c) => {
      const tfQuality =
        (c.direction === "LONG" ? mtf.alignment.longAgreement : mtf.alignment.shortAgreement) * 30 +
        (c.breakdown.find((b) => b.key === "smc")?.raw ?? 0) * 0.3 +
        (c.breakdown.find((b) => b.key === "vuManChu")?.raw ?? 0) * 0.2 +
        (c.breakdown.find((b) => b.key === "macd")?.raw ?? 0) * 0.1 +
        (c.breakdown.find((b) => b.key === "asi")?.raw ?? 0) * 0.1 +
        (c.breakdown.find((b) => b.key === "atr")?.raw ?? 0) * 0.05;
      const rrBonus = Math.min(20, c.rrTp1 * 6);
      const tfPreference = c.tf === settings.preferredTimeframe ? 8 : 0;
      const histBonus = historical?.winRate && historical.sampleSize && historical.sampleSize >= 30 ? ((historical.winRate - 50) / 50) * 10 : 0;
      return { c, rank: c.score + tfQuality * 0.2 + rrBonus + tfPreference + histBonus };
    })
    .sort((a, b) => b.rank - a.rank);

  const chosen = best[0].c;
  explanation.push(
    `Recommended entry TF: ${TF_LABEL[chosen.tf]} — selected from ${best.length} qualifying candidate(s) by combining the weighted component score, higher-timeframe alignment, SMC setup quality, momentum confirmation, risk-to-reward (${chosen.rrTp1.toFixed(2)}R at TP1) and volatility suitability.`,
  );
  explanation.push(`Runner-up: ${best[1] ? `${TF_LABEL[best[1].c.tf]} ${best[1].c.direction} (score ${best[1].c.score})` : "none"}.`);
  if (chosen.tf !== settings.preferredTimeframe) {
    explanation.push(
      `The preferred trading timeframe is ${TF_LABEL[settings.preferredTimeframe]}, but ${TF_LABEL[chosen.tf]} scored higher on this pair right now, so the engine recommends it instead.`,
    );
  }
  if (historical?.winRate == null) {
    explanation.push("No historical backtest result is available for this exact configuration — win rate is displayed as INSUFFICIENT HISTORICAL DATA.");
  } else {
    explanation.push(
      `Historical reference for ${chosen.direction} on ${TF_LABEL[chosen.tf]}: ${(historical.winRate * 100).toFixed(1)}% over ${historical.sampleSize} completed trades (${historical.periodDays} days). This is a descriptive statistic, not a probability of success.`,
    );
  }
  explanation.push(...chosen.reasons.map((r) => `✓ ${r}`));
  explanation.push(...chosen.conflicts.map((r) => `! ${r}`));

  const status: SignalStatus = chosen.setup ? "SETUP_DETECTED" : "SETUP_DETECTED";
  return {
    symbol,
    action: chosen.direction,
    status,
    recommendedTf: chosen.tf,
    recommended: chosen,
    bestCandidate: chosen,
    candidates,
    score: chosen.score,
    rating: chosen.rating,
    explanation,
    invalidationReasons: chosen.conflicts,
    entryConfirmation: [
      ...chosen.notes,
      `Trigger type: ${chosen.triggerType}`,
      `Invalidation level: ${fmt(chosen.invalidationLevel)}`,
    ],
    provider: mtf.provider,
  };
}

/**
 * V3: evaluate ONE (timeframe, direction) pair and return a full decision for that
 * single timeframe. This is what allows M15, H1 and H4 to produce INDEPENDENT
 * signals for the same pair (e.g. BTCUSDT M15 SHORT + BTCUSDT H1 LONG).
 */
export function decideSignalForTimeframe(
  symbol: string,
  tf: Timeframe,
  mtf: MtfResult,
  settings: AppSettings,
  meta: InstrumentMeta,
  historical?: { winRate: number | null; sampleSize: number | null; periodDays: number } | null,
): SignalDecision {
  if (!mtf.analyses[tf]) {
    return {
      symbol,
      action: "WAIT",
      status: "SETUP_DETECTED",
      recommendedTf: null,
      recommended: null,
      bestCandidate: null,
      candidates: [],
      score: 0,
      rating: "NONE",
      explanation: [`No candle data available for ${tf.toUpperCase()} on ${symbol}.`],
      invalidationReasons: ["Insufficient historical candles on this timeframe."],
      entryConfirmation: [],
      provider: mtf.provider,
    };
  }
  const cands: CandidateEvaluation[] = [];
  for (const direction of ["LONG", "SHORT"] as Direction[]) {
    cands.push(evaluateCandidate(tf, direction, mtf, settings, meta));
  }
  const best = [...cands].sort((a, b) => b.score - a.score)[0];
  const explanation: string[] = [
    `Independent ${tf.toUpperCase()} evaluation against the ${settings.signalTimeframes.map((t) => t.toUpperCase()).join("/")} signal set.`,
    `Confirmation chain: ${["1d", "4h", "1h"].filter((t) => mtf.analyses[t]).map((t) => `${t.toUpperCase()}=${mtf.analyses[t].smc.direction}`).join(", ") || "n/a"}.`,
    `MTF alignment: ${mtf.alignment.summary}. HTF bias ${mtf.alignment.htfBias}.`,
  ];
  if (!best || best.rating === "NONE") {
    explanation.push(...(best?.gates ?? []).filter((g) => !g.pass).map((g) => `✗ ${g.name}: ${g.reason}`));
    explanation.push("Score below the 50 threshold: reported as WAIT / LOW CONFIDENCE rather than a tradeable setup.");
    return {
      symbol,
      action: "WAIT",
      status: "SETUP_DETECTED",
      recommendedTf: tf,
      recommended: best ?? null,
      bestCandidate: best ?? null,
      candidates: cands,
      score: best?.score ?? 0,
      rating: "NONE",
      explanation,
      invalidationReasons: best?.conflicts ?? [],
      entryConfirmation: [],
      provider: mtf.provider,
    };
  }
  explanation.push(`Best ${tf.toUpperCase()} candidate: ${best.direction}, score ${best.score} (${best.rating}).`);
  explanation.push(...best.reasons.map((r) => `✓ ${r}`));
  explanation.push(...best.conflicts.map((r) => `! ${r}`));
  return {
    symbol,
    action: best.direction,
    status: "SETUP_DETECTED",
    recommendedTf: tf,
    recommended: best,
    bestCandidate: best,
    candidates: cands,
    score: best.score,
    rating: best.rating,
    explanation,
    invalidationReasons: best.conflicts,
    entryConfirmation: [...best.notes, `Trigger type: ${best.triggerType}`],
    provider: mtf.provider,
  };
}

/** V3 ranking comparator: rating bucket, then score, then entry validity, RR, freshness. */
export const RATING_ORDER: Record<string, number> = { A: 0, B: 1, C: 2, NONE: 3 };

export function compareSignals(
  a: { rating: string; score: number; entryStatus?: string; rrTp1?: number; detectedAtMs?: number },
  b: { rating: string; score: number; entryStatus?: string; rrTp1?: number; detectedAtMs?: number },
): number {
  const ra = RATING_ORDER[a.rating] ?? 3;
  const rb = RATING_ORDER[b.rating] ?? 3;
  if (ra !== rb) return ra - rb;
  if (a.score !== b.score) return b.score - a.score;
  const va = a.entryStatus === "VALID_ENTRY" ? 0 : 1;
  const vb = b.entryStatus === "VALID_ENTRY" ? 0 : 1;
  if (va !== vb) return va - vb;
  const rra = a.rrTp1 ?? 0;
  const rrb = b.rrTp1 ?? 0;
  if (rra !== rrb) return rrb - rra;
  const fa = a.detectedAtMs ?? 0;
  const fb = b.detectedAtMs ?? 0;
  return fb - fa;
}

export { roundToTick, findZone };
