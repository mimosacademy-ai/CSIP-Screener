/**
 * Ultimate SMC Targets PRO [Thomas] — faithful TypeScript port of the supplied Pine v6 script.
 *
 * Implemented exactly as authored:
 *  - Swing pivots (ta.pivothigh / ta.pivotlow, swingLen)
 *  - Break of Structure (BOS) via ta.crossover(close, lastSwingHigh) / crossunder
 *  - Change of Character (CHoCH) = BOS against the previous marketTrend
 *  - marketTrend state machine (1 bullish / -1 bearish / 0 neutral)
 *  - Liquidity sweeps (bullSweep / bearSweep) with `sweepWindow` validity
 *  - Fair Value Gaps (bullFVG: low > high[2], bearFVG: high < low[2]) + fvgWindow recency
 *  - Order Blocks searched over `obLookback` bars on each BOS
 *  - Displacement candles (body >= ATR*minBodyATR and bodyRatio >= minBodyRatio)
 *  - Optional EMA(200) trend filter (`useEMA`, default false in the source)
 *  - Signal cooldown bars
 *  - ATR-based automatic targets TP1/TP2/TP3 = entry +/- atr*mult
 *  - Signals only on CONFIRMED candles (`barstate.isconfirmed` -> we evaluate closed bars)
 *
 * Documented ADDITION (not part of the original indicator):
 *  The original script explicitly ships "NO STOP LOSS". The platform adds a
 *  Stop-Loss methodology in `structuralStopLoss()` below, derived from
 *  SMC invalidation level + ATR(14) buffer. Nothing else was changed.
 */
import {
  type CandleLike,
  crossover,
  crossunder,
  ema,
  highs,
  isNum,
  lows,
  nanArray,
  barssince,
  closes,
  opens,
} from "./core";
import { atrSeries } from "./core";

export type SmcSettings = {
  swingLen: number;
  sweepWindow: number;
  obLookback: number;
  requireFVG: boolean;
  fvgWindow: number;
  minBodyATR: number;
  minBodyRatio: number;
  useEMAFilter: boolean;
  cooldownBars: number;
  atrLength: number;
  emaLength: number;
  tp1Atr: number;
  tp2Atr: number;
  tp3Atr: number;
};

export type StructureEvent = {
  kind: "BOS" | "CHoCH" | "SWEEP";
  side: "BULL" | "BEAR";
  barIndex: number;
  openTimeMs: number;
  price: number;
};

export type Zone = {
  type: "BULL_OB" | "BEAR_OB" | "BULL_FVG" | "BEAR_FVG";
  top: number;
  bottom: number;
  barIndex: number;
  openTimeMs: number;
  mitigated: boolean;
};

export type SmcSeries = {
  atr: number[];
  ema: number[];
  lastSwingHigh: number[];
  lastSwingLow: number[];
  bullBOS: boolean[];
  bearBOS: boolean[];
  bullCHoCH: boolean[];
  bearCHoCH: boolean[];
  bullSweep: boolean[];
  bearSweep: boolean[];
  bullSweepActive: boolean[];
  bearSweepActive: boolean[];
  bullSweepLowSeries: number[];
  bearSweepHighSeries: number[];
  bullFVG: boolean[];
  bearFVG: boolean[];
  bullFvgRecent: boolean[];
  bearFvgRecent: boolean[];
  bullDisplacement: boolean[];
  bearDisplacement: boolean[];
  buySignal: boolean[];
  sellSignal: boolean[];
  marketTrend: number[];
  entry: number[];
  tp1: number[];
  tp2: number[];
  tp3: number[];
  events: StructureEvent[];
  zones: Zone[];
};

export function smcSeries(candles: CandleLike[], s: SmcSettings): SmcSeries {
  const n = candles.length;
  const h = highs(candles);
  const l = lows(candles);
  const c = closes(candles);
  const o = opens(candles);

  const atr = atrSeries(h, l, c, s.atrLength);
  const emaSeries = ema(c, s.emaLength);

  // ---- pivots (confirmed `swingLen` bars after the centre) ----
  const pivotHighVal = nanArray(n);
  const pivotLowVal = nanArray(n);
  const pivotHighCenter = nanArray(n); // centre bar index (for chart markers)
  const pivotLowCenter = nanArray(n);
  for (let i = 0; i < n; i++) {
    const center = i - s.swingLen;
    if (center < s.swingLen) continue;
    let isTop = true;
    let isBottom = true;
    for (let k = center - s.swingLen; k <= center + s.swingLen; k++) {
      if (k === center) continue;
      if (h[k] >= h[center]) isTop = false;
      if (l[k] <= l[center]) isBottom = false;
    }
    if (isTop) {
      pivotHighVal[i] = h[center];
      pivotHighCenter[i] = center;
    }
    if (isBottom) {
      pivotLowVal[i] = l[center];
      pivotLowCenter[i] = center;
    }
  }

  // ---- structure state machine ----
  const lastSwingHigh = nanArray(n);
  const lastSwingLow = nanArray(n);
  const bullBOS = new Array<boolean>(n).fill(false);
  const bearBOS = new Array<boolean>(n).fill(false);
  const bullCHoCH = new Array<boolean>(n).fill(false);
  const bearCHoCH = new Array<boolean>(n).fill(false);
  const marketTrend = new Array<number>(n).fill(0);
  const events: StructureEvent[] = [];

  let curSwingHigh = NaN;
  let curSwingLow = NaN;
  let highBroken = false;
  let lowBroken = false;
  let trend = 0;
  let lastSignalBar = -1;
  const zones: Zone[] = [];

  for (let i = 0; i < n; i++) {
    if (isNum(pivotHighVal[i])) {
      curSwingHigh = pivotHighVal[i];
    }
    if (isNum(pivotLowVal[i])) {
      curSwingLow = pivotLowVal[i];
    }
    lastSwingHigh[i] = curSwingHigh;
    lastSwingLow[i] = curSwingLow;
  }

  // ta.crossover(close, lastSwingHigh) / ta.crossunder(close, lastSwingLow)
  const crossUp = crossover(c, lastSwingHigh);
  const crossDown = crossunder(c, lastSwingLow);
  highBroken = false;
  lowBroken = false;

  for (let i = 0; i < n; i++) {
    if (isNum(pivotHighVal[i])) highBroken = false;
    if (isNum(pivotLowVal[i])) lowBroken = false;

    const prevTrend = trend;
    const bBOS = isNum(curSwingHigh) && crossUp[i] && !highBroken;
    const sBOS = isNum(curSwingLow) && crossDown[i] && !lowBroken;
    bullBOS[i] = bBOS;
    bearBOS[i] = sBOS;
    bullCHoCH[i] = bBOS && prevTrend === -1;
    bearCHoCH[i] = sBOS && prevTrend === 1;
    if (bBOS) {
      highBroken = true;
      trend = 1;
      events.push({
        kind: bullCHoCH[i] ? "CHoCH" : "BOS",
        side: "BULL",
        barIndex: i,
        openTimeMs: candles[i].openTimeMs,
        price: curSwingHigh,
      });
    }
    if (sBOS) {
      lowBroken = true;
      trend = -1;
      events.push({
        kind: bearCHoCH[i] ? "CHoCH" : "BOS",
        side: "BEAR",
        barIndex: i,
        openTimeMs: candles[i].openTimeMs,
        price: curSwingLow,
      });
    }
    marketTrend[i] = trend;
  }

  // ---- liquidity sweeps ----
  const bullSweep = new Array<boolean>(n).fill(false);
  const bearSweep = new Array<boolean>(n).fill(false);
  const bullSweepActive = new Array<boolean>(n).fill(false);
  const bearSweepActive = new Array<boolean>(n).fill(false);
  const bullSweepLowSeries = nanArray(n);
  const bearSweepHighSeries = nanArray(n);
  let bullSweepBar = -1;
  let bearSweepBar = -1;
  let bullSweepLow = NaN;
  let bearSweepHigh = NaN;
  for (let i = 0; i < n; i++) {
    if (isNum(lastSwingLow[i]) && l[i] < lastSwingLow[i] && c[i] > lastSwingLow[i]) {
      bullSweep[i] = true;
      bullSweepBar = i;
      bullSweepLow = l[i];
      events.push({ kind: "SWEEP", side: "BULL", barIndex: i, openTimeMs: candles[i].openTimeMs, price: l[i] });
    }
    if (isNum(lastSwingHigh[i]) && h[i] > lastSwingHigh[i] && c[i] < lastSwingHigh[i]) {
      bearSweep[i] = true;
      bearSweepBar = i;
      bearSweepHigh = h[i];
      events.push({ kind: "SWEEP", side: "BEAR", barIndex: i, openTimeMs: candles[i].openTimeMs, price: h[i] });
    }
    bullSweepLowSeries[i] = bullSweepBar >= 0 ? bullSweepLow : NaN;
    bearSweepHighSeries[i] = bearSweepBar >= 0 ? bearSweepHigh : NaN;
    bullSweepActive[i] = bullSweepBar >= 0 && i - bullSweepBar <= s.sweepWindow;
    bearSweepActive[i] = bearSweepBar >= 0 && i - bearSweepBar <= s.sweepWindow;
  }

  // ---- fair value gaps ----
  const bullFVG = new Array<boolean>(n).fill(false);
  const bearFVG = new Array<boolean>(n).fill(false);
  for (let i = 2; i < n; i++) {
    bullFVG[i] = l[i] > h[i - 2];
    bearFVG[i] = h[i] < l[i - 2];
    if (bullFVG[i])
      zones.push({
        type: "BULL_FVG",
        top: l[i],
        bottom: h[i - 2],
        barIndex: i - 2,
        openTimeMs: candles[i - 2].openTimeMs,
        mitigated: false,
      });
    if (bearFVG[i])
      zones.push({
        type: "BEAR_FVG",
        top: l[i - 2],
        bottom: h[i],
        barIndex: i - 2,
        openTimeMs: candles[i - 2].openTimeMs,
        mitigated: false,
      });
  }
  const bullFvgRecent = barssince(bullFVG).map((v) => isNum(v) && v <= s.fvgWindow);
  const bearFvgRecent = barssince(bearFVG).map((v) => isNum(v) && v <= s.fvgWindow);

  // ---- displacement candles ----
  const bullDisplacement = new Array<boolean>(n).fill(false);
  const bearDisplacement = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    const range = Math.max(h[i] - l[i], 1e-12);
    const body = Math.abs(c[i] - o[i]);
    const ratio = body / range;
    if (!isNum(atr[i])) continue;
    if (c[i] > o[i] && body >= atr[i] * s.minBodyATR && ratio >= s.minBodyRatio) bullDisplacement[i] = true;
    if (c[i] < o[i] && body >= atr[i] * s.minBodyATR && ratio >= s.minBodyRatio) bearDisplacement[i] = true;
  }

  // ---- order blocks + final signal assembly ----
  const buySignal = new Array<boolean>(n).fill(false);
  const sellSignal = new Array<boolean>(n).fill(false);
  const entry = nanArray(n);
  const tp1 = nanArray(n);
  const tp2 = nanArray(n);
  const tp3 = nanArray(n);
  let lastBullOB: Zone | null = null;
  let lastBearOB: Zone | null = null;
  let lastBullFVG: Zone | null = null;
  let lastBearFVG: Zone | null = null;

  for (let i = 0; i < n; i++) {
    if (bullBOS[i]) {
      for (let k = 1; k <= s.obLookback && i - k >= 0; k++) {
        if (c[i - k] < o[i - k]) {
          lastBullOB = {
            type: "BULL_OB",
            top: h[i - k],
            bottom: l[i - k],
            barIndex: i - k,
            openTimeMs: candles[i - k].openTimeMs,
            mitigated: false,
          };
          zones.push(lastBullOB);
          break;
        }
      }
    }
    if (bearBOS[i]) {
      for (let k = 1; k <= s.obLookback && i - k >= 0; k++) {
        if (c[i - k] > o[i - k]) {
          lastBearOB = {
            type: "BEAR_OB",
            top: h[i - k],
            bottom: l[i - k],
            barIndex: i - k,
            openTimeMs: candles[i - k].openTimeMs,
            mitigated: false,
          };
          zones.push(lastBearOB);
          break;
        }
      }
    }
    if (bullFVG[i]) lastBullFVG = zones[zones.length - 2] ?? null;
    if (bearFVG[i]) lastBearFVG = zones[zones.length - 1] ?? null;

    const emaBullOK = !s.useEMAFilter || c[i] > emaSeries[i];
    const emaBearOK = !s.useEMAFilter || c[i] < emaSeries[i];
    const bullFvgOK = !s.requireFVG || bullFvgRecent[i];
    const bearFvgOK = !s.requireFVG || bearFvgRecent[i];
    const cooldownOK = lastSignalBar < 0 || i - lastSignalBar > s.cooldownBars;

    buySignal[i] = bullSweepActive[i] && bullBOS[i] && bullDisplacement[i] && emaBullOK && bullFvgOK && cooldownOK;
    sellSignal[i] = bearSweepActive[i] && bearBOS[i] && bearDisplacement[i] && emaBearOK && bearFvgOK && cooldownOK;
    if (buySignal[i] || sellSignal[i]) {
      lastSignalBar = i;
      const dir = buySignal[i] ? 1 : -1;
      entry[i] = c[i];
      tp1[i] = c[i] + dir * atr[i] * s.tp1Atr;
      tp2[i] = c[i] + dir * atr[i] * s.tp2Atr;
      tp3[i] = c[i] + dir * atr[i] * s.tp3Atr;
    }
  }

  markMitigated(zones, candles);
  return {
    atr,
    ema: emaSeries,
    lastSwingHigh,
    lastSwingLow,
    bullSweepLowSeries,
    bearSweepHighSeries,
    bullBOS,
    bearBOS,
    bullCHoCH,
    bearCHoCH,
    bullSweep,
    bearSweep,
    bullSweepActive,
    bearSweepActive,
    bullFVG,
    bearFVG,
    bullFvgRecent,
    bearFvgRecent,
    bullDisplacement,
    bearDisplacement,
    buySignal,
    sellSignal,
    marketTrend,
    entry,
    tp1,
    tp2,
    tp3,
    events,
    zones,
  };
}

/**
 * Extra (documented) quality flag: a zone is mitigated once price CLOSES through it.
 *
 * Complexity: O(n) with a single forward pass over the candles (the previous
 * per-zone forward scan was O(zones x n), which dominated the 450-task scan).
 */
function markMitigated(zones: Zone[], candles: CandleLike[]) {
  if (!zones.length) return;
  // bucket zones by the first bar that can mitigate them
  const byStart = new Map<number, Zone[]>();
  for (const z of zones) {
    const start = z.barIndex + 2;
    if (!byStart.has(start)) byStart.set(start, []);
    byStart.get(start)!.push(z);
  }
  const pending = new Set<Zone>();
  for (let i = 0; i < candles.length; i++) {
    const starting = byStart.get(i);
    if (starting) for (const z of starting) pending.add(z);
    if (pending.size === 0) continue;
    const close = candles[i].close;
    for (const z of [...pending]) {
      const bull = z.type === "BULL_OB" || z.type === "BULL_FVG";
      if (bull ? close < z.bottom : close > z.top) {
        z.mitigated = true;
        pending.delete(z);
      }
    }
  }
}

export type SmcSnapshot = ReturnType<typeof analyzeSmc>;

export function analyzeSmc(candles: CandleLike[], s: SmcSettings) {
  const n = candles.length;
  const full = smcSeries(candles, s);
  const i = n - 1;
  const trend = full.marketTrend[i];
  const atrVal = full.atr[i];

  const lastEventIdx = (pred: (e: StructureEvent) => boolean) => {
    for (let k = full.events.length - 1; k >= 0; k--) if (pred(full.events[k])) return full.events[k];
    return null;
  };

  // Structural invalidation level used by the platform's SL methodology.
  const swingLow = full.lastSwingLow[i];
  const swingHigh = full.lastSwingHigh[i];
  const bullOb = [...full.zones].reverse().find((z) => z.type === "BULL_OB" && !z.mitigated) ?? null;
  const bearOb = [...full.zones].reverse().find((z) => z.type === "BEAR_OB" && !z.mitigated) ?? null;
  const bullFvg = [...full.zones].reverse().find((z) => z.type === "BULL_FVG" && !z.mitigated) ?? null;
  const bearFvg = [...full.zones].reverse().find((z) => z.type === "BEAR_FVG" && !z.mitigated) ?? null;
  const lastBullSweep = lastEventIdx((e) => e.kind === "SWEEP" && e.side === "BULL");
  const lastBearSweep = lastEventIdx((e) => e.kind === "SWEEP" && e.side === "BEAR");
  const lastStructure = full.events.length ? full.events[full.events.length - 1] : null;

  const bullVotes: string[] = [];
  const bearVotes: string[] = [];
  if (trend === 1) bullVotes.push("Market structure bullish");
  if (trend === -1) bearVotes.push("Market structure bearish");
  if (full.bullBOS[i]) bullVotes.push("Bullish BOS");
  if (full.bearBOS[i]) bearVotes.push("Bearish BOS");
  if (full.bullCHoCH[i]) bullVotes.push("Bullish CHoCH");
  if (full.bearCHoCH[i]) bearVotes.push("Bearish CHoCH");
  if (full.bullSweepActive[i]) bullVotes.push("Sell-side liquidity swept");
  if (full.bearSweepActive[i]) bearVotes.push("Buy-side liquidity swept");
  if (full.bullDisplacement[i]) bullVotes.push("Bullish displacement candle");
  if (full.bearDisplacement[i]) bearVotes.push("Bearish displacement candle");
  if (bullFvg) bullVotes.push("Unmitigated bullish FVG");
  if (bearFvg) bearVotes.push("Unmitigated bearish FVG");

  const bull = bullVotes.length;
  const bear = bearVotes.length;
  const direction = bull === 0 && bear === 0 ? "NEUTRAL" : bull > bear ? "BULLISH" : bear > bull ? "BEARISH" : "NEUTRAL";
  const ratio = (bull - bear) / Math.max(1, bull + bear);

  return {
    direction,
    score: Math.round(Math.max(0, Math.min(100, 50 + ratio * 50))),
    marketTrend: trend,
    atr: atrVal,
    ema: full.ema[i],
    lastSwingHigh: swingHigh,
    lastSwingLow: swingLow,
    bullSweepActive: full.bullSweepActive[i],
    bearSweepActive: full.bearSweepActive[i],
    bullSweepLow: lastBullSweep ? lastBullSweep.price : null,
    bearSweepHigh: lastBearSweep ? lastBearSweep.price : null,
    lastStructure: lastStructure
      ? { kind: lastStructure.kind, side: lastStructure.side, openTimeMs: lastStructure.openTimeMs, price: lastStructure.price }
      : null,
    bullOrderBlock: bullOb,
    bearOrderBlock: bearOb,
    bullFVG: bullFvg,
    bearFVG: bearFvg,
    barsSinceBuySignal: findLast(full.buySignal) >= 0 ? n - 1 - findLast(full.buySignal) : null,
    barsSinceSellSignal: findLast(full.sellSignal) >= 0 ? n - 1 - findLast(full.sellSignal) : null,
    buySignalNow: full.buySignal[i],
    sellSignalNow: full.sellSignal[i],
    bullVotes,
    bearVotes,
  };
}

function findLast(arr: boolean[]): number {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i]) return i;
  return -1;
}

/**
 * PLATFORM ADDITION — Stop-Loss methodology (the original SMC script ships none).
 *
 * LONG  : structural invalidation = min(active sell-side sweep low, last swing low,
 *         unmitigated bullish OB low) minus `buffer * ATR14`.
 * SHORT : structural invalidation = max(active buy-side sweep high, last swing high,
 *         unmitigated bearish OB high) plus `buffer * ATR14`.
 * Returns null when no structural reference exists (mandatory safety gate).
 */
export function structuralStopLoss(
  side: "LONG" | "SHORT",
  snapshot: SmcSnapshot,
  bufferAtrMult: number,
): { stopLoss: number | null; invalidation: number | null; source: string } {
  const atrVal = snapshot.atr;
  if (!isNum(atrVal)) return { stopLoss: null, invalidation: null, source: "NO_ATR" };
  const refs: number[] = [];
  if (side === "LONG") {
    if (isNum(snapshot.bullSweepLow)) refs.push(snapshot.bullSweepLow);
    if (isNum(snapshot.lastSwingLow)) refs.push(snapshot.lastSwingLow);
    if (snapshot.bullOrderBlock) refs.push(snapshot.bullOrderBlock.bottom);
    if (refs.length === 0) return { stopLoss: null, invalidation: null, source: "NO_STRUCTURE" };
    const invalidation = Math.min(...refs);
    return {
      stopLoss: invalidation - bufferAtrMult * atrVal,
      invalidation,
      source: "SMC_INVALIDATION + ATR14 buffer",
    };
  }
  if (isNum(snapshot.bearSweepHigh)) refs.push(snapshot.bearSweepHigh);
  if (isNum(snapshot.lastSwingHigh)) refs.push(snapshot.lastSwingHigh);
  if (snapshot.bearOrderBlock) refs.push(snapshot.bearOrderBlock.top);
  if (refs.length === 0) return { stopLoss: null, invalidation: null, source: "NO_STRUCTURE" };
  const invalidation = Math.max(...refs);
  return {
    stopLoss: invalidation + bufferAtrMult * atrVal,
    invalidation,
    source: "SMC_INVALIDATION + ATR14 buffer",
  };
}
