/** Shared client-side shapes for the dashboard components. */
import type { BacktestMetrics, ReplayTrade } from "@/lib/engine/replay";
import type { FeedState } from "@/lib/stream/status";

export type SignalRow = {
  id: number;
  signalId: string;
  symbol: string;
  exchange: string;
  provider: string | null;
  marketType: string;
  direction: "LONG" | "SHORT";
  entryTf: string;
  status: string;
  candleOpenTimeMs: string;
  detectedAt: string;
  confirmedAt: string | null;
  lastUpdatedAt: string;
  triggerType: "BREAKOUT" | "PULLBACK";
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number | null;
  currentPrice: number | null;
  stopLoss: number;
  invalidationLevel: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rrTp1: number;
  rrTp2: number;
  rrTp3: number;
  riskPerUnit: number;
  slSource: string | null;
  score: number;
  rating: string;
  scoreBreakdown: Array<{ key: string; label: string; weight: number; raw: number; weighted: number; detail: string }>;
  gates: Array<{ name: string; pass: boolean; reason: string }>;
  reasons: string[];
  mtf: Array<{ tf: string; direction: string; score: number; ema200: string }>;
  historicalWinRate: number | null;
  historicalSampleSize: number | null;
  historicalPeriodDays: number | null;
  historicalReference: { source: string; note: string } | null;
  exitAt: string | null;
  exitReason: string | null;
  exitPrice: number | null;
  realizedR: number | null;
  maxFavorableR: number | null;
  maxAdverseR: number | null;
  netRr: number | null;
  btcAlignment: string | null;
  trailDistance: number | null;
  fundingRate: number | null;
  entryStatus: string | null;
  expiresAt: string | null;
  triggeredAt: string | null;
};

export type PairRow = {
  rank: number;
  symbol: string;
  baseCoin: string;
  provider: string;
  exchange: string;
  tickSize: number;
  pricePrecision: number;
  status: string;
  turnover24h: number;
  volume24h: number;
  lastPrice: number | null;
  priceChangePct24h: number | null;
  historyOk: boolean;
};

export type StatusResponse = {
  scanStale: { lastFinishedAt: number | null; stale: boolean };
  settings: {
    exchange: string;
    universeSize: number;
    scanIntervalSeconds: number;
    preferredTimeframe: string;
    backtestPeriodDays: number;
    backtestEntryTf: string;
    minScore: number;
    minRiskReward: number;
    slAtrBuffer: number;
    tpR: [number, number, number];
    weights: Record<string, number>;
  };
  provider: { primary: string; active: string; label: string; failover: boolean; reports: Array<{ id: string; status: string; detail: string }> };
  priceHub: { state: FeedState; trouble: { exchange: string; detail: string; retryAt: number | null } | null };
  scheduler: { running: boolean; scanInProgress: boolean; lastFullScanAt: number | null; lastTickAt: number | null; lastError: string | null; uptimeMs: number };
  scan: { running: boolean; lastRun: ScanRunRow | null };
  universe: { pairs: number; historyOk: number };
  signals: { long: number; short: number; byStatus: Array<{ status: string; direction: string; n: number }>; highRated: number };
  alerts: { unread: number; total: number };
  timestamp: string;
};

export type ScanRunRow = {
  id: number;
  trigger: string;
  kind: string;
  status: string;
  provider: string | null;
  pairsSelected: number;
  pairsScanned: number;
  pairsFailed: number;
  pairsPending: number;
  signalsDetected: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
};

export type AlertRow = {
  id: number;
  type: string;
  title: string;
  message: string;
  symbol: string | null;
  severity: string;
  createdAt: string;
  readAt: string | null;
  telegramOk: boolean | null;
};

export type ChartCandle = {
  time: number;
  openTimeMs: number;
  closeTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ChartZone = {
  type: string;
  top: number;
  bottom: number;
  barIndex: number;
  openTimeMs: number;
  time?: number;
  mitigated: boolean;
};

export type ChartEvent = { kind: string; side: string; time: number; price: number };

export type AnalysisResponse = {
  instrument: PairRow & { symbol: string };
  provider: string;
  entryTf: string;
  mtf: {
    rows: MtfRow[];
    alignment: {
      longAgreement: number;
      shortAgreement: number;
      bullishVotes: number;
      bearishVotes: number;
      neutralVotes: number;
      evaluated: number;
      criticalConflict: boolean;
      htfBias: string;
      summary: string;
    };
    failures: string[];
  };
  decision: {
    symbol: string;
    action: "LONG" | "SHORT" | "WAIT";
    status: string;
    recommendedTf: string | null;
    score: number;
    rating: string;
    explanation: string[];
    invalidationReasons: string[];
    entryConfirmation: string[];
    recommended: CandidateShape | null;
    bestCandidate: CandidateShape | null;
    candidates: CandidateShape[];
  };
  chart: {
    tf: string;
    tfMs: number;
    candles: ChartCandle[];
    ema200: Array<{ time: number; value: number }>;
    zones: ChartZone[];
    events: ChartEvent[];
    stale: boolean;
    source: string;
    provider: string;
  };
  backtest: BacktestRow | null;
  liveSignals: SignalRow[];
  settings: {
    emaPeriod: number;
    atrPeriod: number;
    weights: Record<string, number>;
    slAtrBuffer: number;
    tpR: [number, number, number];
    minScore: number;
    minRiskReward: number;
  };
};

export type CandidateShape = {
  tf: string;
  direction: "LONG" | "SHORT";
  setup: boolean;
  score: number;
  rating: string;
  breakdown: Array<{ key: string; label: string; weight: number; raw: number; weighted: number; detail: string }>;
  reasons: string[];
  conflicts: string[];
  gates: Array<{ name: string; pass: boolean; reason: string }>;
  triggerType: "BREAKOUT" | "PULLBACK";
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number;
  stopLoss: number | null;
  invalidationLevel: number | null;
  slSource: string;
  tp1: number;
  tp2: number;
  tp3: number;
  rrTp1: number;
  rrTp2: number;
  rrTp3: number;
  netRr: number | null;
  atr: number;
  atrPct: number;
  notes: string[];
};

export type MtfRow = {
  tf: string;
  label: string;
  direction: string;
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
};

export type BacktestRow = {
  symbol: string;
  direction: string;
  entryTf: string;
  periodDays: number;
  sampleSize: number;
  sufficientData: boolean;
  dataFromMs: string | null;
  dataToMs: string | null;
  computedAt: string;
  metrics: BacktestMetrics;
  trades: ReplayTrade[] | null;
  presetId: string | null;
  strategyVersion: string | null;
};

export type { BacktestMetrics };

export type MatrixRow = {
  rank: number;
  symbol: string;
  baseCoin: string;
  price: number | null;
  change24h: number | null;
  turnover24h: number;
  historyOk: boolean;
  dailyTrend: string | null;
  dailyScore: number | null;
  h4Trend: string | null;
  h4Score: number | null;
  dailyEma: string | null;
  h4Ema: string | null;
  dailyStructure: string | null;
  h4Structure: string | null;
  lastCandleMs: string | null;
  action: string;
  entryTf: string | null;
  score: number | null;
  rating: string | null;
  triggerType: string | null;
  triggerPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  rrTp1: number | null;
  winRate: number | null;
  sample: number | null;
  status: string | null;
  updatedAt: string | null;
  scanned: boolean;
};

export type LivePricePoint = {
  price: number;
  direction: "UP" | "DOWN" | "FLAT";
  updatedAt: number;
  provider: string;
  stale: boolean;
};

export type ScheduleResponse = {
  now: number;
  serverTime: number;
  scanning: boolean;
  scanIntervalSeconds: number;
  universeRefreshSeconds: number;
  tickIntervalSeconds: number;
  lastScanStartedAt: number | null;
  lastScanCompletedAt: number | null;
  lastScanStatus: string | null;
  lastScanDurationMs: number | null;
  lastScanRunId: number | null;
  lastScanError: string | null;
  lastUniverseRefreshAt: number | null;
  nextScanAt: number | null;
  nextUniverseRefreshAt: number | null;
  secondsUntilNextScan: number | null;
  universeRefreshPending: boolean;
  pairsSelected: number | null;
  pairsScanned: number | null;
  pairsFailed: number | null;
  pairsPending: number | null;
  signalsDetected: number | null;
  schedulerRunning: boolean;
  priceHub: {
    provider: string;
    connected: boolean;
    lastMessageAt: number | null;
    messages: number;
    reconnects: number;
    symbols: number;
    staleSymbols: number;
    staleThresholdMs: number;
    desired: number;
    stalePriceAgeMs: number | null;
  };
  provider: { active: string; status: string; turnoverSource: string; binanceMode: string };
  serverTimeIso: string;
};

export type MatrixResponse = {
  rows: Array<MatrixRow & { livePrice: LivePricePoint | null }>;
  schedule: ScheduleResponse;
  priceHub: ScheduleResponse["priceHub"];
  provider: {
    active: string;
    status: string;
    turnoverSource: string;
    binanceMode: string;
    reports: Array<{ id: string; label: string; role: string; status: string; detail: string; lastCheckedAt: number }>;
  };
  settings: { universeSize: number; preferredTimeframe: string; minScore: number; provider: string };
  generatedAt: string;
};


/** One pair and timeframe on the setup board. */
export type BoardRow = {
  symbol: string;
  timeframe: string;
  action: string;
  score: number;
  entryStatus: string | null;
  checkedAt: string;
  change24h: number | null;
  turnover24h: number;
  detail: {
    direction: "LONG" | "SHORT";
    setup: boolean;
    price: number;
    gates: Array<{ name: string; pass: boolean; reason: string }>;
    stopLoss: number | null;
    tp3: number | null;
    netRr: number | null;
    /** Prices a setup waits for. Missing in scans stored before they were added. */
    levels?: { swingHigh: number | null; swingLow: number | null; ema: number | null; zoneLow: number | null; zoneHigh: number | null };
    /** Missing in scans stored before the screener existed. */
    reading?: ScreenReading | null;
  };
};

/** Indicator values of one pair and timeframe on its last closed candle. */
export type ScreenReading = {
  /** The side most of the five indicators lean to. */
  trend: "BULLISH" | "BEARISH" | "NEUTRAL";
  frames: Partial<Record<string, string>>;
  ema: { side: number; distancePct: number | null };
  smc: { structure: string | null; signal: { side: "LONG" | "SHORT"; age: number } | null };
  wt: { wt1: number | null; wt2: number | null };
  cipher: { side: "LONG" | "SHORT"; age: number; trigger: "DIVERGENCE" | "DOT" | "CROSS" } | null;
  divergence: { side: "LONG" | "SHORT"; age: number } | null;
  macd: number;
  asi: number;
  atrPct: number | null;
  closeTimeMs: number;
};

export type BoardResponse = { wtLevels: { overbought: number; oversold: number }; rows: BoardRow[]; total: number; ready: number; bothPrimaries: number; minScore: number };
