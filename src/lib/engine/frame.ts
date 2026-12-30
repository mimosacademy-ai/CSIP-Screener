/** One timeframe of one pair, read once per set of candles. Free of database and network, so it runs anywhere JavaScript does. */
import type { AppSettings, Direction, Timeframe } from "@/lib/config";
import { analyzeTimeframe, type TfAnalysis } from "@/lib/indicators";
import { counters } from "@/lib/metrics";
import { regimePath, type RegimeState } from "@/lib/intel/regime";
import type { Candle } from "@/lib/providers/types";
import { buildSeries, emaSideAt, readLeg, type LegState } from "./confluence";
import { regimeOf, type Regime } from "./regime";

/** Snapshot of one frame plus what the strategy needs from it. */
export type FrameAnalysis = TfAnalysis & { legs: Record<Direction, LegState>; emaSide: number; regime: Regime; /** The same market with a memory: confirmed over several candles. */ intel: RegimeState | null };

/** Every value of a series in 64 bits, so that a corrected candle counts as a change and not only a new one. */
export function fingerprint(candles: Candle[]): string {
  const v = new Float64Array(candles.length * 6);
  candles.forEach((c, i) => v.set([c.openTimeMs, c.open, c.high, c.low, c.close, c.volume], i * 6));
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const w of new Uint32Array(v.buffer)) {
    a = Math.imul(a ^ w, 0x01000193);
    b = Math.imul(b ^ (w + 0x6d2b79f5), 0x85ebca6b);
    b ^= b >>> 13;
  }
  return `${candles.length}:${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

const settingsKeys = new WeakMap<AppSettings, string>();
function settingsKey(s: AppSettings): string {
  const known = settingsKeys.get(s);
  if (known) return known;
  const key = JSON.stringify(s);
  settingsKeys.set(s, key);
  return key;
}

/** The last reading of each pair and timeframe. Holds one per pair, so an exchange change replaces it. */
const g = globalThis as typeof globalThis & { __frames?: Map<string, { key: string; analysis: FrameAnalysis }> };
const frames = (g.__frames ??= new Map());
/** Room for the widest list there can be on four timeframes. With fewer places than frames, every scan would push out what the next one needs. */
const MAX_FRAMES = 2_000;
export const clearFrames = () => frames.clear();

/** One reading, not kept. The preview of an unfinished candle uses it, so that it can never stand in for a closed one. */
export function analyzeFrame(candles: Candle[], tf: Timeframe, settings: AppSettings): FrameAnalysis {
  const series = buildSeries(candles, settings);
  const last = candles.length - 1;
  const snapshot = analyzeTimeframe({
    tf,
    candles,
    smc: { ...settings.smc, emaLength: settings.emaPeriod, tp1Atr: 1, tp2Atr: 2, tp3Atr: 3 },
    vuManChu: settings.vuManChu,
    asi: settings.asi,
    macd: { ...settings.macd, signalMa: "sma" },
    atrPeriod: settings.atrPeriod,
    emaPeriod: settings.emaPeriod,
    ready: series,
  });
  const legs = { LONG: readLeg(series, last, "LONG", settings), SHORT: readLeg(series, last, "SHORT", settings) };
  return { ...snapshot, legs, emaSide: emaSideAt(series, last, settings.confluence.emaWarmupBars), regime: regimeOf(legs.LONG.features), intel: regimePath(series).last };
}

/** The same candles and settings always give the same reading, so it is computed once. Callers must not change it. */
export function frameOf(provider: string, symbol: string, tf: Timeframe, candles: Candle[], settings: AppSettings): FrameAnalysis {
  const slot = `${symbol}:${tf}`;
  const key = `${provider}|${fingerprint(candles)}|${settingsKey(settings)}`;
  const known = frames.get(slot);
  if (known?.key === key) {
    counters.analysesReused++;
    return known.analysis;
  }
  const started = performance.now();
  const analysis = analyzeFrame(candles, tf, settings);
  counters.analysisMs += performance.now() - started;
  counters.analysesComputed++;
  frames.delete(slot);
  frames.set(slot, { key, analysis });
  if (frames.size > MAX_FRAMES) frames.delete(frames.keys().next().value as string);
  return analysis;
}
