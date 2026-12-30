/**
 * Multi-timeframe analysis: 1D direction, 4H structure, 1H validation, 15M entry,
 * 5M precision. Higher-timeframe candles are only used when CONFIRMED
 * (closeTimeMs <= now), so an incomplete HTF bar can never produce a signal.
 */
import { TF_LABEL, type Direction, type Timeframe } from "@/lib/config";
import { getCandles } from "./candles";
import type { LegState } from "./confluence";
import type { AppSettings } from "@/lib/config";
import { frameOf, type FrameAnalysis } from "./frame";

export type { FrameAnalysis };

export type MtfMatrixRow = {
  tf: Timeframe;
  label: string;
  direction: "BULLISH" | "BEARISH" | "NEUTRAL" | "NO_DATA";
  score: number;
  bars: number;
  closeTimeMs: number;
  openTimeMs: number;
  close: number;
  ema200: { value: number; direction: string; above: boolean; distancePct: number | null };
  smc: { marketTrend: number; lastStructure: string | null; bullSweepActive: boolean; bearSweepActive: boolean };
  vuManChu: { wt1: number; wt2: number; rsi: number; rsiMFI: number; direction: string; divergence: string | null };
  asi: { value: number; direction: string; slope: number };
  macd: { macd: number; signal: number; histogram: number; direction: string };
  atr: { value: number; pctOfPrice: number };
  stale: boolean;
  gaps: number;
};

export type MtfResult = {
  rows: MtfMatrixRow[];
  analyses: Record<string, FrameAnalysis>;
  alignment: {
    longAgreement: number; // 0..1 share of evaluated TFs that are bullish
    shortAgreement: number;
    bullishVotes: number;
    bearishVotes: number;
    neutralVotes: number;
    evaluated: number;
    criticalConflict: boolean;
    htfBias: "BULLISH" | "BEARISH" | "NEUTRAL" | "MIXED";
    summary: string;
  };
  provider: string;
  /** Where the candles of each frame came from. */
  sources: Partial<Record<Timeframe, string>>;
  /** Frames that could not be read, and why. */
  failures?: string[];
  _cached?: boolean;
};

export const EXCHANGE_CHANGED = "The exchange changed during the scan";

export async function analyzeMultiTimeframe(
  symbol: string,
  settings: AppSettings,
  opts: { refresh?: boolean; maxBars?: number } = {},
): Promise<MtfResult> {
  const tfs = settings.mtfTimeframes;
  const rows: MtfMatrixRow[] = [];
  const analyses: Record<string, FrameAnalysis> = {};
  const sources: MtfResult["sources"] = {};
  let provider = "";
  let allCached = true;
  let maxFailures = 0;
  const failures: string[] = [];

  const read = (tf: Timeframe) => getCandles(symbol, tf, settings.candlesPerTimeframe[tf], { refreshFromApi: opts.refresh, maxBars: opts.maxBars });
  // First, because the newest candles of the higher frames can be put together from it.
  const quarters = tfs.includes("15m") ? await read("15m").then((r) => ({ r }), (err: Error) => ({ err })) : null;

  for (const tf of tfs) {
    let res;
    try {
      if (tf === "15m" && quarters && "err" in quarters) throw quarters.err;
      res = tf === "15m" && quarters && "r" in quarters ? quarters.r : await read(tf);
    } catch (err) {
      failures.push(`${tf}: ${(err as Error).message}`);
      maxFailures++;
      continue;
    }
    if (provider && provider !== res.provider) throw new Error(EXCHANGE_CHANGED);
    provider = res.provider;
    sources[tf] = res.source;
    if (res.apiCalls === 0) allCached = allCached && true;
    else allCached = false;
    if (res.candles.length < 60) {
      failures.push(`${tf}: only ${res.candles.length} closed bars available`);
      continue;
    }
    let a: FrameAnalysis;
    try {
      a = frameOf(res.provider, symbol, tf, res.candles, settings);
    } catch (err) {
      failures.push(`${tf}: indicator error ${(err as Error).message}`);
      continue;
    }
    analyses[tf] = a;
    // The same five readings the strategy uses, so this summary cannot contradict it.
    const { LONG, SHORT } = a.legs;
    const agree = (l: LegState) => [l.smc.trendAgrees, l.vmc.momentum, l.macd.agrees, l.asi.agrees].filter(Boolean).length;
    const long = agree(LONG) + (LONG.ema.side > 0 ? 1 : 0);
    const short = agree(SHORT) + (SHORT.ema.side < 0 ? 1 : 0);
    const side = (l: boolean, sh: boolean) => (l ? "BULLISH" : sh ? "BEARISH" : "NEUTRAL");
    rows.push({
      tf,
      label: TF_LABEL[tf],
      direction: long > short ? "BULLISH" : short > long ? "BEARISH" : "NEUTRAL",
      score: Math.round((Math.max(long, short) / 5) * 100),
      bars: a.bars,
      openTimeMs: a.openTimeMs,
      closeTimeMs: a.closeTimeMs,
      close: a.close,
      ema200: {
        value: a.ema200.value,
        direction: a.ema200.direction,
        above: a.ema200.above,
        distancePct: a.ema200.distancePct,
      },
      smc: {
        marketTrend: a.smc.marketTrend,
        lastStructure: a.smc.lastStructure ? `${a.smc.lastStructure.side} ${a.smc.lastStructure.kind}` : null,
        bullSweepActive: a.smc.bullSweepActive,
        bearSweepActive: a.smc.bearSweepActive,
      },
      vuManChu: {
        wt1: a.vuManChu.wt1,
        wt2: a.vuManChu.wt2,
        rsi: a.vuManChu.rsi,
        rsiMFI: a.vuManChu.rsiMFI,
        direction: side(LONG.vmc.momentum, SHORT.vmc.momentum),
        divergence: a.vuManChu.bullishDivergence
          ? "BULL"
          : a.vuManChu.bearishDivergence
            ? "BEAR"
            : null,
      },
      asi: { value: a.asi.asiSmooth, direction: side(LONG.asi.agrees, SHORT.asi.agrees), slope: a.asi.slope },
      macd: {
        macd: a.macd.macd,
        signal: a.macd.signal,
        histogram: a.macd.histogram,
        direction: side(LONG.macd.agrees, SHORT.macd.agrees),
      },
      atr: { value: a.atr.value, pctOfPrice: a.atr.pctOfPrice },
      stale: res.stale,
      gaps: res.gaps,
    });
  }

  const evaluated = rows.length;
  let bullishVotes = 0;
  let bearishVotes = 0;
  let neutralVotes = 0;
  for (const r of rows) {
    if (r.direction === "BULLISH") bullishVotes++;
    else if (r.direction === "BEARISH") bearishVotes++;
    else neutralVotes++;
  }
  const htf = rows.find((r) => r.tf === "1d");
  const h4 = rows.find((r) => r.tf === "4h");
  // 1D is the primary direction filter; when 1D and 4H disagree the bias is
  // MIXED (confidence is reduced rather than the pair being hard-banned).
  const htfBias: "BULLISH" | "BEARISH" | "NEUTRAL" | "MIXED" =
    !htf || htf.direction === "NO_DATA"
      ? (h4?.direction === "BULLISH" || h4?.direction === "BEARISH" ? h4.direction : "NEUTRAL")
      : htf.direction === h4?.direction
        ? htf.direction
        : "MIXED";

  const longAgreement = evaluated ? bullishVotes / evaluated : 0;
  const shortAgreement = evaluated ? bearishVotes / evaluated : 0;
  // A critical conflict means the two highest timeframes disagree AND a substantial
  // minority of the matrix opposes — such setups are rejected outright.
  const opposite1d4h = htf && h4 && htf.direction !== h4.direction && htf.direction !== "NO_DATA" && h4.direction !== "NEUTRAL";
  const criticalConflict = Boolean(opposite1d4h) && evaluated > 0 && Math.max(bearishVotes, bullishVotes) / evaluated >= 0.4;

  return {
    rows,
    analyses,
    alignment: {
      longAgreement,
      shortAgreement,
      bullishVotes,
      bearishVotes,
      neutralVotes,
      evaluated,
      criticalConflict,
      htfBias,
      summary: `${bullishVotes}/${evaluated} bullish, ${bearishVotes}/${evaluated} bearish, ${neutralVotes}/${evaluated} neutral (1D: ${htf?.direction ?? "NO_DATA"}, 4H: ${h4?.direction ?? "NO_DATA"})`,
    },
    provider,
    sources,
    ...(failures.length ? { failures } : {}),
    _cached: allCached && rows.length > 0,
  };
}
