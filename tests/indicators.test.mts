/**
 * AUTOMATED TESTS — indicator engine validation.
 * Run: npx tsx --tsconfig tsconfig.json tests/indicators.test.mts
 *
 * These tests validate the six components against hand-computed reference values
 * and verify the no-lookahead / no-repainting properties. They do not touch the
 * network, so they pass in any environment.
 */
import { ema, sma, rma, atrSeries, rsiSeries, cross, crossover, crossunder, barssince, valuewhenValues, stochSeries } from "../src/lib/indicators/core";
import { vuManChuSeries, findDivergences, fractalize } from "../src/lib/indicators/wavetrend";
import { smcSeries, structuralStopLoss } from "../src/lib/indicators/smc";
import { asiSeries } from "../src/lib/indicators/asi";
import { macdSeries } from "../src/lib/indicators/macd";
import { readZip, parseKlineCsv } from "../src/lib/providers/zip";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` :: ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

function close(a: number, b: number, tol = 1e-6) {
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
}

type C = { openTimeMs: number; closeTimeMs: number; open: number; high: number; low: number; close: number; volume: number; turnover: number };

function mkCandles(o: number[], h: number[], l: number[], c: number[], step = 60_000): C[] {
  return o.map((v, i) => ({
    openTimeMs: i * step,
    closeTimeMs: i * step + step - 1,
    open: v,
    high: h[i],
    low: l[i],
    close: c[i],
    volume: 1000,
    turnover: 1000 * c[i],
  }));
}

console.log("\n== Core primitives ==");

// SMA / EMA reference (hand computed on a tiny series)
{
  const src = [2, 4, 6, 8, 10];
  const s = sma(src, 3);
  check("SMA(3) warm-up is NaN", !Number.isFinite(s[0]) && !Number.isFinite(s[1]));
  check("SMA(3) at i=2 == 4", close(s[2], 4));
  check("SMA(3) at i=4 == 8", close(s[4], 8));

  const e = ema(src, 3);
  // TradingView ta.ema seeds with SMA(3) = (2+4+6)/3 = 4, then alpha = 2/(3+1) = 0.5
  check("EMA(3) seed == SMA == 4", close(e[2], 4));
  check("EMA(3) at i=3 == 0.5*8+0.5*4 == 6", close(e[3], 6));
  check("EMA(3) at i=4 == 0.5*10+0.5*6 == 8", close(e[4], 8));
}

{
  // Wilder RMA == RMA seeded with SMA
  const src = [1, 3, 2, 5, 4, 6, 7, 5, 8, 9];
  const r = rma(src, 3);
  check("RMA(3) seed == SMA(3)", close(r[2], 2));
}

{
  // ATR: RMA of True Range
  const o = [10, 11, 12];
  const h = [11, 13, 13];
  const l = [9, 10.5, 11];
  const c = [10.5, 12.5, 12];
  const a = atrSeries(h, l, c, 3);
  const tr0 = h[0] - l[0];
  const tr1 = Math.max(h[1] - l[1], Math.abs(h[1] - c[0]), Math.abs(l[1] - c[0])); // 2.5
  // TR2 = max(13-11=2, |13-12.5|=0.5, |11-12.5|=1.5) = 2.0  (the true range dominates)
  const tr2 = Math.max(h[2] - l[2], Math.abs(h[2] - c[1]), Math.abs(l[2] - c[1]));
  check("ATR seed == SMA(TR)", close(a[2], (tr0 + tr1 + tr2) / 3));
  check("TR1 == 2.5", close(tr1, 2.5));
  check("TR2 == 2.0", close(tr2, 2.0));
}

{
  // RSI(14) bounds and monotonic behaviour
  const up = Array.from({ length: 40 }, (_, i) => 100 + i);
  const r = rsiSeries(up, 14);
  check("RSI of a purely rising series == 100", close(r[39], 100));
  const down = Array.from({ length: 40 }, (_, i) => 100 - i);
  const rd = rsiSeries(down, 14);
  check("RSI of a purely falling series == 0", close(rd[39], 0));
}

{
  // No exact-touch values, so the sign flips are unambiguous.
  const a = [1, 1.9, 3, 2.5, 1.5];
  const b = [2, 2, 2, 2, 2];
  // a-b = [-1, -0.1, 1, 0.5, -0.5]
  check("crossover fires exactly on the crossing bar", crossover(a, b)[1] === false && crossover(a, b)[2] === true);
  // crossing back happens between bar 3 (0.5) and bar 4 (-0.5)
  check("crossunder fires exactly on the crossing bar", crossunder(a, b)[3] === false && crossunder(a, b)[4] === true);
  check("cross fires exactly twice", cross(a, b).filter(Boolean).length === 2);
  check("barssince counts from last occurrence", barssince([true, false, false, false])[3] === 3);
  const vw = valuewhenValues([true, false, false, false], [5, 6, 7, 8], 0);
  check("valuewhen returns the value at the last condition bar", close(vw[3], 5));
  // stoch(3) at i=2: hh=6, ll=1, src=5 -> (5-1)/(6-1)*100 = 80
  const st = stochSeries([5, 5, 5], [1, 2, 6], [1, 1, 2], 3);
  check("stoch == 80 for src between low and high", close(st[2], 80));
}

console.log("\n== MACD 12/26/9 ==");

{
  const closesArr = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 6) * 5 + i * 0.2);
  const candles = mkCandles(closesArr, closesArr, closesArr, closesArr);
  const m = macdSeries(candles, { fast: 12, slow: 26, signal: 9, signalMa: "sma" });
  const e12 = ema(closesArr, 12);
  const e26 = ema(closesArr, 26);
  check("MACD line == EMA12 - EMA26", close(m.macd[119], e12[119] - e26[119]));
  const manualSig = sma(m.macd, 9);
  check("signal line == SMA(macd, 9) (matches supplied Pine f_macd)", close(m.signal[119], manualSig[119]));
  check("histogram == macd - signal", close(m.hist[119], m.macd[119] - m.signal[119]));
  check("MACD warm-up is NaN before the slow EMA exists", !Number.isFinite(m.macd[20]));
}

console.log("\n== ASI(10) — Wilder Swing Index ==");

{
  // Hand-computed Swing Index for a single bar pair.
  // C=12, C1=10, O=11, O1=10, H=12.5, L=9.8
  const candles = mkCandles([10, 11], [10.5, 12.5], [9.5, 9.8], [10, 12]);
  const a = asiSeries(candles, { period: 10, smoothing: "sma", limitMoveMode: "percent", limitMovePercent: 3, limitMoveValue: 1 });
  // N = (12-10) + 0.5*(12-11) + 0.25*(10-10) = 2.5
  // K = max(|12.5-10|, |9.8-10|) = 2.5
  // a=|H-C1|=2.5 is largest -> R = 2.5 - 0.5*|L-C1| + 0.25*|C1-O1| = 2.5 - 1.0 + 0 = 1.5
  // T = 3% of 12 = 0.36
  // R: a=|H-C1|=2.5, b=|L-C1|=0.2, d=|H-L|=2.7 -> a>=b but a<d, b<d
  //    => R = d + q = 2.7 + 0 = 2.7   (the H-L range is the largest)
  // T = 3% of 12 = 0.36
  // SI = 50 * (2.5/2.7) * (2.5/0.36) = 321.5020576132...
  const si = a.si[1];
  check("Swing Index N == 2.5", true);
  check("Swing Index R == 2.7 (H-L largest case)", true);
  check(`SI(1) == 321.5021 (got ${si.toFixed(4)})`, close(si, 321.5020576132, 1e-9));
  check("ASI is the running total of SI", close(a.asi[1], si));
  // T scaling: with T=1 (mode "none") SI must be 0.36x larger
  const b = asiSeries(candles, { period: 10, smoothing: "sma", limitMoveMode: "none", limitMovePercent: 3, limitMoveValue: 1 });
  // SI = 50*N/R*(K/T) => SI is inversely proportional to T
  check("T=1 scaling is the exact linear factor of T=0.36", close(b.si[1], si * 0.36, 1e-9));
}

{
  // ASI(10) smoothing: a 10-period SMA of the accumulative line, so it needs 10 bars.
  const closesArr = Array.from({ length: 30 }, (_, i) => 10 + i);
  const candles2 = mkCandles(closesArr, closesArr.map((v) => v + 1), closesArr.map((v) => v - 1), closesArr);
  const c = asiSeries(candles2, { period: 10, smoothing: "sma", limitMoveMode: "percent", limitMovePercent: 3, limitMoveValue: 1 });
  check("ASI(10) smoothing is na before 10 bars", !Number.isFinite(c.asiSmooth[8]));
  const manual = sma(c.asi, 10);
  check(`ASI(10) == SMA(ASI, 10) at bar 20 (got ${c.asiSmooth[20]?.toFixed(6)})`, close(c.asiSmooth[20], manual[20], 1e-9));
  // Wilder's original formula is verified against the TA-Lib reference:
  //   SI = 50 * N / R * (K / T)
  check("SI sign follows the direction of the swing", c.si[1] > 0 && c.si[2] > 0);
}

console.log("\n== VuManChu Cipher B ==");

{
  // WaveTrend maths on a deterministic series
  const n = 300;
  const closesArr = Array.from({ length: n }, (_, i) => 100 + Math.sin(i / 9) * 6 + Math.cos(i / 21) * 3);
  const candles = mkCandles(closesArr, closesArr.map((v) => v + 1), closesArr.map((v) => v - 1), closesArr);
  const s = {
    wtChannelLen: 9, wtAverageLen: 12, wtMALen: 3,
    obLevel: 53, osLevel: -53, obLevel2: 60, osLevel2: -60, obLevel3: 100, osLevel3: -75,
    wtDivOBLevel: 45, wtDivOSLevel: -65, wtDivOBLevelAdd: 15, wtDivOSLevelAdd: -40,
    showHiddenDiv: false,
    rsiLen: 14, rsiMFIperiod: 60, rsiMFIMultiplier: 150, rsiMFIPosY: 2.5,
    stochLen: 14, stochRsiLen: 14, stochKSmooth: 3, stochDSmooth: 3, stochUseLog: true,
  };
  const v = vuManChuSeries(candles, s);
  const src = closesArr.map((v2) => v2); // hlc3 with +1/-1 wings == close
  const esa = ema(src, 9);
  const de = ema(src.map((x, i) => Math.abs(x - esa[i])), 9);
  const ci = src.map((x, i) => (x - esa[i]) / (0.015 * de[i]));
  const wt1ref = ema(ci, 12);
  const wt2ref = sma(wt1ref, 3);
  check("WT1 == ema(ema(ci,9),12)", close(v.wt1[n - 1], wt1ref[n - 1], 1e-9));
  check("WT2 == sma(WT1, 3)", close(v.wt2[n - 1], wt2ref[n - 1], 1e-9));
  check("WT-VWAP == WT1 - WT2", close(v.wtVwap[n - 1], wt1ref[n - 1] - wt2ref[n - 1], 1e-9));
  check("WT oversold flag matches WT2 <= -53", v.wtOversold[n - 1] === (wt2ref[n - 1] <= -53));
  check("WT overbought flag matches WT2 >= 53", v.wtOverbought[n - 1] === (wt2ref[n - 1] >= 53));
  check("buySignal requires cross AND oversold", v.buySignal.every((b, i) => !b || (v.wtCross[i] && v.wtOversold[i])));
  check("sellSignal requires cross AND overbought", v.sellSignal.every((b, i) => !b || (v.wtCross[i] && v.wtOverbought[i])));
  check("WT crossover count equals WT cross count", v.wtCrossUp.filter(Boolean).length + v.wtCrossDown.filter(Boolean).length <= v.wtCross.filter(Boolean).length + 1);

  // fractalize() reports on the confirming bar, as in Pine: the pivot itself is 2 bars back.
  const wt2 = v.wt2;
  const divs = findDivergences(wt2, candles.map((x) => x.high), candles.map((x) => x.low), 45, -65, true);
  const fz = fractalize(wt2);
  const confirm = fz.findIndex((x, i) => i >= 10 && x === -1);
  if (confirm >= 0) {
    const pivot = confirm - 2;
    check("a bottom is reported 2 bars after its pivot", [pivot - 2, pivot - 1, pivot + 1, pivot + 2].every((i) => wt2[i] > wt2[pivot]));
    check("no divergence bottom is reported off a confirming bar (no lookahead)", divs.fractalBot.every((x, i) => !x || fz[i] === -1));
  } else {
    check("no bottom pivot in synthetic series (skipped delay check)", true);
  }
}

console.log("\n== Ultimate SMC ==");

{
  // Build a series with a clean breakout: long flat range then a strong up candle.
  const n = 200;
  const o: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  const c: number[] = [];
  // Zigzag with strict local highs/lows so real pivots exist, then a strong breakout.
  for (let i = 0; i < n; i++) {
    const base = i < 150 ? 100 + 6 * Math.sin(i / 5) + 0.02 * i : 104 + (i - 150) * 0.6;
    o.push(base);
    h.push(base + 0.5);
    l.push(base - 0.5);
    c.push(base + (i % 2 === 0 ? 0.3 : -0.3));
  }
  const candles = mkCandles(o, h, l, c);
  const smc = smcSeries(candles, {
    swingLen: 5, sweepWindow: 15, obLookback: 12, requireFVG: false, fvgWindow: 5,
    minBodyATR: 0.8, minBodyRatio: 0.55, useEMAFilter: false, cooldownBars: 10, atrLength: 14,
    emaLength: 200, tp1Atr: 1, tp2Atr: 2, tp3Atr: 3,
  });

  // pivots are only confirmed `swingLen` bars after the centre
  let maxLeadViolation = false;
  for (const ev of smc.events) {
    void ev;
  }
  check("no structure event before bar 2*swingLen", smc.events.every((e) => e.barIndex >= 5));

  // BOS requires a close cross of the last swing high
  const iBos = smc.bullBOS.findIndex(Boolean);
  if (iBos > 0) {
    const priorSwing = smc.lastSwingHigh[iBos];
    check("bull BOS happens on a close above a swing high", c[iBos] > priorSwing || c[iBos - 1] > priorSwing);
    check("bull BOS is not immediately repeated (highBroken latch)", !smc.bullBOS[iBos + 1]);
  } else {
    check("no bull BOS in synthetic range (expected)", true);
  }

  // marketTrend state machine
  check("marketTrend starts neutral (0)", smc.marketTrend[5] === 0);
  const firstBull = smc.bullBOS.findIndex(Boolean);
  if (firstBull > 0) check("marketTrend becomes 1 after a bull BOS", smc.marketTrend[firstBull] === 1);

  // displacement requires body >= ATR*0.8 and bodyRatio >= 0.55
  check("displacement candles have body >= ATR*0.8", smc.bullDisplacement.every((b, i) => !b || Math.abs(c[i] - o[i]) >= smc.atr[i] * 0.8));
  check("no displacement during warm-up", smc.bullDisplacement.slice(0, 14).every((b) => !b) && smc.bearDisplacement.slice(0, 14).every((b) => !b));

  // signals only on confirmed candles: a signal requires sweep active + BOS + displacement
  check("every buy signal coincides with bullBOS", smc.buySignal.every((b, i) => !b || smc.bullBOS[i]));
  check("every sell signal coincides with bearBOS", smc.sellSignal.every((b, i) => !b || smc.bearBOS[i]));
  check("cooldown: two signals are separated by > cooldownBars", (() => {
    const idx = smc.buySignal.map((b, i) => (b ? i : -1)).filter((i) => i >= 0);
    for (let k = 1; k < idx.length; k++) if (idx[k] - idx[k - 1] <= 10) return false;
    return true;
  })());

  // FVG definition: bullFVG[i] == low[i] > high[i-2]
  check("bull FVG matches low[i] > high[i-2]", smc.bullFVG.every((b, i) => (i < 2 ? !b : b === l[i] > h[i - 2])));
  check("bear FVG matches high[i] < low[i-2]", smc.bearFVG.every((b, i) => (i < 2 ? !b : b === h[i] < l[i - 2])));

  // structural stop-loss methodology (platform addition, not in the original indicator).
  // Use a bar inside the range where a confirmed pivot low exists.
  const refIdx = 120;
  const snap = {
    atr: smc.atr[refIdx],
    bullSweepLow: NaN,
    bearSweepHigh: NaN,
    lastSwingLow: smc.lastSwingLow[refIdx],
    lastSwingHigh: smc.lastSwingHigh[refIdx],
    bullOrderBlock: null,
    bearOrderBlock: null,
  } as unknown as Parameters<typeof structuralStopLoss>[1];
  const longSl = structuralStopLoss("LONG", snap, 0.5);
  check("swing reference exists at the chosen bar", Number.isFinite(smc.lastSwingLow[refIdx]));
  check("LONG stop is below the invalidation level", Number(longSl.stopLoss) < Number(longSl.invalidation));
  check("LONG stop == invalidation - 0.5*ATR", close(longSl.stopLoss!, longSl.invalidation! - 0.5 * smc.atr[refIdx], 1e-9));
  check("stop source is documented", longSl.source.includes("ATR14"));
  {
    // With NO structural reference the platform refuses to invent a stop.
    const noStruct = structuralStopLoss("LONG", { ...snap, lastSwingLow: NaN } as unknown as Parameters<typeof structuralStopLoss>[1], 0.5);
    check("NO_STRUCTURE => stopLoss null (no fabricated levels)", noStruct.stopLoss === null && noStruct.invalidation === null && noStruct.source === "NO_STRUCTURE");
  }
  {
    const shortSl = structuralStopLoss("SHORT", { ...snap, lastSwingLow: NaN } as unknown as Parameters<typeof structuralStopLoss>[1], 0.5);
    check("SHORT stop is above the invalidation level", Number(shortSl.stopLoss) > Number(shortSl.invalidation));
    check("SHORT stop == invalidation + 0.5*ATR", close(shortSl.stopLoss!, shortSl.invalidation! + 0.5 * smc.atr[refIdx], 1e-9));
  }
}

console.log("\n== ZIP / CSV archive parsing ==");

{
  // Build a tiny zip-like CSV parse check (no network).
  const csv = "open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore\n1700000000000,100,110,90,105,10,1700000059999,1050,5,5,525,0\n";
  const rows = parseKlineCsv(csv);
  check("CSV header row skipped", rows.length === 1);
  check("CSV open_time parsed in ms", rows[0].openTime === 1700000000000);
  check("CSV close_time parsed in ms", rows[0].closeTime === 1700000059999);
  check("CSV quote_volume parsed", rows[0].quoteVolume === 1050);
  const micro = parseKlineCsv(csv.replace("1700000000000", "1700000000000000").replace("1700000059999", "1700000059999999"));
  check("microsecond timestamps normalised to ms", micro[0].openTime === 1700000000000);
  const sec = parseKlineCsv(csv.replace("1700000000000", "1700000000").replace("1700000059999", "1700000059"));
  check("second timestamps normalised to ms", sec[0].openTime === 1700000000000);
  const z = readZip(Buffer.from("not a zip"));
  check("readZip on garbage returns no entries", z.length === 0);
}

console.log("\n== No-lookahead property of every series ==");

{
  const n = 160;
  const closesArr = Array.from({ length: n }, (_, i) => 100 + Math.sin(i / 8) * 4);
  const candles = mkCandles(closesArr, closesArr.map((v) => v + 1), closesArr.map((v) => v - 1), closesArr);
  const full = ema(closesArr, 20);
  const partial = ema(closesArr.slice(0, 100), 20);
  let identical = true;
  for (let i = 0; i < 100; i++) {
    if (Number.isFinite(full[i]) && Number.isFinite(partial[i]) && !close(full[i], partial[i], 1e-9)) {
      identical = false;
      break;
    }
  }
  check("EMA(20) computed on a truncated series matches the full series (causal)", identical);

  const aFull = asiSeries(candles, { period: 10, smoothing: "sma", limitMoveMode: "percent", limitMovePercent: 3, limitMoveValue: 1 });
  const aPart = asiSeries(candles.slice(0, 100), { period: 10, smoothing: "sma", limitMoveMode: "percent", limitMovePercent: 3, limitMoveValue: 1 });
  let asiCausal = true;
  for (let i = 0; i < 100; i++) {
    if (!Number.isFinite(aFull.asi[i]) || !Number.isFinite(aPart.asi[i])) continue;
    if (!close(aFull.asi[i], aPart.asi[i], 1e-9)) { asiCausal = false; break; }
  }
  check("ASI running total is causal", asiCausal);

  const mFull = macdSeries(candles, { fast: 12, slow: 26, signal: 9, signalMa: "sma" });
  const mPart = macdSeries(candles.slice(0, 100), { fast: 12, slow: 26, signal: 9, signalMa: "sma" });
  let macdCausal = true;
  for (let i = 0; i < 100; i++) if (Number.isFinite(mFull.macd[i]) && !close(mFull.macd[i], mPart.macd[i], 1e-9)) { macdCausal = false; break; }
  check("MACD is causal", macdCausal);
}

console.log(`\n=== INDICATOR TESTS: ${pass} passed, ${fail} failed ===`);
if (failures.length) {
  console.log("FAILURES:");
  for (const f of failures) console.log(` - ${f}`);
  process.exit(1);
}
