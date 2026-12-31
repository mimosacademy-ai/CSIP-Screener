/** The contracts between the agents. Everything an agent reads is in a Snapshot; everything it says is an Assessment. */
import type { AppSettings, Direction, Timeframe } from "@/lib/config";
import type { Gate } from "@/lib/engine/confluence";
import type { Regime } from "@/lib/engine/regime";
import type { BtcCorrelationGuard } from "@/lib/engine/btc";
import type { ScorePart } from "@/lib/engine/score";
import type { FeatureReading } from "@/lib/indicators/features";
import type { RegimeState } from "@/lib/intel/regime";
import type { MarketFlow } from "@/lib/providers/flow";
import type { ExecutionConfig, ExecutionCostQuote } from "@/lib/engine/execution";

export const AGENTS = ["MARKET", "TECHNICAL", "SMART_MONEY", "ORDER_FLOW", "TIMEFRAMES", "RISK", "STRATEGIST", "LEARNING"] as const;
export type AgentId = (typeof AGENTS)[number];
/** The five that judge a setup on their own before the strategist compares them. */
export const ANALYSTS = ["MARKET", "TECHNICAL", "SMART_MONEY", "ORDER_FLOW", "TIMEFRAMES"] as const;
export type AnalystId = (typeof ANALYSTS)[number];

export type Stance = "LONG" | "SHORT" | "NEUTRAL" | "REJECT";
export type Decision = "APPROVED" | "WATCHLIST" | "REJECTED" | "WAIT_FOR_CONFIRMATION";

type Zone = { top: number; bottom: number } | null;

export type FrameView = {
  closeMs: number;
  close: number;
  /** +1 above EMA200, -1 below, 0 when there is not enough history. */
  emaSide: number;
  regime: Regime;
  features: FeatureReading;
  /** SMC trend: +1, -1 or 0. */
  structure: number;
  lastBreak: string | null;
  swingHigh: number | null;
  swingLow: number | null;
  bullOrderBlock: Zone;
  bearOrderBlock: Zone;
  bullGap: Zone;
  bearGap: Zone;
  /** Signed readings: positive is bullish. */
  waveTrend: number;
  moneyFlow: number;
  divergence: "BULLISH" | "BEARISH" | null;
  macdHistogram: number;
  asiAboveAverage: number;
};

export type MarketView = { regime4h: Regime; regime1h: Regime; side4h: number; side1h: number; atrRank1h: number | null } | null;

export type Snapshot = {
  id: string;
  takenAtMs: number;
  exchange: string;
  instrument: "USDT_PERPETUAL";
  symbol: string;
  tf: Timeframe;
  direction: Direction;
  strategyVersion: string;
  candleCloseMs: number;
  price: { last: number | null; exchange: string | null; ageMs: number | null };
  setup: {
    score: number;
    rating: string;
    parts: ScorePart[];
    missing: string[];
    gates: Gate[];
    failing: string[];
    smcAge: number | null;
    changeOfCharacter: boolean;
    fairValueGap: boolean;
    entry: number;
    zoneLow: number;
    zoneHigh: number;
    stop: number | null;
    invalidation: number | null;
    tp1: number;
    tp2: number;
    tp3: number;
    netRr: number | null;
    stopAtr: number | null;
    atrPct: number;
  };
  frames: Partial<Record<Timeframe, FrameView>>;
  market: { btc: MarketView; eth: MarketView };
  flow: MarketFlow | null;
  /** What the numbers were made with, so the decision can be repeated later. Missing in snapshots from before it was kept. */
  basis?: {
    parameters: Pick<AppSettings, "smc" | "vuManChu" | "macd" | "asi" | "emaPeriod" | "atrPeriod" | "confluence" | "scoreWeights" | "minScore" | "minRiskReward">;
    exits: Pick<AppSettings, "tpR" | "trailAtr" | "maxHoldBars" | "entryExpiryCandles" | "entryToleranceAtr" | "slAtrBuffer">;
    costs: Pick<AppSettings, "feeRatePct" | "slippagePct" | "fundingReservePct"> & {
      execution?: ExecutionConfig;
      /** Exact quote used for risk sizing and live paper monitoring. */
      quote?: ExecutionCostQuote;
      /** A funding mode that cannot be reconstructed from this snapshot. */
      error?: string;
    };
    /** Exchange each timeframe's candles came from. */
    sources: Record<string, string>;
    regime: RegimeState | null;
  };
  /** Reasons this data cannot support a signal. Empty when it can. */
  problems: string[];
  /** Closed-candle BTC guard inputs and decision, when this check was run. */
  btcGuard?: BtcCorrelationGuard;
};

export type Evidence = { field: string; value: string | number | boolean | null; meaning: string; supports: Stance };

export type Assessment = {
  agent: AgentId;
  stance: Stance;
  /** How strongly the evidence points one way, 0-100. Not a win probability. */
  confidence: number;
  summary: string;
  evidence: Evidence[];
  concerns: string[];
  /** What would make it change its mind. */
  wouldChange: string[];
  /** Named results of this role, such as the regime or the alignment score. */
  output: Record<string, unknown>;
};

export type EngineInfo = { engine: "RULES" | "CLAUDE"; model: string | null; fallbackReason: string | null; durationMs: number };
export type Assessed = Assessment & EngineInfo;

export type DebateTurn = {
  round: number;
  agent: AnalystId;
  position: Stance;
  confidence: number;
  evidence: Evidence[];
  counterarguments: string[];
  wouldChange: string[];
  /** Stance before this turn, when it moved. */
  changedFrom: Stance | null;
  engine: "RULES" | "CLAUDE";
};
export type Debate = { trigger: string; rounds: number; turns: DebateTurn[]; endedBy: "RESOLVED" | "NO_CHANGE" | "ROUND_LIMIT" | "TIMEOUT"; summary: string };
