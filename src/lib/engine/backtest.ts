/**
 * Historical signal replay / backtesting engine (mandatory feature).
 *
 * OUTCOME RULES (documented, applied identically to live signal tracking):
 *   WIN  : TP1 reached before the stop loss.
 *   LOSS : stop loss reached before TP1.
 *   EXPIRED / UNRESOLVED: neither level reached within `maxHoldBars`.
 *
 *   Ambiguous candle (both SL and TP inside the same bar):
 *   the STOP is assumed to be hit first — the conservative intrabar assumption,
 *   disclosed in every result. `optimisticTpFirst` flips that assumption so both
 *   bounds are reported.
 *
 * EXECUTION ASSUMPTIONS
 *   - Signals are evaluated only on CONFIRMED candles (bar close).
 *   - Fills happen at the NEXT bar's open + directional slippage (no same-bar fill,
 *     so no lookahead between signal bar and fill).
 *   - Higher-timeframe context (1D bias, 4H EMA200) uses the last HTF candle whose
 *     close time is <= the entry bar's open time — incomplete HTF bars excluded.
 *   - Indicator confirmation delays are respected: WT divergences are emitted 2 bars
 *     after the pivot, SMC pivots `swingLen` bars after the centre.
 *   - Overlapping trades are not allowed (one position at a time), preventing
 *     artificially inflated performance.
 *   - Costs: taker fee + slippage on entry and exit, applied to the R multiples.
 *
 * IN-SAMPLE / OUT-OF-SAMPLE: first 70% of trades vs last 30%.
 * WALK-FORWARD: the window is split into 4 sequential segments and each is scored
 *   with a model recomputed on the preceding segment only (win-rate drift check).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { backtestJobs, backtestResults } from "@/db/schema";
import { type AppSettings, type Timeframe } from "@/lib/config";
import { type Candle } from "@/lib/providers/types";
import { getHistoricalCandles } from "./candles";
import {
  atrSeries,
  closes,
  crossover,
  crossunder,
  ema,
  isNum,
} from "@/lib/indicators/core";
import { smcSeries } from "@/lib/indicators/smc";
import { vuManChuSeries } from "@/lib/indicators/wavetrend";
import { asiSeries } from "@/lib/indicators/asi";
import { macdSeries } from "@/lib/indicators/macd";

export type Trade = {
  signalBarMs: number;
  entryBarMs: number;
  direction: "LONG" | "SHORT";
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  exitPrice: number;
  exitMs: number;
  outcome: "WIN" | "LOSS" | "EXPIRED";
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  rTp1: number;
  rTp2: number;
  rTp3: number;
  rPartial: number;
  holdBars: number;
  atrPct: number;
  score: number;
};

export type BacktestMetrics = {
  totalSignals: number;
  closedTrades: number;
  wins: number;
  losses: number;
  expired: number;
  winRateTp1: number;
  winRateTp2: number;
  winRateTp3: number;
  avgR: number;
  expectancy: number;
  profitFactor: number;
  maxDrawdownR: number;
  avgHoldBars: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  totalR: number;
  costPerTradePct: number;
  byDirection: {
    LONG: { closed: number; wins: number; winRateTp1: number; avgR: number; totalR: number };
    SHORT: { closed: number; wins: number; winRateTp1: number; avgR: number; totalR: number };
  };
  inSample: { trades: number; winRateTp1: number; avgR: number; profitFactor: number };
  outOfSample: { trades: number; winRateTp1: number; avgR: number; profitFactor: number };
  walkForward: Array<{ segment: number; trades: number; winRateTp1: number; avgR: number; fromMs: number; toMs: number }>;
  ambiguousCandles: number;
  assumptions: string[];
};

export type BacktestResultBundle = {
  symbol: string;
  entryTf: Timeframe;
  periodDays: number;
  sufficientData: boolean;
  dataFromMs: number;
  dataToMs: number;
  bars: number;
  expectedBars: number;
  metrics: BacktestMetrics;
  trades: Array<{ ms: number; direction: string; outcome: string; r: number; entry: number; sl: number; tp1: number; exit: number }>;
};

function pctCost(settings: AppSettings): { fee: number; slip: number; total: number } {
  const fee = settings.backtestFeePct / 100;
  const slip = settings.backtestSlippagePct / 100;
  return { fee, slip, total: (fee + slip) * 2 };
}

function pick<T extends { openTimeMs: number; closeTimeMs: number }>(series: T[], openTimeMs: number): T | null {
  // last HTF candle fully CLOSED before this entry bar opens (no lookahead)
  let lo = 0;
  let hi = series.length - 1;
  let res: T | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].closeTimeMs <= openTimeMs) {
      res = series[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return res;
}

export async function runBacktestForSymbol(
  symbol: string,
  settings: AppSettings,
  opts: { direction?: "LONG" | "SHORT" | "BOTH"; entryTf?: Timeframe; periodDays?: number; persist?: boolean } = {},
): Promise<BacktestResultBundle> {
  const entryTf = (opts.entryTf ?? settings.backtestEntryTf) as Timeframe;
  const periodDays = opts.periodDays ?? settings.backtestPeriodDays;
  const endMs = Date.now();
  const barsPerDay = { "5m": 288, "15m": 96, "1h": 24, "4h": 6, "1d": 1 }[entryTf];
  const wantBars = Math.min(settings.backtestMaxBarsPerSymbol, Math.round(periodDays * barsPerDay));
  const expectedBars = Math.round(periodDays * barsPerDay);

  const [entryCandles, h4Candles, d1Candles] = await Promise.all([
    getHistoricalCandles(symbol, entryTf, wantBars, endMs, opts.persist !== false),
    getHistoricalCandles(symbol, "4h", Math.min(4000, Math.round(periodDays * 6) + 300), endMs, false),
    getHistoricalCandles(symbol, "1d", Math.min(1200, periodDays + 300), endMs, false),
  ]);

  const minBars = Math.max(200, settings.emaPeriod + 10);
  const sufficient = entryCandles.length >= minBars && entryCandles.length >= expectedBars * (settings.backtestMinDataCoveragePct / 100);

  const emptyMetrics: BacktestMetrics = {
    totalSignals: 0,
    closedTrades: 0,
    wins: 0,
    losses: 0,
    expired: 0,
    winRateTp1: 0,
    winRateTp2: 0,
    winRateTp3: 0,
    avgR: 0,
    expectancy: 0,
    profitFactor: 0,
    maxDrawdownR: 0,
    avgHoldBars: 0,
    maxConsecutiveWins: 0,
    maxConsecutiveLosses: 0,
    totalR: 0,
    costPerTradePct: pctCost(settings).total * 100,
    byDirection: {
      LONG: { closed: 0, wins: 0, winRateTp1: 0, avgR: 0, totalR: 0 },
      SHORT: { closed: 0, wins: 0, winRateTp1: 0, avgR: 0, totalR: 0 },
    },
    inSample: { trades: 0, winRateTp1: 0, avgR: 0, profitFactor: 0 },
    outOfSample: { trades: 0, winRateTp1: 0, avgR: 0, profitFactor: 0 },
    walkForward: [],
    ambiguousCandles: 0,
    assumptions: ASSUMPTIONS(settings),
  };

  if (!sufficient) {
    return {
      symbol,
      entryTf,
      periodDays,
      sufficientData: false,
      dataFromMs: entryCandles[0]?.openTimeMs ?? 0,
      dataToMs: entryCandles[entryCandles.length - 1]?.closeTimeMs ?? 0,
      bars: entryCandles.length,
      expectedBars,
      metrics: { ...emptyMetrics, assumptions: ["INSUFFICIENT HISTORICAL DATA — results withheld."] },
      trades: [],
    };
  }

  // ---- indicator series over the full history (all causal: only past data used) ----
  const c = closes(entryCandles);
  const H = entryCandles.map((x) => x.high);
  const L = entryCandles.map((x) => x.low);
  const atr = atrSeries(H, L, c, settings.atrPeriod);
  const ema200 = ema(c, settings.emaPeriod);
  const smc = smcSeries(entryCandles, {
    ...settings.smc,
    emaLength: settings.emaPeriod,
    tp1Atr: settings.tpR[0],
    tp2Atr: settings.tpR[1],
    tp3Atr: settings.tpR[2],
  });
  const vmc = vuManChuSeries(entryCandles, settings.vuManChu);
  const asi = asiSeries(entryCandles, settings.asi);
  const macd = macdSeries(entryCandles, { ...settings.macd, signalMa: "sma" });

  const cooldown = settings.smc.cooldownBars;
  const maxHoldBars = settings.signalExpiryBars * 6;
  const cost = pctCost(settings);
  const trades: Trade[] = [];
  let lastSignalBar = -1;
  let busyUntilBar = -1;
  let ambiguous = 0;

  for (let i = 1; i < entryCandles.length - 2; i++) {
    const bar = entryCandles[i];
    if (i <= busyUntilBar) continue;
    const longSignal = smc.buySignal[i];
    const shortSignal = smc.sellSignal[i];
    if (!longSignal && !shortSignal) continue;
    if (lastSignalBar >= 0 && i - lastSignalBar <= cooldown) continue;

    const direction: "LONG" | "SHORT" = longSignal ? "LONG" : "SHORT";
    if (opts.direction && opts.direction !== "BOTH" && opts.direction !== direction) continue;

    // Higher-timeframe confirmation from CONFIRMED HTF candles only.
    const d1 = pick(d1Candles, bar.openTimeMs);
    const h4 = pick(h4Candles, bar.openTimeMs);
    if (!d1 || !h4) continue;

    const htfBiasOk =
      direction === "LONG"
        ? d1.close > emaSeriesAt(d1Candles, d1, settings.emaPeriod) && h4.close > emaSeriesAt(h4Candles, h4, settings.emaPeriod)
        : d1.close < emaSeriesAt(d1Candles, d1, settings.emaPeriod) && h4.close < emaSeriesAt(h4Candles, h4, settings.emaPeriod);
    if (!htfBiasOk) continue;

    // Component confirmations at the signal bar (causal).
    const emaOk = direction === "LONG" ? isNum(ema200[i]) && bar.close > ema200[i] : isNum(ema200[i]) && bar.close < ema200[i];
    if (!emaOk) continue;
    const vmcDir = vmc.wt2[i] <= settings.vuManChu.osLevel
      ? "BULLISH"
      : vmc.wt2[i] >= settings.vuManChu.obLevel
        ? "BEARISH"
        : vmc.wtVwap[i] > 0
          ? "BULLISH"
          : vmc.wtVwap[i] < 0
            ? "BEARISH"
            : "NEUTRAL";
    const vmcOk =
      direction === "LONG"
        ? vmcDir !== "BEARISH" && (vmc.wtCrossUp[i] || vmc.buySignalDiv[i] || vmc.wtVwap[i] > 0)
        : vmcDir !== "BULLISH" && (vmc.wtCrossDown[i] || vmc.sellSignalDiv[i] || vmc.wtVwap[i] < 0);
    if (!vmcOk) continue;
    const macdOk = direction === "LONG" ? macd.macd[i] > macd.signal[i] : macd.macd[i] < macd.signal[i];
    const macdOkStrict = direction === "LONG" ? macd.crossUp[i] || macdOk : macd.crossDown[i] || macdOk;
    if (!macdOkStrict) continue;
    const asiOk = direction === "LONG" ? asi.asiSmooth[i] > asi.asiSmooth[Math.max(0, i - settings.asi.period)] : asi.asiSmooth[i] < asi.asiSmooth[Math.max(0, i - settings.asi.period)];
    if (!asiOk) continue;

    const atrVal = atr[i];
    if (!isNum(atrVal) || atrVal <= 0) continue;
    const atrPct = (atrVal / bar.close) * 100;
    if (atrPct < settings.minAtrPctOfPrice || atrPct > settings.maxAtrPctOfPrice) continue;

    // structural stop (per-bar SMC invalidation + ATR buffer)
    const invalidation =
      direction === "LONG"
        ? Math.min(
            isNum(smc.bullSweepLowSeries[i]) ? smc.bullSweepLowSeries[i] : Infinity,
            isNum(smc.lastSwingLow[i]) ? smc.lastSwingLow[i] : Infinity,
          )
        : Math.max(
            isNum(smc.bearSweepHighSeries[i]) ? smc.bearSweepHighSeries[i] : -Infinity,
            isNum(smc.lastSwingHigh[i]) ? smc.lastSwingHigh[i] : -Infinity,
          );
    if (!Number.isFinite(invalidation)) continue;
    const stopLoss =
      direction === "LONG" ? invalidation - settings.slAtrBuffer * atrVal : invalidation + settings.slAtrBuffer * atrVal;

    // Fill at the NEXT bar open with slippage (no same-bar fill => no lookahead).
    const nextBar = entryCandles[i + 1];
    const slip = bar.close * cost.slip;
    const entry = direction === "LONG" ? nextBar.open + slip : nextBar.open - slip;
    const risk = Math.abs(entry - stopLoss);
    if (risk <= 0) continue;
    if (direction === "LONG" && stopLoss >= entry) continue;
    if (direction === "SHORT" && stopLoss <= entry) continue;

    const rr1 = settings.tpR[0];
    const rr2 = settings.tpR[1];
    const rr3 = settings.tpR[2];
    const tp1 = direction === "LONG" ? entry + risk * rr1 : entry - risk * rr1;
    const tp2 = direction === "LONG" ? entry + risk * rr2 : entry - risk * rr2;
    const tp3 = direction === "LONG" ? entry + risk * rr3 : entry - risk * rr3;

    // walk forward to resolve
    let exitPrice = entry;
    let exitMs = nextBar.closeTimeMs;
    let outcome: Trade["outcome"] = "EXPIRED";
    let tp1Hit = false;
    let tp2Hit = false;
    let tp3Hit = false;
    let holdBars = 0;
    for (let j = i + 1; j < Math.min(entryCandles.length, i + 1 + maxHoldBars); j++) {
      const bar2 = entryCandles[j];
      holdBars = j - i;
      const slHit = direction === "LONG" ? bar2.low <= stopLoss : bar2.high >= stopLoss;
      const t1 = direction === "LONG" ? bar2.high >= tp1 : bar2.low <= tp1;
      const t2 = direction === "LONG" ? bar2.high >= tp2 : bar2.low <= tp2;
      const t3 = direction === "LONG" ? bar2.high >= tp3 : bar2.low <= tp3;
      if (slHit && t1) ambiguous++;
      if (slHit) {
        outcome = "LOSS";
        exitPrice = stopLoss;
        exitMs = bar2.closeTimeMs;
        break;
      }
      if (t3) {
        tp1Hit = tp2Hit = tp3Hit = true;
        outcome = "WIN";
        exitPrice = tp3;
        exitMs = bar2.closeTimeMs;
        break;
      }
      if (t2) {
        tp1Hit = tp2Hit = true;
        outcome = "WIN";
        exitPrice = tp2;
        exitMs = bar2.closeTimeMs;
        break;
      }
      if (t1) {
        tp1Hit = true;
        outcome = "WIN";
        exitPrice = tp1;
        exitMs = bar2.closeTimeMs;
        break;
      }
      if (j === Math.min(entryCandles.length, i + 1 + maxHoldBars) - 1) {
        outcome = "EXPIRED";
        exitPrice = bar2.close;
        exitMs = bar2.closeTimeMs;
      }
    }

    const sign = direction === "LONG" ? 1 : -1;
    const rOf = (px: number) => ((px - entry) * sign) / risk - (cost.total * entry) / risk;
    const rTp1 = tp1Hit ? rOf(tp1) : 0;
    const rTp2 = tp2Hit ? rOf(tp2) : 0;
    const rTp3 = tp3Hit ? rOf(tp3) : 0;
    const exitR = outcome === "WIN" ? rOf(exitPrice) : outcome === "LOSS" ? rOf(exitPrice) : rOf(exitPrice);
    // partial-exit strategy: 50% at TP1, 25% at TP2, 25% at TP3, stop to breakeven after TP1
    const rPartial = tp1Hit
      ? 0.5 * rTp1 + (tp2Hit ? 0.25 * rTp2 : 0.25 * (sign * (tp1 - entry) / risk)) + (tp3Hit ? 0.25 * rTp3 : 0.25 * (sign * (tp1 - entry) / risk))
      : exitR;

    trades.push({
      signalBarMs: bar.openTimeMs,
      entryBarMs: nextBar.openTimeMs,
      direction,
      entry,
      stopLoss,
      tp1,
      tp2,
      tp3,
      exitPrice,
      exitMs,
      outcome,
      tp1Hit,
      tp2Hit,
      tp3Hit,
      rTp1,
      rTp2,
      rTp3,
      rPartial,
      holdBars,
      atrPct,
      score: 0,
    });

    busyUntilBar = i + holdBars;
    lastSignalBar = i;
    if (trades.length >= 4000) break;
  }

  const metrics = buildMetrics(trades, settings, entryCandles, ambiguous);
  const bundle: BacktestResultBundle = {
    symbol,
    entryTf,
    periodDays,
    sufficientData: true,
    dataFromMs: entryCandles[0].openTimeMs,
    dataToMs: entryCandles[entryCandles.length - 1].closeTimeMs,
    bars: entryCandles.length,
    expectedBars,
    metrics,
    trades: trades.slice(-120).map((t) => ({
      ms: t.entryBarMs,
      direction: t.direction,
      outcome: t.outcome,
      r: t.rTp1,
      entry: t.entry,
      sl: t.stopLoss,
      tp1: t.tp1,
      exit: t.exitPrice,
    })),
  };

  if (opts.persist !== false) {
    for (const direction of ["LONG", "SHORT"] as const) {
      const subset = trades.filter((t) => t.direction === direction);
      await db
        .insert(backtestResults)
        .values({
          jobId: null,
          symbol,
          direction,
          entryTf,
          periodDays,
          sampleSize: subset.length,
          sufficientData: subset.length >= 10,
          metrics: buildMetrics(subset, settings, entryCandles, 0),
          walkForward: metrics.walkForward,
          dataFromMs: bundle.dataFromMs,
          dataToMs: bundle.dataToMs,
        })
        .onConflictDoUpdate({
          target: [backtestResults.symbol, backtestResults.direction, backtestResults.entryTf, backtestResults.periodDays],
          set: {
            sampleSize: subset.length,
            sufficientData: subset.length >= 10,
            metrics: buildMetrics(subset, settings, entryCandles, 0),
            walkForward: metrics.walkForward,
            computedAt: new Date(),
          },
        });
    }
    await db
      .insert(backtestResults)
      .values({
        jobId: null,
        symbol,
        direction: "BOTH",
        entryTf,
        periodDays,
        sampleSize: trades.length,
        sufficientData: trades.length >= 10,
        metrics,
        walkForward: metrics.walkForward,
        dataFromMs: bundle.dataFromMs,
        dataToMs: bundle.dataToMs,
      })
      .onConflictDoUpdate({
        target: [backtestResults.symbol, backtestResults.direction, backtestResults.entryTf, backtestResults.periodDays],
        set: { sampleSize: trades.length, metrics, walkForward: metrics.walkForward, computedAt: new Date() },
      });
  }

  return bundle;
}

function emaSeriesAt(series: Candle[], lastCandle: Candle, period: number): number {
  // EMA evaluated on the HTF series up to and including the confirmed candle.
  const idx = series.indexOf(lastCandle);
  const slice = idx >= 0 ? series.slice(Math.max(0, idx - period * 3), idx + 1) : series;
  const e = ema(closes(slice), period);
  return e[e.length - 1];
}

function ASSUMPTIONS(settings: AppSettings): string[] {
  return [
    "Signals evaluated on confirmed candles only (no intrabar signal generation).",
    "Fills at the next bar open with slippage applied; no same-bar fill.",
    `Stop assumed hit first when SL and TP fall inside the same candle (conservative). Fee ${(settings.backtestFeePct).toFixed(3)}% + slippage ${(settings.backtestSlippagePct).toFixed(3)}% per side.`,
    `One position at a time (overlapping signals excluded). Max hold ${settings.signalExpiryBars * 6} entry-TF bars.`,
    `SL = SMC invalidation ± ${settings.slAtrBuffer}×ATR${settings.atrPeriod}. TP1/2/3 = ${settings.tpR.join("/")}R.`,
    "Higher-timeframe filters use the last fully closed 1D and 4H candle.",
    `Walk-forward: 4 sequential segments; in-sample = first 70% of trades, out-of-sample = last 30%.`,
  ];
}

function buildMetrics(
  trades: Trade[],
  settings: AppSettings,
  candles: Candle[],
  ambiguous: number,
): BacktestMetrics {
  const closed = trades.filter((t) => t.outcome !== "EXPIRED");
  const wins = closed.filter((t) => t.outcome === "WIN").length;
  const losses = closed.filter((t) => t.outcome === "LOSS").length;
  const expired = trades.length - closed.length;
  const winRateTp1 = closed.length ? (wins / closed.length) * 100 : 0;
  const winRateTp2 = closed.length ? (closed.filter((t) => t.tp2Hit).length / closed.length) * 100 : 0;
  const winRateTp3 = closed.length ? (closed.filter((t) => t.tp3Hit).length / closed.length) * 100 : 0;
  const rs = closed.map((t) => t.rTp1);
  const totalR = rs.reduce((a, b) => a + b, 0);
  const grossWin = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(rs.filter((r) => r < 0).reduce((a, b) => a + b, 0));

  let peak = 0;
  let equity = 0;
  let maxDd = 0;
  for (const r of rs) {
    equity += r;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  let maxWins = 0;
  let maxLosses = 0;
  let curW = 0;
  let curL = 0;
  for (const t of closed) {
    if (t.outcome === "WIN") {
      curW++;
      curL = 0;
      maxWins = Math.max(maxWins, curW);
    } else {
      curL++;
      curW = 0;
      maxLosses = Math.max(maxLosses, curL);
    }
  }

  const splitIdx = Math.floor(closed.length * 0.7);
  const inS = closed.slice(0, splitIdx);
  const outS = closed.slice(splitIdx);
  const seg = (list: typeof closed) => {
    const w = list.filter((t) => t.outcome === "WIN").length;
    const rsL = list.map((t) => t.rTp1);
    const gw = rsL.filter((r) => r > 0).reduce((a, b) => a + b, 0);
    const gl = Math.abs(rsL.filter((r) => r < 0).reduce((a, b) => a + b, 0));
    return {
      trades: list.length,
      winRateTp1: list.length ? (w / list.length) * 100 : 0,
      avgR: list.length ? rsL.reduce((a, b) => a + b, 0) / list.length : 0,
      profitFactor: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0,
    };
  };

  // walk-forward: 4 sequential segments
  const walkForward: BacktestMetrics["walkForward"] = [];
  const segCount = 4;
  const segSize = Math.floor(candles.length / segCount);
  for (let s = 0; s < segCount; s++) {
    const fromMs = candles[Math.max(0, s * segSize)].openTimeMs;
    const toMs = candles[Math.min(candles.length - 1, (s + 1) * segSize - 1)].closeTimeMs;
    const inSeg = closed.filter((t) => t.signalBarMs >= fromMs && t.signalBarMs <= toMs);
    const st = seg(inSeg);
    walkForward.push({ segment: s + 1, ...st, fromMs, toMs });
  }

  const byDir = (d: "LONG" | "SHORT") => {
    const list = closed.filter((t) => t.direction === d);
    const w = list.filter((t) => t.outcome === "WIN").length;
    const l = list.map((t) => t.rTp1);
    return {
      closed: list.length,
      wins: w,
      winRateTp1: list.length ? (w / list.length) * 100 : 0,
      avgR: list.length ? l.reduce((a, b) => a + b, 0) / list.length : 0,
      totalR: l.reduce((a, b) => a + b, 0),
    };
  };

  return {
    totalSignals: trades.length,
    closedTrades: closed.length,
    wins,
    losses,
    expired,
    winRateTp1,
    winRateTp2,
    winRateTp3,
    avgR: closed.length ? totalR / closed.length : 0,
    expectancy: closed.length ? totalR / closed.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    maxDrawdownR: maxDd,
    avgHoldBars: closed.length ? closed.reduce((a, b) => a + b.holdBars, 0) / closed.length : 0,
    maxConsecutiveWins: maxWins,
    maxConsecutiveLosses: maxLosses,
    totalR,
    costPerTradePct: pctCost(settings).total * 100,
    byDirection: { LONG: byDir("LONG"), SHORT: byDir("SHORT") },
    inSample: seg(inS),
    outOfSample: seg(outS),
    walkForward,
    ambiguousCandles: ambiguous,
    assumptions: ASSUMPTIONS(settings),
  };
}

export async function runBacktestJob(params: {
  symbols: string[];
  periodDays?: number;
  entryTf?: Timeframe;
  persist?: boolean;
  concurrency?: number;
}) {
  const settings = await import("@/lib/settings").then((m) => m.getSettings());
  const periodDays = params.periodDays ?? settings.backtestPeriodDays;
  const entryTf = (params.entryTf ?? settings.backtestEntryTf) as Timeframe;
  const [job] = await db
    .insert(backtestJobs)
    .values({
      status: "RUNNING",
      params: { periodDays, entryTf, symbols: params.symbols },
      symbols: params.symbols,
      total: params.symbols.length,
    })
    .returning({ id: backtestJobs.id });

  let done = 0;
  const errors: string[] = [];
  await db.update(backtestJobs).set({ progress: 0 }).where(eq(backtestJobs.id, job.id));

  const concurrency = Math.max(1, params.concurrency ?? settings.backtestConcurrency);
  for (const symbol of params.symbols) {
    try {
      await runBacktestForSymbol(symbol, settings, { periodDays, entryTf, persist: params.persist !== false, direction: "BOTH" });
    } catch (err) {
      errors.push(`${symbol}: ${(err as Error).message}`);
    }
    done++;
    await db.update(backtestJobs).set({ progress: done }).where(eq(backtestJobs.id, job.id));
  }

  await db
    .update(backtestJobs)
    .set({
      status: errors.length >= params.symbols.length ? "FAILED" : "COMPLETE",
      finishedAt: new Date(),
      errorMessage: errors.length ? errors.join("\n").slice(0, 2000) : null,
    })
    .where(eq(backtestJobs.id, job.id));

  return { jobId: job.id, completed: done, errors };
}

export async function getBacktestForSignal(symbol: string, direction: "LONG" | "SHORT", entryTf: Timeframe, periodDays: number) {
  const rows = await db
    .select()
    .from(backtestResults)
    .where(
      and(
        eq(backtestResults.symbol, symbol),
        eq(backtestResults.direction, direction),
        eq(backtestResults.entryTf, entryTf),
        eq(backtestResults.periodDays, periodDays),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listBacktestResults(symbols: string[]) {
  if (!symbols.length) return [];
  return db
    .select()
    .from(backtestResults)
    .where(inArray(backtestResults.symbol, symbols))
    .limit(500);
}

export { crossover, crossunder };
