/**
 * Central configuration. All values are overridable at runtime via the
 * `app_settings` table (see src/lib/settings.ts) and via environment variables.
 * No API credentials are required for the market-data layer (public endpoints).
 */

import type { Market } from "./markets";

export type Timeframe = "5m" | "15m" | "1h" | "4h" | "1d";

/** The rules as written in the code. Settings carry the version in use, which may be a tuned child of it such as "v6.2". */
export const STRATEGY_VERSION = "v6";

export const ALL_TIMEFRAMES: Timeframe[] = ["1d", "4h", "1h", "15m", "5m"];

export const TF_MS: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

export const TF_LABEL: Record<Timeframe, string> = {
  "5m": "5M",
  "15m": "15M",
  "1h": "1H",
  "4h": "4H",
  "1d": "1D",
};

/** Values of signals.status that still need monitoring. */
export const OPEN_SIGNAL_STATUSES: string[] = [
  "SETUP_DETECTED",
  "ACTIVE_SIGNAL",
  "TP1_HIT",
  "TP2_HIT",
];

export const ENTRY_TIMEFRAMES: Timeframe[] = ["5m", "15m", "1h", "4h"];

/** Complete signal/research vocabulary, retained for historical records and the research UI. */
export const SIGNAL_TIMEFRAMES = ["15m", "1h", "4h"] as const;
/** Only these timeframes may start production signals. M15 is research-only unless explicitly enabled there. */
export const PRODUCTION_SIGNAL_TIMEFRAMES = ["1h", "4h"] as const;
/** Presets and research may address every entry in the complete vocabulary. */
export const PRESET_TIMEFRAMES = SIGNAL_TIMEFRAMES;
export type SignalTimeframe = (typeof SIGNAL_TIMEFRAMES)[number];
export type ActiveSignalTimeframe = (typeof PRODUCTION_SIGNAL_TIMEFRAMES)[number];
export const isSignalTimeframe = (v: unknown): v is SignalTimeframe => (SIGNAL_TIMEFRAMES as readonly unknown[]).includes(v);
export const isActiveSignalTimeframe = (v: unknown): v is ActiveSignalTimeframe => (PRODUCTION_SIGNAL_TIMEFRAMES as readonly unknown[]).includes(v);

export type Direction = "LONG" | "SHORT";
/** What can start an opportunity. The rules are in engine/opportunity.ts. */
export const OPPORTUNITY_STRATEGIES = ["TREND", "BREAKOUT", "PULLBACK", "EARLY_REVERSAL", "STRUCTURE_SHIFT", "EMA_TREND", "MACD_SHIFT", "RSI_RECOVERY", "SR_REACTION", "VOLATILITY", "RETEST", "RANGE_FADE", "RSI_DIVERGENCE", "FVG_RETURN"] as const;
export type OpportunityStrategy = (typeof OPPORTUNITY_STRATEGIES)[number];
/** Known to the research lab only. They start nothing until a configuration that uses them is approved. */
export const LAB_ONLY: readonly OpportunityStrategy[] = ["RETEST", "RANGE_FADE", "RSI_DIVERGENCE", "FVG_RETURN"];
/** Raise to give stored settings the new defaults listed in settings.ts, once. */
export const SETTINGS_REVISION = 5;
/** Locked promotion policy: replay and the lab's shorter shadow defaults do not qualify. */
export const FORWARD_GATE_DAYS = 60;
export const FORWARD_GATE_TRADES = 100;

/** Where market data comes from, first choice first. The app moves between them by itself; see providers/registry.ts. */
export const EXCHANGES = ["BINANCE", "BYBIT", "OKX", "BITGET", "GATE", "PIONEX"] as const;

export const DEFAULT_SETTINGS = {
  revision: SETTINGS_REVISION,
  /** The most traded pairs that are followed and analysed. */
  universeSize: 150,
  minTurnover24hUsd: 1_000_000,
  /** Pairs with a wider bid-ask spread are analysed but get no signal, and no signal is approved above it. */
  maxSpreadPct: 0.08,
  /** What to scan. Tokenised shares and commodities follow other markets, so they start off. */
  markets: { crypto: true, stock: false, commodity: false } as Record<Market, boolean>,
  /** Pairs that moved further than this in 24 hours, either way, are analysed but get no signal. 0 for no limit. */
  maxMove24hPct: 30,
  /** Pairs listed more recently than this are analysed but get no signal, where the exchange gives the date. 0 for no limit. */
  minListingDays: 30,

  /** Screening engine */
  /** Primary full scan: every 5 minutes. */
  scanIntervalSeconds: 300,
  maxPairsPerScan: 150,
  scanConcurrency: 6,
  /** The list of pairs is chosen again every 15 minutes. Prices and volumes in it are read with every scan. */
  universeRefreshSeconds: 900,
  tickIntervalSeconds: 15,
  candlesPerTimeframe: {
    "1d": 499,
    "4h": 499,
    "1h": 499,
    "15m": 499,
    "5m": 499,
  } as Record<Timeframe, number>,
  maxCandleApiBars: 1000,

  /** Preferred timeframe & timeframes used for the MTF matrix */
  preferredTimeframe: "1h" as Timeframe,
  /** 5M is an optional precision-entry view; it is not required for signal detection. */
  mtfTimeframes: ["1d", "4h", "1h", "15m"] as Timeframe[],
  recommendedTfCandidates: ["1h", "4h"] as Timeframe[],

  /** EMA 200 */
  emaPeriod: 200,
  emaTimeframes: ["1d", "4h", "1h", "15m"] as Timeframe[],

  /**
   * ASI(10). `period` is the smoothing/lookback applied to the accumulative line.
   * Crypto has no limit move, so Wilder's T constant is configurable:
   *  "percent" -> T = limitMovePercent/100 * close (default 3%)
   *  "fixed"   -> T = limitMoveValue (price units, TA-Lib default 3)
   *  "none"    -> T = 1 (unscaled; only ASI shape/sign is meaningful)
   */
  asi: {
    period: 10,
    smoothing: "sma" as "sma" | "ema" | "rolling_sum",
    limitMoveMode: "percent" as "percent" | "fixed" | "none",
    limitMovePercent: 3,
    limitMoveValue: 1,
  },

  /** MACD */
  macd: { fast: 12, slow: 26, signal: 9 },

  /** ATR */
  atrPeriod: 14,

  /** Periods of the plain indicators in indicators/features.ts. */
  featurePeriods: { emaFast: 20, emaMid: 50, emaSlow: 200, rsi: 14 },

  /** Ultimate SMC Targets PRO parameters (mirrored from the Pine inputs) */
  smc: {
    swingLen: 5,
    sweepWindow: 15,
    obLookback: 12,
    requireFVG: false,
    fvgWindow: 5,
    minBodyATR: 0.8,
    minBodyRatio: 0.55,
    useEMAFilter: false,
    cooldownBars: 10,
    atrLength: 14,
  },

  /** VuManChu Cipher B Divergences parameters (mirrored from the Pine inputs) */
  vuManChu: {
    wtChannelLen: 9,
    wtAverageLen: 12,
    wtMALen: 3,
    obLevel: 53,
    osLevel: -53,
    obLevel2: 60,
    osLevel2: -60,
    obLevel3: 100,
    osLevel3: -75,
    wtDivOBLevel: 45,
    wtDivOSLevel: -65,
    wtDivOBLevelAdd: 15,
    wtDivOSLevelAdd: -40,
    showHiddenDiv: false,
    rsiLen: 14,
    rsiMFIperiod: 60,
    rsiMFIMultiplier: 150,
    rsiMFIPosY: 2.5,
    stochLen: 14,
    stochRsiLen: 14,
    stochKSmooth: 3,
    stochDSmooth: 3,
    stochUseLog: true,
  },

  /** How the two primary indicators and the confirmations combine. */
  confluence: {
    /** The SMC signal may be this many candles old. */
    smcWindowBars: 3,
    /** The VuManChu trigger may be this many candles old. */
    vmcWindowBars: 10,
    /** An opposing divergence (or gold dot) this recent blocks the setup. */
    opposingDivergenceBars: 3,
    /** How many of EMA200, MACD and ASI must agree. */
    minConfirmations: 3,
    /** Closed candles required before EMA200 is trusted. */
    emaWarmupBars: 260,
  },

  /** The six parts of the rule score (must sum to 100). */
  scoreWeights: { mtf: 20, structure: 20, momentum: 15, flow: 15, entry: 15, risk: 15 },

  /**
   * The graded opportunities beside the strict signals: any one strategy may start one, and the rest is weighed.
   * They are shown and followed, never sent to the agent panel or the paper account.
   */
  opportunities: {
    /** Turned off, the finder computes nothing and its list is empty. It has not been shown to earn anything. */
    enabled: true,
    /** Points of each part (must sum to 100). */
    weights: { htf: 20, structure: 25, momentum: 20, timing: 20, risk: 15 },
    /** Lowest score of each grade, on the scale all timeframes share (opportunity.ts, fairScore). Below C nothing is shown. */
    grades: { A: 85, B: 70, C: 55 },
    strategies: Object.fromEntries(OPPORTUNITY_STRATEGIES.map((k) => [k, !LAB_ONLY.includes(k)])) as Record<OpportunityStrategy, boolean>,
    /** BREAK: enter once price trades beyond the signal candle. CLOSE: enter around its close. */
    entry: "BREAK" as "BREAK" | "CLOSE",
    entryToleranceAtr: 0.25,
    /** Candles an opportunity waits for its entry. */
    validityCandles: 4,
    /** Candles from one opportunity to the next on the same pair and side. */
    cooldownCandles: 4,
    /** A breakout closes beyond this many candles, on this many times the usual volume. */
    breakoutBars: 20,
    breakoutVolume: 1.5,
    stopLookback: 8,
    stopBufferAtr: 0.25,
    minStopAtr: 1.5,
    maxStopAtr: 5,
    /** Highest share of the risk that costs may take. The stop is widened to meet it, up to maxStopAtr. */
    maxCostShare: 0.1,
    tpR: [1, 2, 3] as [number, number, number],
    trailAtr: 3,
    maxHoldBars: 96,
    /** RSI has to come back over this level, or under 100 minus it, for RSI_RECOVERY. */
    rsiLow: 30,
    /**
     * Set by an approved configuration of the research lab only (lib/lab), never on the settings page.
     * `skip` names what may not start: STRATEGY|REGIME|WITH or AGAINST the trend, with * for any.
     */
    skip: [] as string[],
    /** Lowest value from 0 to 1 a part must have. 0 asks for nothing. */
    needs: { htf: 0, structure: 0, momentum: 0 },
    /** How far beyond the fast EMA the signal candle must have closed at least and at most, in ATR and in the direction of the trade. */
    reach: { min: -99, max: 99 },
  },

  /** Paper account and the risk manager's hard limits. Nothing here places an order. */
  risk: {
    paperEquity: 10_000,
    /** Loss at the stop, costs included, as a share of equity. The directive caps it at 0.5. */
    riskPerTradePct: 0.5,
    /** No new approval once the day's closed paper loss reaches this share of the day's opening equity. */
    dailyLossLimitPct: 2,
    /** Waiting and open signals together. */
    maxConcurrent: 4,
    maxTotalRiskPct: 2,
    /** Positions needing more than this are refused, not resized. */
    maxLeverage: 10,
    /** USDT resting within 0.25% of the middle on the thinner side. */
    minDepthUsd: 25_000,
    /** Closed-candle BTC correlation and portfolio-beta guard. */
    btcCorrelation: {
      enabled: true,
      lookbackBars: 100,
      minSamples: 30,
      minCorrelation: 0.2,
      maxCorrelatedExposurePct: 25,
    },
  },

  /**
   * The simulated account of "Trader Faez" (engine/trader.ts), apart from the paper account above and from the one that
   * takes every signal. A change applies to the next signal; what was already decided is never worked out again.
   */
  trader: {
    enabled: true,
    startEquity: 10_000,
    /** Loss at the stop, costs included, as a share of the balance. */
    riskPct: 0.5,
    /** Waiting and open together, one for each pair. */
    maxOpen: 5,
    /** No new trade for the rest of the UTC day once ended trades of that day lost this share of the balance it began with. */
    dailyLossPct: 2,
    /** A signal seen later than this after its candle closed is not taken. */
    maxDelayMinutes: 10,
    /** The first target has to be at least this many times the cost of the trade away. 0 for no limit. 30 lost least in study 9. */
    minTargetCosts: 30,
  },

  /** Agent panel. The rule engine always runs; Claude joins only when the server has a key. */
  agents: {
    useClaude: true,
    maxDebateRounds: 2,
    callTimeoutMs: 45_000,
    dailyBudgetUsd: 2,
    /** Incomplete setups shown to the panel per scan. A setup that meets every condition is always examined. */
    maxCandidates: 8,
  },

  /** Post-trade learning. */
  learning: {
    /** Closed paper trades of one version before a pattern may become a proposal. */
    minTradesForProposal: 20,
    /** Out-of-sample trades a candidate needs before it can pass a backtest. */
    minOosTrades: 30,
    /** Legacy field retained for stored settings; the locked gate always uses FORWARD_GATE_TRADES. */
    minForwardTrades: FORWARD_GATE_TRADES,
  },

  /**
   * Background research on history. Off until the operator turns it on, because it uses the server's processor and
   * the exchange's requests. It can propose a version; it cannot change what is running.
   */
  research: {
    enabled: false,
    /** Explicit opt-in for M15 research scans. Never enables production M15 signals. */
    allowM15: false,
    /** Most traded pairs a question is asked on. */
    pairs: 40,
    /** Pause between two pieces of work. One piece is one pair. */
    unitSeconds: 60,
    unitsPerDay: 400,
    /** Share of the processor a piece may use while it runs. */
    dutyPct: 25,
    /** Days before the same kind of question is asked again on the same timeframe. */
    cooldownDays: 30,
  },

  /** Work the agents do by the clock (lib/ops), after the scans. Daily and weekly work follows the UTC day and Monday. */
  operations: {
    enabled: true,
    /** Freshness, unfinished signals and failed work. */
    checkMinutes: 15,
    /** Results, exposure, the state of the market and the order of open questions. */
    summaryMinutes: 60,
  },

  /** The research lab (lib/lab). It runs outside the server; these say what the server does with what it finds. */
  lab: {
    /** Read the newest results of the scheduled research. Off: nothing new is read and nothing is followed. */
    enabled: true,
    /** Follow configurations that a study found better, beside the running one. */
    shadow: true,
    /** Activate a validated configuration without asking. Off until the operator has seen the validation prove itself. */
    autoPromote: false,
    /** Go back to the configuration before when the new one is clearly worse on the same candles. */
    autoRollback: true,
    /** What a configuration must have shown on new candles before it can be activated, by anyone. */
    minShadowDays: 28,
    minShadowTrades: 100,
    /** Share of resampled weeks in which it must be ahead of the running one there. */
    minAhead: 0.8,
  },

  /** Risk management */
  minScore: 70,
  /** Reward to risk of the final target after costs. */
  minRiskReward: 1.5,
  /** Entry zone half-width, in ATR. */
  entryToleranceAtr: 0.35,
  /** Candles a published setup waits for a fill. */
  entryExpiryCandles: 4,
  /** Candles an open trade may last before it is closed at market. */
  maxHoldBars: 72,
  slAtrBuffer: 0.5,
  tpR: [1, 2, 3] as [number, number, number],
  /**
   * After TP1 the stop of the second half follows the best price at this many ATR.
   * 0 sells it at TP2 and TP3 instead. 3 was the best choice on older data.
   */
  trailAtr: 3,
  /** Open signals allowed in one direction at a time, 0 for no limit. */
  maxOpenPerSide: 2,
  /**
   * Volatility band in PERCENT-of-price units (ATR/close*100):
   *   0.05% floor (dead market) -> 0.15%-2.0% ideal -> 5% ceiling (chaotic).
   * ATR suitability never decides direction.
   */
  minAtrPctOfPrice: 0.05,
  idealAtrMinPct: 0.15,
  idealAtrMaxPct: 2.0,
  maxAtrPctOfPrice: 5,
  /** Structural stop sanity: reject setups whose stop is wider than N * ATR. */
  maxStopAtrMultiple: 3,
  /** Tighter structural stops are widened to N * ATR. */
  minStopAtrMultiple: 1,
  /** Timeframes that each independently generate their own signal. */
  signalTimeframes: [...PRODUCTION_SIGNAL_TIMEFRAMES] as Timeframe[],
  /** Macro context timeframes (never produce their own signal). */
  contextTimeframes: ["1d"] as Timeframe[],
  strategyVersion: STRATEGY_VERSION as string,
  /** Estimates, per side, in percent. Check them against your own fee tier. */
  feeRatePct: 0.06,
  slippagePct: 0.03,
  /** Funding allowance for the whole trade, in percent. */
  fundingReservePct: 0.01,
  /**
   * Execution assumptions. The legacy fields above remain the fallback for
   * old stored settings and for callers that do not provide an exchange.
   * Percentages are percent of notional; funding rates elsewhere are fractions.
   */
  execution: {
    /** Optional per-exchange maker/limit and taker/market overrides. */
    feesByExchange: {} as Record<string, { makerPct: number; takerPct: number }>,
    defaultMakerFeePct: 0.06,
    defaultTakerFeePct: 0.06,
    /** Set either multiplier above zero to enable volatility/spread pressure. */
    slippageVolatilityMultiplier: 0,
    slippageSpreadMultiplier: 0,
    slippageReferenceVolatilityPct: 0.5,
    slippageReferenceSpreadPct: 0.08,
    limitSlippageFactor: 1,
    fundingMode: "HYBRID" as "HYBRID" | "HISTORICAL" | "ESTIMATED",
    /** Estimated cost per missing eight-hour window, in percent. */
    missingFundingWindowPct: 0.01,
  },

  /** Historical testing */
  /** Pionex keeps about 10,000 candles per interval, so 15m reaches back ~100 days. */
  backtestPeriodDays: 90,
  backtestEntryTf: "1h" as Timeframe,
  backtestMaxBarsPerSymbol: 40000,
  backtestMinDataCoveragePct: 60,
  backtestConcurrency: 2,

  /** Alerts */
  alerts: {
    enabled: true,
    minAlertScore: 80,
    notifyTp1: true,
    notifyTp2: true,
    notifyTp3: true,
    notifySl: true,
    notifyInvalidation: true,
    telegram: false,
    /** Alert when no scan has finished for this many minutes, 0 for never. */
    staleScanMinutes: 15,
    /** Send a restorable copy of the records to Telegram once a day. */
    dailyBackup: true,
  },
};

export type AppSettings = typeof DEFAULT_SETTINGS;

/* --------------------------------------------------------------------- *
 * TRADING PRESETS — Scalper (M15) / Intraday (H1) / Swing (H4)
 * They run side by side; none has to be chosen. Each preset defines its own preferred timeframe, confirmation timeframes, entry tolerance, expiry, risk-to-reward and minimum rating.
 * These are configurable ENGINEERING STARTING POINTS, not validated optimal
 * settings; each is versioned so historical results remain reproducible.
 * --------------------------------------------------------------------- */
export type PresetId = "scalper" | "intraday" | "swing";

export type PresetConfig = {
  id: PresetId;
  name: string;
  version: number;
  description: string;
  /** Timeframe the preset prioritises. */
  preferredTimeframe: Timeframe;
  /** Timeframes scanned independently for signals. */
  signalTimeframes: Timeframe[];
  /** Higher-timeframe confirmation chain (macro context first). */
  confirmationTimeframes: Timeframe[];
  /** Minimum rating that counts as an actionable signal. */
  minRating: Exclude<Rating, "NONE">;
  minScore: number;
  minRiskReward: number;
  /** ATR-based entry tolerance multiplier. */
  entryToleranceAtr: number;
  /** Signal expiry, in signal-timeframe candles. */
  expiryCandles: number;
  /** Stop-loss ATR buffer. */
  slAtrBuffer: number;
  /** Take-profit R multiples. */
  tpR: [number, number, number];
  /** Own score weights (must sum to 100); without them the settings apply. */
  scoreWeights?: { mtf: number; structure: number; momentum: number; flow: number; entry: number; risk: number };
  /** Emphasis description used for transparent reporting. */
  emphasis: string[];
  requireSmcStructure: boolean;
  atrIdeal: { min: number; max: number };
  /** Where this timeframe's graded opportunities differ from the settings, which hold the M15 values. */
  opportunities?: Partial<Pick<AppSettings["opportunities"], "entryToleranceAtr" | "validityCandles" | "cooldownCandles" | "breakoutBars" | "breakoutVolume" | "stopLookback" | "stopBufferAtr" | "minStopAtr" | "maxStopAtr" | "tpR" | "trailAtr" | "maxHoldBars">>;
};

/** Built-in presets. Production runs H1/H4; Scalper is available only to explicit M15 research. */
export const PRESET_FOR: Record<SignalTimeframe, PresetId> = { "15m": "scalper", "1h": "intraday", "4h": "swing" };

export const PRESETS: Record<PresetId, PresetConfig> = {
  scalper: {
    id: "scalper",
    name: "Scalper",
    version: 5,
    description: "Scalps on M15 with the 1H, 4H and 1D behind them.",
    preferredTimeframe: "15m",
    signalTimeframes: ["15m"],
    confirmationTimeframes: ["1d", "4h", "1h"],
    minRating: "B",
    minScore: 70,
    minRiskReward: 1.5,
    entryToleranceAtr: 0.2,
    expiryCandles: 3,
    slAtrBuffer: 0.5,
    tpR: [1, 2, 3],
    emphasis: [
      "Strong emphasis on WaveTrend and MACD confirmation for short-term momentum.",
      "Mandatory SMC structure validation before an entry is offered.",
      "Tight entry tolerance (0.20 ATR) because M15 setups decay quickly.",
    ],
    requireSmcStructure: true,
    atrIdeal: { min: 0.1, max: 1.5 },
  },
  intraday: {
    id: "intraday",
    name: "Intraday",
    version: 6,
    description: "Trend continuation and structured reversals on H1, with the 4H and 1D behind them.",
    preferredTimeframe: "1h",
    signalTimeframes: ["1h"],
    confirmationTimeframes: ["1d", "4h"],
    minRating: "B",
    minScore: 70,
    minRiskReward: 2,
    entryToleranceAtr: 0.35,
    expiryCandles: 4,
    slAtrBuffer: 0.5,
    tpR: [1, 2, 3],
    emphasis: [
      "Strong emphasis on SMC market structure and higher-timeframe trend alignment.",
      "Balanced entry tolerance (0.35 ATR) for intraday continuation.",
    ],
    requireSmcStructure: true,
    atrIdeal: { min: 0.1, max: 2 },
    // The one value that did better on both the older and the newer half of the search data (study 6).
    opportunities: { minStopAtr: 2 },
  },
  swing: {
    id: "swing",
    name: "Swing",
    version: 5,
    description: "Higher-timeframe market structure and sustained movement on H4.",
    preferredTimeframe: "4h",
    signalTimeframes: ["4h"],
    confirmationTimeframes: ["1d"],
    minRating: "B",
    minScore: 70,
    minRiskReward: 2.5,
    entryToleranceAtr: 0.5,
    expiryCandles: 6,
    slAtrBuffer: 0.75,
    tpR: [1.5, 3, 4.5],
    emphasis: [
      "Strong emphasis on SMC structure and the Daily trend.",
      "Widest entry tolerance (0.50 ATR) and the longest expiry (6 H4 candles).",
    ],
    requireSmcStructure: true,
    atrIdeal: { min: 0.15, max: 3 },
  },
};

export function isPresetId(v: unknown): v is PresetId {
  return typeof v === "string" && v in PRESETS;
}

export const ENTRY_STATUSES = [
  "WAITING_FOR_ENTRY",
  "VALID_ENTRY",
  "TRIGGERED",
  "ACTIVE",
  "MISSED_ENTRY",
  "EXPIRED",
  "INVALIDATED",
  /** Withdrawn by the operator before entry. */
  "CANCELLED",
  "TP1_HIT",
  "TP2_HIT",
  "TP3_HIT",
  "STOP_LOSS_HIT",
  /** Took TP1 (and maybe TP2), then the breakeven stop closed the rest. */
  "CLOSED_BE",
  /** Took TP1, then the trailing stop closed the rest in profit. */
  "CLOSED_TRAIL",
  /** Closed at market when the maximum holding time ran out. */
  "CLOSED_TIME",
] as const;

export type EntryStatus = (typeof ENTRY_STATUSES)[number];

/** Terminal entry statuses (no further lifecycle monitoring needed). */
export const TERMINAL_ENTRY_STATUSES: EntryStatus[] = [
  "MISSED_ENTRY",
  "EXPIRED",
  "INVALIDATED",
  "CANCELLED",
  "STOP_LOSS_HIT",
  "TP3_HIT",
  "CLOSED_BE",
  "CLOSED_TRAIL",
  "CLOSED_TIME",
];

/* --------------------------------------------------------------------- *
 * RATING MODEL
 *
 * Rating is a measure of TECHNICAL SETUP QUALITY according to the configured
 * scoring model. It is NOT a probability of winning: a score of 90 does not
 * mean a 90% chance of success. Historical win rate is computed separately
 * from resolved signal outcomes.
 * --------------------------------------------------------------------- */
export type Rating = "A+" | "A" | "B" | "NONE";

export const RATING_THRESHOLDS = { "A+": 90, A: 80, B: 70 } as const;

export function ratingForScore(score: number): Rating {
  if (score >= RATING_THRESHOLDS["A+"]) return "A+";
  if (score >= RATING_THRESHOLDS.A) return "A";
  if (score >= RATING_THRESHOLDS.B) return "B";
  return "NONE";
}

/** Strategy version recorded on every signal so historical results stay attributable. */
export function envBool(key: string, fallback = false): boolean {
  const v = process.env[key];
  if (v === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export function envInt(key: string, fallback: number): number {
  const v = process.env[key];
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}
