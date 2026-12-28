/**
 * Central configuration. All values are overridable at runtime via the
 * `app_settings` table (see src/lib/settings.ts) and via environment variables.
 * No API credentials are required for the market-data layer (public endpoints).
 */

import type { Market } from "./markets";

export type Timeframe = "5m" | "15m" | "1h" | "4h" | "1d";

/** Strategy version recorded on every signal so historical results stay attributable. */
export const STRATEGY_VERSION = "v5";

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

export type Direction = "LONG" | "SHORT";
export const DEFAULT_SETTINGS = {
  /** Exchange whose perpetual futures are scanned. Public market data only. */
  exchange: "PIONEX" as "PIONEX" | "BINANCE" | "BYBIT" | "OKX",
  /** Off by default: levels from another exchange are not the levels you would trade. */
  allowProviderFailover: false,
  universeSize: 150,
  minTurnover24hUsd: 1_000_000,
  /** What to scan. Tokenised shares and commodities follow other markets, so they start off. */
  markets: { crypto: true, stock: false, commodity: false } as Record<Market, boolean>,

  /** Screening engine */
  /** Primary full scan: every 5 minutes. */
  scanIntervalSeconds: 300,
  maxPairsPerScan: 150,
  scanConcurrency: 6,
  /** Universe refresh: every 30 minutes, independent of the scan schedule. */
  universeRefreshSeconds: 1800,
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
  preferredTimeframe: "15m" as Timeframe,
  /** 5M is an optional precision-entry view; it is not required for signal detection. */
  mtfTimeframes: ["1d", "4h", "1h", "15m"] as Timeframe[],
  recommendedTfCandidates: ["5m", "15m", "1h", "4h"] as Timeframe[],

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

  /** Signal scoring weights (must sum to 100) */
  weights: {
    smc: 30,
    mtfAlignment: 15,
    vuManChu: 25,
    ema200: 10,
    macd: 10,
    asi: 5,
    atr: 5,
  },

  /** Risk management */
  minScore: 75,
  /** Reward to risk of the final target after costs. */
  minRiskReward: 2,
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
  signalTimeframes: ["1h", "4h"] as Timeframe[],
  /** Macro context timeframes (never produce their own signal). */
  contextTimeframes: ["1d"] as Timeframe[],
  strategyVersion: STRATEGY_VERSION,
  /** Estimates, per side, in percent. Check them against your own fee tier. */
  feeRatePct: 0.06,
  slippagePct: 0.03,
  /** Funding allowance for the whole trade, in percent. */
  fundingReservePct: 0.01,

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
 * TRADING PRESETS — Scalper / Intraday / Swing
 * Each preset defines its own preferred timeframe, confirmation timeframes,
 * scoring weights, entry tolerance, expiry, risk-to-reward and minimum rating.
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
  minRating: "A" | "B" | "C";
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
  /** Scoring weights (must sum to 100). */
  weights: {
    smc: number;
    mtfAlignment: number;
    vuManChu: number;
    ema200: number;
    macd: number;
    asi: number;
    atr: number;
  };
  /** Emphasis description used for transparent reporting. */
  emphasis: string[];
  requireSmcStructure: boolean;
  atrIdeal: { min: number; max: number };
};

export const PRESETS: Record<PresetId, PresetConfig> = {
  scalper: {
    id: "scalper",
    name: "Scalper",
    version: 3,
    description: "Short-term momentum on M15. The weakest timeframe in backtests; use it to study, not as a default.",
    preferredTimeframe: "15m",
    signalTimeframes: ["15m", "1h", "4h"],
    confirmationTimeframes: ["1d", "4h", "1h"],
    minRating: "B",
    minScore: 75,
    minRiskReward: 1.5,
    entryToleranceAtr: 0.2,
    expiryCandles: 3,
    slAtrBuffer: 0.5,
    tpR: [1, 2, 3],
    weights: { smc: 25, mtfAlignment: 15, vuManChu: 30, ema200: 10, macd: 10, asi: 5, atr: 5 },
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
    version: 3,
    description: "Intraday trend continuation and structured reversals on H1.",
    preferredTimeframe: "1h",
    signalTimeframes: ["1h", "4h"],
    confirmationTimeframes: ["1d", "4h"],
    minRating: "B",
    minScore: 75,
    minRiskReward: 2,
    entryToleranceAtr: 0.35,
    expiryCandles: 4,
    slAtrBuffer: 0.5,
    tpR: [1, 2, 3],
    weights: { smc: 30, mtfAlignment: 15, vuManChu: 25, ema200: 10, macd: 10, asi: 5, atr: 5 },
    emphasis: [
      "Strong emphasis on SMC market structure and higher-timeframe trend alignment.",
      "Balanced entry tolerance (0.35 ATR) for intraday continuation.",
    ],
    requireSmcStructure: true,
    atrIdeal: { min: 0.1, max: 2 },
  },
  swing: {
    id: "swing",
    name: "Swing",
    version: 3,
    description: "Higher-timeframe market structure and sustained movement on H4.",
    preferredTimeframe: "4h",
    signalTimeframes: ["1h", "4h"],
    confirmationTimeframes: ["1d"],
    minRating: "B",
    minScore: 75,
    minRiskReward: 2.5,
    entryToleranceAtr: 0.5,
    expiryCandles: 6,
    slAtrBuffer: 0.75,
    tpR: [1.5, 3, 4.5],
    weights: { smc: 35, mtfAlignment: 20, vuManChu: 20, ema200: 10, macd: 5, asi: 5, atr: 5 },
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
  "STOP_LOSS_HIT",
  "TP3_HIT",
  "CLOSED_BE",
  "CLOSED_TRAIL",
  "CLOSED_TIME",
];

/* --------------------------------------------------------------------- *
 * V3 RATING MODEL
 *
 * Rating is a measure of TECHNICAL SETUP QUALITY according to the configured
 * scoring model. It is NOT a probability of winning: a score of 90 does not
 * mean a 90% chance of success. Historical win rate is computed separately
 * from resolved signal outcomes.
 * --------------------------------------------------------------------- */
export type Rating = "A" | "B" | "C" | "NONE";

export const RATING_THRESHOLDS = {
  A: 80, // 80-100 strong signal
  B: 65, // 65-79  moderate signal
  C: 50, // 50-64  weak / developing
} as const;

export function ratingForScore(score: number): Rating {
  if (score >= RATING_THRESHOLDS.A) return "A";
  if (score >= RATING_THRESHOLDS.B) return "B";
  if (score >= RATING_THRESHOLDS.C) return "C";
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
