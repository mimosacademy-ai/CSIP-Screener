/**
 * The strategy: Ultimate SMC and VuManChu Cipher B must agree, then EMA200, MACD,
 * ASI(10) and ATR(14) confirm. Pure functions shared by the live scanner and the
 * backtest.
 *
 *  1. Ultimate SMC   exact BUY/SELL of the script (liquidity sweep + break of
 *                    structure + displacement candle) on a recent candle, with
 *                    market structure still on that side.
 *  2. VuManChu       a trigger on the same side shortly before or after it (green/red
 *                    dot, divergence, or a WaveTrend cross on the right half) and
 *                    WT1 still on that side of WT2.
 *  3. Confirmation   EMA200 side, MACD against its signal, ASI against its 10-bar
 *                    average; ATR14 checks volatility and sizes the stop.
 *  4. Higher frames  price on the same side of EMA200 one or two frames up.
 *  5. Risk           stop beyond the swept low/high, 1 to 3 ATR away; the final
 *                    target must pay the minimum reward after costs.
 */
import { TF_MS, type AppSettings, type Direction, type Timeframe } from "@/lib/config";
import { type CandleLike, atrSeries, closes, ema, highs, isNum, lows } from "@/lib/indicators/core";
import { asiSeries, asiSide, type AsiSeries } from "@/lib/indicators/asi";
import { macdSeries, type MacdSeries } from "@/lib/indicators/macd";
import { smcSeries, type SmcSeries } from "@/lib/indicators/smc";
import { vuManChuSeries, type VuManChuSeries } from "@/lib/indicators/wavetrend";
import { netRiskReward, roundTripCostPct, type TradePlan } from "./trade";

/** Frames whose EMA200 side must agree with a signal on the given frame. */
export const HTF_CONFIRMATION: Record<Timeframe, Timeframe[]> = {
  "5m": ["15m", "1h"],
  "15m": ["1h", "4h"],
  "1h": ["4h"],
  "4h": ["1d"],
  "1d": [],
};

export type StrategySeries = {
  candles: CandleLike[];
  atr: number[];
  ema: number[];
  smc: SmcSeries;
  vmc: VuManChuSeries;
  asi: AsiSeries;
  macd: MacdSeries;
};

export function buildSeries(candles: CandleLike[], s: AppSettings): StrategySeries {
  const c = closes(candles);
  return {
    candles,
    atr: atrSeries(highs(candles), lows(candles), c, s.atrPeriod),
    ema: ema(c, s.emaPeriod),
    smc: smcSeries(candles, { ...s.smc, emaLength: s.emaPeriod, tp1Atr: s.tpR[0], tp2Atr: s.tpR[1], tp3Atr: s.tpR[2] }),
    vmc: vuManChuSeries(candles, s.vuManChu),
    asi: asiSeries(candles, s.asi),
    macd: macdSeries(candles, { ...s.macd, signalMa: "sma" }),
  };
}

export type VmcTrigger = "DIVERGENCE" | "DOT" | "CROSS";

/** Everything the rules need from one frame, for one direction, at one closed candle. */
export type LegState = {
  direction: Direction;
  bars: number;
  close: number;
  openTimeMs: number;
  closeTimeMs: number;
  atr: number;
  atrPct: number;
  smc: { age: number | null; trendAgrees: boolean; choch: boolean; fvg: boolean; anchorMs: number | null; invalidation: number | null };
  vmc: {
    trigger: VmcTrigger | null;
    age: number | null;
    momentum: boolean;
    opposingDivergence: boolean;
    goldDot: boolean;
    moneyFlow: boolean;
    wt1: number;
    wt2: number;
  };
  /** Side of price against EMA200: +1 above, -1 below, 0 when unavailable. */
  ema: { value: number; side: number };
  macd: { value: number; signal: number; agrees: boolean; expanding: boolean };
  asi: { value: number; average: number; agrees: boolean; rising: boolean };
};

function lastTrue(a: boolean[], i: number, within: number): number | null {
  for (let k = 0; k <= within && i - k >= 0; k++) if (a[i - k]) return k;
  return null;
}

/** EMA200 side of price at bar i; 0 until enough closed candles exist to trust the average. */
export function emaSideAt(s: Pick<StrategySeries, "candles" | "ema">, i: number, warmup: number): number {
  if (i + 1 < warmup || !isNum(s.ema[i])) return 0;
  return Math.sign(s.candles[i].close - s.ema[i]);
}

export function readLeg(s: StrategySeries, i: number, direction: Direction, cfg: AppSettings): LegState {
  const long = direction === "LONG";
  const sign = long ? 1 : -1;
  const { smc, vmc, macd, asi } = s;
  const w = cfg.confluence;
  const bar = s.candles[i];

  const smcAge = lastTrue(long ? smc.buySignal : smc.sellSignal, i, w.smcWindowBars);
  const anchor = smcAge === null ? null : i - smcAge;
  let invalidation: number | null = null;
  if (anchor !== null) {
    const swept = (long ? smc.bullSweepLowSeries : smc.bearSweepHighSeries)[anchor];
    const swing = (long ? smc.lastSwingLow : smc.lastSwingHigh)[anchor];
    invalidation = isNum(swept) ? swept : isNum(swing) ? swing : null;
    // Candles since the signal may have printed a deeper extreme.
    for (let k = anchor; invalidation !== null && k <= i; k++) {
      invalidation = long ? Math.min(invalidation, s.candles[k].low) : Math.max(invalidation, s.candles[k].high);
    }
  }

  const dot = lastTrue(long ? vmc.buySignal : vmc.sellSignal, i, w.vmcWindowBars);
  const div = lastTrue(long ? vmc.buySignalDiv : vmc.sellSignalDiv, i, w.vmcWindowBars);
  let cross: number | null = null;
  const crosses = long ? vmc.wtCrossUp : vmc.wtCrossDown;
  for (let k = 0; k <= w.vmcWindowBars && i - k >= 0; k++) {
    if (crosses[i - k] && sign * vmc.wt2[i - k] < 0) {
      cross = k;
      break;
    }
  }
  const trigger: VmcTrigger | null = div !== null ? "DIVERGENCE" : dot !== null ? "DOT" : cross !== null ? "CROSS" : null;
  const hist = macd.hist[i];
  const slope = asi.asiSmooth[i] - (asi.asiSmooth[i - 1] ?? NaN);

  return {
    direction,
    bars: i + 1,
    close: bar.close,
    openTimeMs: bar.openTimeMs,
    closeTimeMs: bar.closeTimeMs,
    atr: s.atr[i],
    atrPct: isNum(s.atr[i]) && bar.close > 0 ? (s.atr[i] / bar.close) * 100 : NaN,
    smc: {
      age: smcAge,
      trendAgrees: smc.marketTrend[i] === sign,
      choch: anchor !== null && (long ? smc.bullCHoCH : smc.bearCHoCH)[anchor],
      fvg: anchor !== null && (long ? smc.bullFvgRecent : smc.bearFvgRecent)[anchor],
      anchorMs: anchor === null ? null : s.candles[anchor].openTimeMs,
      invalidation,
    },
    vmc: {
      trigger,
      age: trigger === "DIVERGENCE" ? div : trigger === "DOT" ? dot : cross,
      momentum: sign * (vmc.wt1[i] - vmc.wt2[i]) > 0,
      opposingDivergence: lastTrue(long ? vmc.sellSignalDiv : vmc.buySignalDiv, i, w.opposingDivergenceBars) !== null,
      goldDot: lastTrue(vmc.goldBuy, i, w.opposingDivergenceBars) !== null,
      moneyFlow: sign * vmc.rsiMFI[i] > 0,
      wt1: vmc.wt1[i],
      wt2: vmc.wt2[i],
    },
    ema: { value: s.ema[i], side: emaSideAt(s, i, w.emaWarmupBars) },
    macd: {
      value: macd.macd[i],
      signal: macd.signal[i],
      agrees: isNum(hist) && sign * hist > 0,
      expanding: isNum(hist) && sign * (hist - macd.hist[i - 1]) > 0,
    },
    asi: {
      value: asi.asi[i],
      average: asi.asiSmooth[i],
      agrees: asiSide(asi.asi, asi.asiSmooth, i, cfg.asi) === sign,
      rising: isNum(slope) && sign * slope > 0,
    },
  };
}

export type HtfSide = { tf: Timeframe; side: number };

export type Gate = { name: string; pass: boolean; reason: string };
export type ScorePart = { key: string; label: string; weight: number; raw: number; weighted: number; detail: string };

export type ConfluenceResult = {
  direction: Direction;
  pass: boolean;
  score: number;
  gates: Gate[];
  breakdown: ScorePart[];
  entry: number;
  zoneLow: number;
  zoneHigh: number;
  stop: number | null;
  invalidation: number | null;
  tp: [number, number, number];
  netRr: number | null;
  stopAtr: number | null;
  anchorMs: number | null;
  atr: number;
};

const TRIGGER_TEXT: Record<VmcTrigger, [string, string]> = {
  DIVERGENCE: ["bullish divergence", "bearish divergence"],
  DOT: ["green dot (oversold cross)", "red dot (overbought cross)"],
  CROSS: ["WaveTrend cross up below zero", "WaveTrend cross down above zero"],
};

const ago = (n: number | null) => (n === 0 ? "on this candle" : `${n} candle${n === 1 ? "" : "s"} ago`);
export function fmtPrice(v: number | null | undefined): string {
  if (!isNum(v)) return "n/a";
  const a = Math.abs(v);
  return a >= 1000 ? v.toFixed(2) : a >= 1 ? v.toFixed(4) : v.toPrecision(5);
}

export function evaluateConfluence(leg: LegState, tf: Timeframe, htf: HtfSide[], s: AppSettings): ConfluenceResult {
  const long = leg.direction === "LONG";
  const sign = long ? 1 : -1;
  const side = long ? "above" : "below";
  const w = s.confluence;
  const gates: Gate[] = [];
  const gate = (name: string, pass: boolean, reason: string) => gates.push({ name, pass, reason });

  const dataOk = leg.bars >= w.emaWarmupBars && isNum(leg.atr) && leg.atr > 0 && leg.ema.side !== 0;
  gate("Data", dataOk, dataOk ? `${leg.bars} closed candles` : `Needs ${w.emaWarmupBars} closed candles, has ${leg.bars}`);

  // 1. Ultimate SMC
  const smcOk = leg.smc.age !== null && leg.smc.trendAgrees;
  gate(
    "Ultimate SMC",
    smcOk,
    leg.smc.age === null
      ? `No ${long ? "BUY" : "SELL"} in the last ${w.smcWindowBars + 1} candles`
      : `${long ? "BUY" : "SELL"} ${ago(leg.smc.age)}${leg.smc.trendAgrees ? "" : ", but structure has flipped since"}`,
  );

  // 2. VuManChu Cipher B
  const blocked = leg.vmc.opposingDivergence || (long && leg.vmc.goldDot);
  const vmcOk = leg.vmc.trigger !== null && leg.vmc.momentum && !blocked;
  gate(
    "VuManChu Cipher B",
    vmcOk,
    leg.vmc.trigger === null
      ? `No ${long ? "bullish" : "bearish"} trigger in the last ${w.vmcWindowBars + 1} candles`
      : `${TRIGGER_TEXT[leg.vmc.trigger][long ? 0 : 1]} ${ago(leg.vmc.age)}${
          !leg.vmc.momentum
            ? ", but WT1 has crossed back"
            : leg.vmc.opposingDivergence
              ? ", but an opposing divergence is active"
              : blocked
                ? ", but a gold dot is active (the script says do not buy)"
                : ""
        }`,
  );

  // 3. Confirmation
  const emaOk = leg.ema.side === sign;
  const confirmed = [emaOk, leg.macd.agrees, leg.asi.agrees].filter(Boolean).length;
  const part = (ok: boolean, name: string, reason: string) =>
    gate(name, ok || confirmed >= w.minConfirmations, ok ? reason : `${reason}${confirmed >= w.minConfirmations ? " (not required)" : ""}`);
  part(emaOk, `EMA${s.emaPeriod}`, leg.ema.side === 0 ? "Not available" : `Price is ${leg.ema.side > 0 ? "above" : "below"} ${fmtPrice(leg.ema.value)}`);
  part(leg.macd.agrees, "MACD", `MACD is ${leg.macd.value > leg.macd.signal ? "above" : "below"} its signal line`);
  part(leg.asi.agrees, `ASI(${s.asi.period})`, `ASI is ${leg.asi.agrees ? side : long ? "below" : "above"} its ${s.asi.period}-candle average`);

  // Volatility scales with the square root of time, so the band set for the preferred
  // frame is rescaled for the others.
  const scale = Math.sqrt(TF_MS[tf] / TF_MS[s.preferredTimeframe]);
  const ideal = leg.atrPct >= s.idealAtrMinPct * scale && leg.atrPct <= s.idealAtrMaxPct * scale;
  const atrOk = leg.atrPct >= s.minAtrPctOfPrice * scale && leg.atrPct <= s.maxAtrPctOfPrice * scale;
  gate(
    `ATR(${s.atrPeriod})`,
    atrOk,
    isNum(leg.atrPct)
      ? `${leg.atrPct.toFixed(2)}% of price, allowed ${(s.minAtrPctOfPrice * scale).toFixed(2)}% to ${(s.maxAtrPctOfPrice * scale).toFixed(2)}%`
      : "Not available",
  );

  // 4. Higher frames
  const agreeing = htf.filter((h) => h.side === sign).length;
  const htfOk = agreeing === htf.length;
  gate(
    "Higher timeframes",
    htfOk,
    htf.length === 0
      ? "None required"
      : htf.map((h) => `${h.tf.toUpperCase()} ${h.side === 0 ? "missing data" : h.side > 0 ? "above EMA" : "below EMA"}`).join(", "),
  );

  // 5. Risk
  const entry = leg.close;
  let stop: number | null = null;
  let stopAtr: number | null = null;
  if (leg.smc.invalidation !== null && dataOk) {
    const distance = Math.max(sign * (entry - leg.smc.invalidation) + s.slAtrBuffer * leg.atr, s.minStopAtrMultiple * leg.atr);
    stop = entry - sign * distance;
    stopAtr = distance / leg.atr;
  }
  const risk = stop === null ? NaN : Math.abs(entry - stop);
  const tp = s.tpR.map((m) => entry + sign * risk * m) as [number, number, number];
  const netRr = stop === null ? null : netRiskReward(entry, stop, tp[2], roundTripCostPct(s));
  const stopOk = stopAtr !== null && stopAtr <= s.maxStopAtrMultiple && (stop as number) > 0 && tp[2] > 0;
  gate("Stop distance", stopOk, stopAtr === null ? "No setup to size yet" : `${stopAtr.toFixed(2)} ATR, limit ${s.maxStopAtrMultiple}`);
  const rrOk = netRr !== null && netRr >= s.minRiskReward;
  gate("Reward after costs", rrOk, netRr === null ? "No setup to size yet" : `${netRr.toFixed(2)}R at TP3, minimum ${s.minRiskReward}R`);

  // Score: how complete the setup is, 0-100.
  const breakdown: ScorePart[] = [];
  const add = (key: keyof AppSettings["weights"], label: string, raw: number, detail: string) => {
    const r = Math.max(0, Math.min(100, raw));
    breakdown.push({ key, label, weight: s.weights[key], raw: Math.round(r), weighted: (s.weights[key] * r) / 100, detail });
  };
  const reason = (name: string) => gates.find((g) => g.name === name)?.reason ?? "";
  add("smc", "Ultimate SMC", smcOk ? 70 + (leg.smc.choch ? 15 : 0) + (leg.smc.fvg ? 15 : 0) : leg.smc.trendAgrees ? 30 : 0, reason("Ultimate SMC"));
  const base = leg.vmc.trigger === "DIVERGENCE" ? 100 : leg.vmc.trigger === "DOT" ? 90 : 70;
  add("vuManChu", "VuManChu Cipher B", vmcOk ? base + (leg.vmc.moneyFlow ? 10 : 0) : leg.vmc.momentum && !blocked ? 30 : 0, reason("VuManChu Cipher B"));
  add("mtfAlignment", "Higher timeframes", htf.length ? (agreeing / htf.length) * 100 : 100, reason("Higher timeframes"));
  add("ema200", `EMA${s.emaPeriod}`, emaOk ? 100 : 0, reason(`EMA${s.emaPeriod}`));
  add("macd", "MACD", leg.macd.agrees ? (leg.macd.expanding ? 100 : 75) : 0, reason("MACD"));
  add("asi", `ASI(${s.asi.period})`, leg.asi.agrees ? (leg.asi.rising ? 100 : 75) : 0, reason(`ASI(${s.asi.period})`));
  add("atr", `ATR(${s.atrPeriod})`, ideal ? 100 : atrOk ? 60 : 0, reason(`ATR(${s.atrPeriod})`));
  const score = Math.round(breakdown.reduce((a, b) => a + b.weighted, 0));
  gate("Minimum score", score >= s.minScore, `${score} of 100, minimum ${s.minScore}`);

  const tol = isNum(leg.atr) ? s.entryToleranceAtr * leg.atr : 0;
  return {
    direction: leg.direction,
    pass: gates.every((g) => g.pass),
    score,
    gates,
    breakdown,
    entry,
    zoneLow: entry - tol,
    zoneHigh: entry + tol,
    stop,
    invalidation: leg.smc.invalidation,
    tp,
    netRr,
    stopAtr,
    anchorMs: leg.smc.anchorMs,
    atr: leg.atr,
  };
}

/** Turns a passing evaluation into a trade plan. */
export function planFrom(r: ConfluenceResult, tf: Timeframe, confirmedMs: number, s: AppSettings): TradePlan {
  return {
    direction: r.direction,
    entry: r.entry,
    zoneLow: r.zoneLow,
    zoneHigh: r.zoneHigh,
    stop: r.stop as number,
    tp: r.tp,
    confirmedMs,
    entryExpiresMs: confirmedMs + s.entryExpiryCandles * TF_MS[tf],
    maxHoldMs: s.maxHoldBars * TF_MS[tf],
    trail: s.trailAtr > 0 ? s.trailAtr * r.atr : null,
  };
}
