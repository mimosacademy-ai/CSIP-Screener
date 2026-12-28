import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Tradable instrument universe (Top-N USDT linear perpetuals by 24h turnover).
 * Refreshed from the exchange on every universe refresh — never hardcoded.
 */
export const instruments = pgTable(
  "instruments",
  {
    symbol: text("symbol").primaryKey(),
    provider: text("provider").notNull(),
    exchange: text("exchange").notNull().default("BYBIT"),
    marketType: text("market_type").notNull().default("USDT_PERPETUAL_LINEAR"),
    baseCoin: text("base_coin").notNull(),
    quoteCoin: text("quote_coin").notNull().default("USDT"),
    tickSize: doublePrecision("tick_size").notNull().default(0.0001),
    pricePrecision: integer("price_precision").notNull().default(4),
    status: text("status").notNull().default("Trading"),
    turnover24h: doublePrecision("turnover_24h").notNull().default(0),
    volume24h: doublePrecision("volume_24h").notNull().default(0),
    lastPrice: doublePrecision("last_price"),
    priceChangePct24h: doublePrecision("price_change_pct_24h"),
    rank: integer("rank").notNull().default(9999),
    historyOk: boolean("history_ok").notNull().default(false),
    listedAt: timestamp("listed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("instruments_rank_idx").on(t.rank)],
);

/** Persistent OHLCV cache (UTC timestamps, ms since epoch). */
export const candles = pgTable(
  "candles",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    tf: text("tf").notNull(),
    openTimeMs: bigint("open_time_ms", { mode: "number" }).notNull(),
    closeTimeMs: bigint("close_time_ms", { mode: "number" }).notNull(),
    open: doublePrecision("open").notNull(),
    high: doublePrecision("high").notNull(),
    low: doublePrecision("low").notNull(),
    close: doublePrecision("close").notNull(),
    volume: doublePrecision("volume").notNull().default(0),
    turnover: doublePrecision("turnover").notNull().default(0),
    provider: text("provider"),
  },
  (t) => [
    uniqueIndex("candles_symbol_tf_open_idx").on(t.symbol, t.tf, t.openTimeMs),
    index("candles_lookup_idx").on(t.symbol, t.tf),
  ],
);

/** One row per (symbol, timeframe) confirmed-candle indicator evaluation. */
export const tfAnalyses = pgTable(
  "tf_analyses",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    tf: text("tf").notNull(),
    candleOpenTimeMs: bigint("candle_open_time_ms", { mode: "number" }).notNull(),
    direction: text("direction").notNull().default("NEUTRAL"),
    score: integer("score").notNull().default(0),
    indicators: jsonb("indicators").notNull(),
    provider: text("provider"),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tf_analyses_unique_idx").on(t.symbol, t.tf, t.candleOpenTimeMs),
    index("tf_analyses_symbol_idx").on(t.symbol),
  ],
);

/** Full audit-trail signal lifecycle record. Signals never disappear on refresh. */
export const signals = pgTable(
  "signals",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull(),
    symbol: text("symbol").notNull(),
    exchange: text("exchange").notNull().default("BYBIT"),
    provider: text("provider"),
    marketType: text("market_type").notNull().default("USDT_PERPETUAL_LINEAR"),
    direction: text("direction").notNull(),
    entryTf: text("entry_tf").notNull(),
    status: text("status").notNull().default("SETUP_DETECTED"),

    candleOpenTimeMs: bigint("candle_open_time_ms", { mode: "number" }).notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }).notNull().defaultNow(),

    triggerType: text("trigger_type").notNull().default("BREAKOUT"),
    triggerPrice: doublePrecision("trigger_price").notNull(),
    entryZoneLow: doublePrecision("entry_zone_low").notNull(),
    entryZoneHigh: doublePrecision("entry_zone_high").notNull(),
    entryPrice: doublePrecision("entry_price"),
    currentPrice: doublePrecision("current_price"),

    stopLoss: doublePrecision("stop_loss").notNull(),
    invalidationLevel: doublePrecision("invalidation_level").notNull(),
    tp1: doublePrecision("tp1").notNull(),
    tp2: doublePrecision("tp2").notNull(),
    tp3: doublePrecision("tp3").notNull(),
    rrTp1: doublePrecision("rr_tp1").notNull(),
    rrTp2: doublePrecision("rr_tp2").notNull(),
    rrTp3: doublePrecision("rr_tp3").notNull(),
    riskPerUnit: doublePrecision("risk_per_unit").notNull(),
    slSource: text("sl_source"),

    indicators: jsonb("indicators").notNull(),
    scoreBreakdown: jsonb("score_breakdown").notNull(),
    gates: jsonb("gates").notNull(),
    reasons: jsonb("reasons").notNull(),
    mtf: jsonb("mtf").notNull(),
    score: integer("score").notNull().default(0),
    rating: text("rating").notNull().default("D"),
    entryStatus: text("entry_status"),
    presetId: text("preset_id"),
    strategyVersion: text("strategy_version").notNull().default("v3"),
    /** Close of the SMC signal candle that identifies the setup. */
    anchorTimeMs: bigint("anchor_time_ms", { mode: "number" }),
    netRr: doublePrecision("net_rr"),
    /** WITH or AGAINST Bitcoin's EMA200 side at the signal; null when it does not apply or was not recorded. */
    btcAlignment: text("btc_alignment"),
    /** Distance of the trailing stop after TP1; null sells at TP2 and TP3. */
    trailDistance: doublePrecision("trail_distance"),
    /** Last settled funding rate at the signal, as a fraction; positive means longs pay. */
    fundingRate: doublePrecision("funding_rate"),
    /** End of the entry window. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** When price filled the entry; entry_price then holds the fill. */
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),

    historicalWinRate: doublePrecision("historical_win_rate"),
    historicalSampleSize: integer("historical_sample_size"),
    historicalPeriodDays: integer("historical_period_days"),
    historicalReference: jsonb("historical_reference"),

    tp1HitAt: timestamp("tp1_hit_at", { withTimezone: true }),
    tp2HitAt: timestamp("tp2_hit_at", { withTimezone: true }),
    tp3HitAt: timestamp("tp3_hit_at", { withTimezone: true }),
    slHitAt: timestamp("sl_hit_at", { withTimezone: true }),
    exitAt: timestamp("exit_at", { withTimezone: true }),
    exitReason: text("exit_reason"),
    exitPrice: doublePrecision("exit_price"),
    realizedR: doublePrecision("realized_r"),
    maxFavorableR: doublePrecision("max_favorable_r"),
    maxAdverseR: doublePrecision("max_adverse_r"),
    feeCost: doublePrecision("fee_cost"),
  },
  (t) => [
    uniqueIndex("signals_signal_id_idx").on(t.signalId),
    index("signals_symbol_idx").on(t.symbol),
    index("signals_status_idx").on(t.status),
    index("signals_score_idx").on(t.score),
    index("signals_rating_idx").on(t.rating),
    index("signals_entry_tf_idx").on(t.entryTf),
  ],
);

/** Deduplicated alert log (in-app + optional Telegram). */
export const alerts = pgTable(
  "alerts",
  {
    id: serial("id").primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    signalId: text("signal_id"),
    symbol: text("symbol"),
    type: text("type").notNull(),
    severity: text("severity").notNull().default("info"),
    title: text("title").notNull(),
    message: text("message").notNull(),
    payload: jsonb("payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
    telegramSentAt: timestamp("telegram_sent_at", { withTimezone: true }),
    telegramOk: boolean("telegram_ok"),
  },
  (t) => [
    uniqueIndex("alerts_dedupe_idx").on(t.dedupeKey),
    index("alerts_created_idx").on(t.createdAt),
  ],
);

/** One row per scan cycle. Used to expose honest progress/health. */
export const scanRuns = pgTable(
  "scan_runs",
  {
    id: serial("id").primaryKey(),
    trigger: text("trigger").notNull().default("scheduler"),
    kind: text("kind").notNull().default("MTF_SCAN"),
    status: text("status").notNull().default("RUNNING"),
    provider: text("provider"),
    pairsSelected: integer("pairs_selected").notNull().default(0),
    pairsScanned: integer("pairs_scanned").notNull().default(0),
    pairsPending: integer("pairs_pending").notNull().default(0),
    pairsFailed: integer("pairs_failed").notNull().default(0),
    signalsDetected: integer("signals_detected").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    errorMessage: text("error_message"),
    log: jsonb("log"),
  },
  (t) => [index("scan_runs_started_idx").on(t.startedAt)],
);

/** Key/value app configuration (single row per settings section). */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Backtest job tracking. */
export const backtestJobs = pgTable("backtest_jobs", {
  id: serial("id").primaryKey(),
  status: text("status").notNull().default("QUEUED"),
  params: jsonb("params").notNull(),
  symbols: jsonb("symbols").notNull(),
  progress: integer("progress").notNull().default(0),
  total: integer("total").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  errorMessage: text("error_message"),
});

/** Aggregated per-symbol / per-direction / per-period backtest statistics. */
export const backtestResults = pgTable(
  "backtest_results",
  {
    id: serial("id").primaryKey(),
    jobId: integer("job_id"),
    symbol: text("symbol").notNull(),
    direction: text("direction").notNull(),
    entryTf: text("entry_tf").notNull(),
    periodDays: integer("period_days").notNull(),
    sampleSize: integer("sample_size").notNull().default(0),
    sufficientData: boolean("sufficient_data").notNull().default(false),
    metrics: jsonb("metrics").notNull(),
    walkForward: jsonb("walk_forward"),
    /** Every closed trade of the replay (direction BOTH only). */
    trades: jsonb("trades"),
    presetId: text("preset_id"),
    strategyVersion: text("strategy_version"),
    dataFromMs: bigint("data_from_ms", { mode: "number" }),
    dataToMs: bigint("data_to_ms", { mode: "number" }),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("backtest_results_unique_idx").on(t.symbol, t.direction, t.entryTf, t.periodDays),
    index("backtest_results_symbol_idx").on(t.symbol),
  ],
);

/* ============================ V3 UPGRADE TABLES ============================ */

/** One row per full scan; carries the 450-task counters for the live monitor. */
export const scanJobs = pgTable(
  "scan_jobs",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id"),
    status: text("status").notNull().default("QUEUED"), // QUEUED|SCANNING|FINALIZING|COMPLETED|PARTIAL_FAILURE|FAILED
    presetId: text("preset_id").notNull().default("intraday"),
    strategyVersion: text("strategy_version").notNull().default("v3"),
    provider: text("provider"),
    signalTimeframes: jsonb("signal_timeframes").notNull().default(["15m", "1h", "4h"]),
    totalPairs: integer("total_pairs").notNull().default(0),
    totalTasks: integer("total_tasks").notNull().default(0),
    completedTasks: integer("completed_tasks").notNull().default(0),
    successfulTasks: integer("successful_tasks").notNull().default(0),
    failedTasks: integer("failed_tasks").notNull().default(0),
    processingTasks: integer("processing_tasks").notNull().default(0),
    completedPairs: integer("completed_pairs").notNull().default(0),
    signalsDetected: integer("signals_detected").notNull().default(0),
    progressPct: doublePrecision("progress_pct").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    nextScheduledAt: timestamp("next_scheduled_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    errorMessage: text("error_message"),
  },
  (t) => [index("scan_jobs_started_idx").on(t.startedAt), index("scan_jobs_status_idx").on(t.status)],
);

/** One row per (pair, timeframe) analysis task inside a scan job. */
export const scanTasks = pgTable(
  "scan_tasks",
  {
    id: serial("id").primaryKey(),
    scanJobId: integer("scan_job_id").notNull(),
    symbol: text("symbol").notNull(),
    exchange: text("exchange").notNull().default("BINANCE"),
    timeframe: text("timeframe").notNull(),
    rank: integer("rank"),
    status: text("status").notNull().default("PENDING"), // PENDING|PROCESSING|COMPLETED|FAILED
    signalAction: text("signal_action"),
    score: integer("score"),
    rating: text("rating"),
    entryStatus: text("entry_status"),
    /** Condition checklist of the best candidate, for the setup board. */
    detail: jsonb("detail"),
    cached: boolean("cached").notNull().default(false),
    durationMs: integer("duration_ms"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("scan_tasks_job_idx").on(t.scanJobId),
    uniqueIndex("scan_tasks_job_symbol_tf_idx").on(t.scanJobId, t.symbol, t.timeframe),
    index("scan_tasks_status_idx").on(t.status),
  ],
);

/** Per-indicator snapshot at detection time (audit of what generated the signal). */
export const signalIndicatorSnapshots = pgTable(
  "signal_indicator_snapshots",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull(),
    indicatorName: text("indicator_name").notNull(),
    direction: text("direction"),
    indicatorValue: doublePrecision("indicator_value"),
    confirmationStatus: text("confirmation_status").notNull(), // CONFIRMED|PENDING|FAILED
    rawValue: jsonb("raw_value"),
    calculationTimestamp: timestamp("calculation_timestamp", { withTimezone: true }).notNull().defaultNow(),
    strategyVersion: text("strategy_version").notNull().default("v3"),
  },
  (t) => [uniqueIndex("sis_signal_name_idx").on(t.signalId, t.indicatorName)],
);

/** Resolved outcome per signal with the exact evaluation method used. */
export const signalOutcomes = pgTable(
  "signal_outcomes",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull(),
    outcome: text("outcome").notNull(), // WIN|LOSS|EXPIRED|INVALIDATED|OPEN|AMBIGUOUS
    realizedR: doublePrecision("realized_r"),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    durationBars: integer("duration_bars"),
    evaluationMethod: text("evaluation_method").notNull().default("TP1_BEFORE_SL"),
    exchange: text("exchange").notNull().default("BINANCE"),
    isBacktest: boolean("is_backtest").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("signal_outcomes_signal_idx").on(t.signalId, t.evaluationMethod)],
);

/** Versioned trading presets (scalper / intraday / swing / custom). */
export const tradingPresets = pgTable(
  "trading_presets",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    builtIn: boolean("built_in").notNull().default(false),
    active: boolean("active").notNull().default(false),
    configuration: jsonb("configuration").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/** AI / MCP tool call audit trail (never logs credentials). */
export const aiToolAudit = pgTable(
  "ai_tool_audit",
  {
    id: serial("id").primaryKey(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
    toolName: text("tool_name").notNull(),
    requestStatus: text("request_status").notNull().default("OK"),
    executionDurationMs: integer("execution_duration_ms").notNull().default(0),
    source: text("source").notNull().default("mcp"),
    userId: text("user_id"),
    argsHash: text("args_hash"),
    errorMessage: text("error_message"),
    resultBytes: integer("result_bytes"),
  },
  (t) => [index("ai_tool_audit_ts_idx").on(t.timestamp)],
);

/** AI conversation turns (bounded, for context management). */
export const aiMessages = pgTable(
  "ai_messages",
  {
    id: serial("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    contextSignalId: text("context_signal_id"),
    toolCalls: jsonb("tool_calls"),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    model: text("model"),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_messages_session_idx").on(t.sessionId, t.createdAt)],
);
