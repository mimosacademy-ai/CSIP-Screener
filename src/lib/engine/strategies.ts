/**
 * The register of strategies. The rule of each is in engine/opportunity.ts (DETECT); this says what it assumes, where it
 * is valid and what would prove it wrong. All of them share one risk model and one way of leaving a trade, so that a
 * difference between two results is a difference between two entries. Raise `version` when the rule itself changes.
 */
import { LAB_ONLY, OPPORTUNITY_STRATEGIES, type OpportunityStrategy, SIGNAL_TIMEFRAMES } from "@/lib/config";
import type { MarketRegime } from "@/lib/intel/regime";
import { AXES, type AxisKey, type Family, familyOf } from "@/lib/lab/space";

export type StrategyCard = {
  /** The kind of strategy in the words traders use. */
  model: string;
  description: string; assumes: string; entry: string; invalid: string;
  /** Regimes it was written for. It may still start elsewhere: results by regime decide, not this list. */
  suits: MarketRegime[]; avoids: MarketRegime[];
  /** Values the lab may try for it, beside the shared ones. */
  axes: AxisKey[]; version: number;
};
const TREND: MarketRegime[] = ["STRONG_BULL", "WEAK_BULL", "STRONG_BEAR", "WEAK_BEAR"];
const FLAT: MarketRegime[] = ["RANGING", "LOW_VOLATILITY"];

const CARDS: Record<OpportunityStrategy, StrategyCard> = {
  TREND: { model: "Structure breakout", description: "Price breaks the last swing in the direction the structure already has.", assumes: "A trend that makes a new swing goes on more often than it turns.", entry: "Break of structure on a closed candle, without a change of character.", invalid: "Price closes beyond the last opposite swing, or changes character before the entry.", suits: TREND, avoids: FLAT, axes: ["swing", "body"], version: 1 },
  BREAKOUT: { model: "Momentum breakout", description: "Price closes beyond the range of the last candles on high volume.", assumes: "A range that is left on volume is left for a while.", entry: "First close beyond the range of 20 candles with volume above its usual level.", invalid: "Price closes back inside the range before the entry.", suits: ["STRONG_BULL", "STRONG_BEAR", "HIGH_VOLATILITY"], avoids: ["LOW_VOLATILITY"], axes: ["breakoutBars", "breakoutVolume"], version: 1 },
  PULLBACK: { model: "Multi-timeframe trend continuation", description: "In a trend price dips to the fast EMA and closes back beyond it.", assumes: "A dip inside a trend is bought, a rise inside a downtrend is sold.", entry: "EMA 20 beyond 50, price beyond 200, close back beyond EMA 20 after the dip.", invalid: "The dip goes more than half an ATR beyond EMA 50.", suits: TREND, avoids: FLAT, axes: ["emaFast", "emaMid", "emaSlow", "needHtf"], version: 1 },
  EARLY_REVERSAL: { model: "WaveTrend reversal", description: "WaveTrend turns from an extreme, with or without a divergence.", assumes: "Momentum that is stretched falls back before price does.", entry: "Buy or sell signal of VuManChu Cipher B on a closed candle.", invalid: "A change of character against it before the entry.", suits: [...FLAT, "WEAK_BULL", "WEAK_BEAR"], avoids: ["STRONG_BULL", "STRONG_BEAR"], axes: ["wtChannel", "wtAverage"], version: 1 },
  STRUCTURE_SHIFT: { model: "Change of character", description: "Price breaks the last swing against the direction the structure had.", assumes: "The first break against a trend is often the start of another one.", entry: "Change of character on a closed candle.", invalid: "The structure turns back before the entry.", suits: ["WEAK_BULL", "WEAK_BEAR", "RANGING"], avoids: ["LOW_VOLATILITY"], axes: ["swing", "body"], version: 1 },
  EMA_TREND: { model: "EMA trend following", description: "EMA 20 crosses EMA 50 on the side of EMA 200.", assumes: "Averages that fall into order show a trend early enough to follow.", entry: "Cross of EMA 20 and EMA 50 with price beyond EMA 200.", invalid: "A change of character against it before the entry.", suits: TREND, avoids: FLAT, axes: ["emaFast", "emaMid", "emaSlow"], version: 1 },
  MACD_SHIFT: { model: "MACD momentum continuation", description: "The MACD histogram changes sign on the far side of zero, with WaveTrend agreeing.", assumes: "The end of a move against the direction starts the next move along it.", entry: "Histogram crosses zero while the MACD line is still beyond it.", invalid: "A change of character against it before the entry.", suits: TREND, avoids: ["LOW_VOLATILITY"], axes: ["macdFast", "macdSlow"], version: 1 },
  RSI_RECOVERY: { model: "RSI mean reversion", description: "RSI comes back from oversold or overbought.", assumes: "Price that went too far too fast returns part of the way.", entry: "RSI crosses back over its level on a closed candle.", invalid: "A change of character against it before the entry.", suits: FLAT, avoids: ["STRONG_BULL", "STRONG_BEAR"], axes: ["rsi", "rsiLow"], version: 1 },
  SR_REACTION: { model: "Liquidity sweep reversal", description: "Price takes the stops beyond a swing and closes back inside.", assumes: "Orders beyond a swing are used up by the sweep, and price turns.", entry: "Sweep of the last swing with a close back inside it.", invalid: "Price trades beyond the extreme of the sweep.", suits: [...FLAT, "WEAK_BULL", "WEAK_BEAR"], avoids: ["STRONG_BULL", "STRONG_BEAR"], axes: ["swing", "stopLookback"], version: 1 },
  VOLATILITY: { model: "Volatility expansion", description: "A quiet market leaves its Bollinger Bands on a large candle.", assumes: "Quiet and wild periods follow each other, and the first large candle shows the way.", entry: "Close beyond the band, range of 1.5 ATR, after the narrowest fifth of the last 100 candles.", invalid: "A change of character against it before the entry.", suits: ["LOW_VOLATILITY", "RANGING"], avoids: ["HIGH_VOLATILITY"], axes: ["atrPeriod"], version: 1 },
  RETEST: { model: "Breakout and retest", description: "A broken level is tested from the other side and holds.", assumes: "What stopped price before holds it afterwards.", entry: "Price returns to the broken level within 12 candles and turns away from it.", invalid: "A close more than half an ATR behind the level.", suits: TREND, avoids: FLAT, axes: ["breakoutBars", "breakoutVolume"], version: 1 },
  RANGE_FADE: { model: "Bollinger mean reversion", description: "Price closes back inside the band it had left, in a market without a slope.", assumes: "Without a trend price returns to its middle.", entry: "Close back inside the band while EMA 50 moves less than half an ATR in ten candles.", invalid: "A change of character against it before the entry.", suits: FLAT, avoids: [...TREND, "HIGH_VOLATILITY"], axes: ["atrPeriod"], version: 1 },
  RSI_DIVERGENCE: { model: "RSI divergence", description: "Price makes a further extreme and RSI does not.", assumes: "A move that loses strength is near its end.", entry: "Second turn confirmed by two candles, RSI at least 3 points better than at the first, which was beyond 35.", invalid: "Price trades beyond the second extreme.", suits: [...FLAT, "WEAK_BULL", "WEAK_BEAR"], avoids: ["STRONG_BULL", "STRONG_BEAR"], axes: ["rsi"], version: 1 },
  FVG_RETURN: { model: "Smart money entry", description: "After a break of structure price returns to the gap it left and turns.", assumes: "Orders that were not filled in the gap are still there.", entry: "First return within 20 candles into a gap of at least a quarter ATR, closing in the direction of the break.", invalid: "A close beyond the far side of the gap, or a change of character.", suits: TREND, avoids: FLAT, axes: ["swing", "body"], version: 1 },
};

/** The same for all, and said once. */
export const SHARED_RULES = {
  timeframes: SIGNAL_TIMEFRAMES,
  exit: "Half is closed at the first target and the stop follows the best price from there. A trade that runs too long is closed at the market.",
  risk: "The stop is beyond the last extreme, never nearer than the least distance in ATR and never so near that costs take more than their share. A stop that would be too far refuses the signal.",
  judged: "Average result after costs with its range, profit factor, deepest fall, results by regime, and whether it stays ahead on data that did not choose it. Under 100 trades nothing is concluded.",
} as const;

export type StrategyEntry = StrategyCard & { id: OpportunityStrategy; label: string; family: Family | null; status: "RUNNING" | "OFF" | "LAB_ONLY"; ranges: Array<{ label: string; values: readonly number[] }> };
/** `on` is what the settings let start a signal. */
export const strategyRegister = (on: Record<OpportunityStrategy, boolean>): StrategyEntry[] => OPPORTUNITY_STRATEGIES.map((id) => {
  const c = CARDS[id];
  return { ...c, id, label: `${id}/${c.version}`, family: familyOf(id), status: on[id] ? "RUNNING" : LAB_ONLY.includes(id) ? "LAB_ONLY" : "OFF", ranges: c.axes.map((a) => ({ label: AXES[a].label, values: AXES[a].values })) };
});
/** Name and version of the rule that started a signal. */
export const strategyLabel = (id: string): string => (id in CARDS ? `${id}/${CARDS[id as OpportunityStrategy].version}` : id);
