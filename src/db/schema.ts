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
    /** V3.1 P0-E: immutable venue provenance; nullable for legacy rows. */
    v3Exchange: text("v3_exchange"),
    v3InstrumentId: text("v3_instrument_id"),
    v3MarketType: text("v3_market_type"),
    v3QuoteCurrency: text("v3_quote_currency"),
    v3VenuePin: jsonb("v3_venue_pin"),
    v3SignalCreatedAtMs: bigint("v3_signal_created_at_ms", { mode: "number" }),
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
    /** Longest holding time under the rules it was published with, so a later version cannot change it. */
    maxHoldMs: bigint("max_hold_ms", { mode: "number" }),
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
    /** Bitcoin and Ether at this scan, and why pairs were left out. */
    market: jsonb("market"),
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

/* ------------------------------------------------------------------ *
 * Agents, lifecycle, paper account and learning. Every table here was
 * added beside the existing ones; nothing older was changed or dropped.
 * ------------------------------------------------------------------ */

const at = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const exchanges = pgTable("exchanges", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  instrument: text("instrument").notNull().default("USDT_PERPETUAL"),
  role: text("role").notNull(),
  status: text("status").notNull(),
  detail: text("detail"),
  checkedAt: at("checked_at"),
});

/** Changes of state of the data feed, the scanner, the agents and the learning worker. */
export const healthEvents = pgTable(
  "health_events",
  {
    id: serial("id").primaryKey(),
    component: text("component").notNull(),
    status: text("status").notNull(),
    detail: text("detail"),
    data: jsonb("data"),
    at: at("at"),
  },
  (t) => [index("health_events_at_idx").on(t.at)],
);

/** One strategy version: the parameters it changes and how far it has been tested. */
export const strategyVersions = pgTable("strategy_versions", {
  id: text("id").primaryKey(),
  parentId: text("parent_id"),
  /** RESEARCH, PROPOSED, BACKTESTED, PAPER_VALIDATED, APPROVED, ACTIVE, RETIRED or REJECTED. */
  stage: text("stage").notNull(),
  /** Whitelisted parameters that differ from the rules in the code. */
  params: jsonb("params").notNull(),
  note: text("note"),
  createdAt: at("created_at"),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
});

/** Every change of stage, and who made it. Rows are only ever added. */
export const strategyEvents = pgTable(
  "strategy_events",
  {
    id: serial("id").primaryKey(),
    versionId: text("version_id").notNull().references(() => strategyVersions.id),
    fromStage: text("from_stage"),
    toStage: text("to_stage").notNull(),
    /** SYSTEM for test results, USER for approvals, activations and rollbacks. */
    actor: text("actor").notNull(),
    note: text("note"),
    at: at("at"),
  },
  (t) => [index("strategy_events_version_idx").on(t.versionId, t.at)],
);

/** A setup from the moment the screen finds it. Shares its id with the signal it may become. */
export const signalCandidates = pgTable(
  "signal_candidates",
  {
    signalId: text("signal_id").primaryKey(),
    symbol: text("symbol").notNull(),
    exchange: text("exchange").notNull(),
    /** V3.1 P0-E: immutable venue pin snapshot. */
    v3Exchange: text("v3_exchange"),
    v3InstrumentId: text("v3_instrument_id"),
    v3VenuePin: jsonb("v3_venue_pin"),
    direction: text("direction").notNull(),
    tf: text("tf").notNull(),
    state: text("state").notNull(),
    /** APPROVED, WATCHLIST, REJECTED or WAIT_FOR_CONFIRMATION. */
    decision: text("decision"),
    reasons: jsonb("reasons"),
    /** Counts for, against and neutral, and the average confidence of each side. */
    consensus: jsonb("consensus"),
    gatesPassed: boolean("gates_passed").notNull().default(false),
    score: integer("score").notNull(),
    rating: text("rating").notNull(),
    regime: text("regime"),
    strategyVersion: text("strategy_version").notNull(),
    presetId: text("preset_id"),
    snapshotId: text("snapshot_id"),
    evaluations: integer("evaluations").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: at("created_at"),
    updatedAt: at("updated_at"),
  },
  (t) => [index("signal_candidates_updated_idx").on(t.updatedAt), index("signal_candidates_state_idx").on(t.state)],
);

/** What the agents saw. Never updated, so a decision can be reconstructed without later information. */
export const marketSnapshots = pgTable(
  "market_snapshots",
  {
    id: text("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    exchange: text("exchange").notNull(),
    instrument: text("instrument").notNull(),
    symbol: text("symbol").notNull(),
    tf: text("tf").notNull(),
    candleCloseMs: bigint("candle_close_ms", { mode: "number" }).notNull(),
    strategyVersion: text("strategy_version").notNull(),
    data: jsonb("data").notNull(),
    takenAt: at("taken_at"),
  },
  (t) => [index("market_snapshots_signal_idx").on(t.signalId, t.takenAt)],
);

export const agentAssessments = pgTable(
  "agent_assessments",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    snapshotId: text("snapshot_id").notNull().references(() => marketSnapshots.id),
    agent: text("agent").notNull(),
    stance: text("stance").notNull(),
    confidence: integer("confidence").notNull(),
    summary: text("summary").notNull(),
    evidence: jsonb("evidence").notNull(),
    concerns: jsonb("concerns").notNull(),
    output: jsonb("output"),
    /** RULES or CLAUDE. */
    engine: text("engine").notNull(),
    /** Why the rule engine answered when Claude was meant to. */
    fallbackReason: text("fallback_reason"),
    model: text("model"),
    promptVersion: text("prompt_version").notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [
    uniqueIndex("agent_assessments_once_idx").on(t.snapshotId, t.agent),
    index("agent_assessments_signal_idx").on(t.signalId),
    index("agent_assessments_agent_idx").on(t.agent, t.createdAt),
  ],
);

export const agentDebates = pgTable(
  "agent_debates",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    snapshotId: text("snapshot_id").notNull().references(() => marketSnapshots.id),
    trigger: text("trigger").notNull(),
    rounds: integer("rounds").notNull(),
    turns: jsonb("turns").notNull(),
    /** RESOLVED, NO_CHANGE, ROUND_LIMIT or TIMEOUT. */
    endedBy: text("ended_by").notNull(),
    summary: text("summary").notNull(),
    engine: text("engine").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [uniqueIndex("agent_debates_once_idx").on(t.snapshotId), index("agent_debates_signal_idx").on(t.signalId)],
);

export const riskDecisions = pgTable(
  "risk_decisions",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    snapshotId: text("snapshot_id").notNull().references(() => marketSnapshots.id),
    allowed: boolean("allowed").notNull(),
    checks: jsonb("checks").notNull(),
    size: jsonb("size"),
    account: jsonb("account").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [uniqueIndex("risk_decisions_once_idx").on(t.snapshotId), index("risk_decisions_signal_idx").on(t.signalId)],
);

/** Every state a setup went through. Rows are only ever added. */
export const lifecycleEvents = pgTable(
  "lifecycle_events",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    seq: integer("seq").notNull(),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    reason: text("reason").notNull(),
    data: jsonb("data"),
    at: at("at"),
  },
  (t) => [uniqueIndex("lifecycle_events_seq_idx").on(t.signalId, t.seq), index("lifecycle_events_at_idx").on(t.at)],
);

/** One simulated position per approved signal. A closed row is never changed again. */
export const paperTrades = pgTable(
  "paper_trades",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    strategyVersion: text("strategy_version").notNull(),
    presetId: text("preset_id"),
    symbol: text("symbol").notNull(),
    /** V3.1 P0-E: pinned exchange/instrument/sources; never substituted on failover. */
    v3Exchange: text("v3_exchange"),
    v3InstrumentId: text("v3_instrument_id"),
    v3MarketType: text("v3_market_type"),
    v3QuoteCurrency: text("v3_quote_currency"),
    v3VenuePin: jsonb("v3_venue_pin"),
    v3SignalCreatedAtMs: bigint("v3_signal_created_at_ms", { mode: "number" }),
    direction: text("direction").notNull(),
    tf: text("tf").notNull(),
    regime: text("regime"),
    /** PLANNED, OPEN, CLOSED, NOT_FILLED, or OVER_LIMIT when the account was full and did not take the signal. */
    status: text("status").notNull(),
    equityBefore: doublePrecision("equity_before").notNull(),
    riskPct: doublePrecision("risk_pct").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    /** Prices the signal was made with. */
    plannedEntry: doublePrecision("planned_entry").notNull(),
    plannedStop: doublePrecision("planned_stop").notNull(),
    plannedRr: doublePrecision("planned_rr"),
    /** Prices the simulation assumes it traded at; empty when it never traded. */
    fillPrice: doublePrecision("fill_price"),
    exitPrice: doublePrecision("exit_price"),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    outcome: text("outcome"),
    grossPnl: doublePrecision("gross_pnl"),
    fees: doublePrecision("fees"),
    slippage: doublePrecision("slippage"),
    funding: doublePrecision("funding"),
    netPnl: doublePrecision("net_pnl"),
    realizedR: doublePrecision("realized_r"),
    mfeR: doublePrecision("mfe_r"),
    maeR: doublePrecision("mae_r"),
    ambiguous: boolean("ambiguous").notNull().default(false),
    createdAt: at("created_at"),
  },
  (t) => [uniqueIndex("paper_trades_signal_idx").on(t.signalId), index("paper_trades_closed_idx").on(t.status, t.closedAt)],
);

export const tradeReviews = pgTable(
  "trade_reviews",
  {
    id: serial("id").primaryKey(),
    signalId: text("signal_id").notNull().references(() => signalCandidates.signalId),
    /** EXECUTED, UNFILLED, EXPIRED, INVALIDATED or CANCELLED. */
    kind: text("kind").notNull(),
    strategyVersion: text("strategy_version").notNull(),
    /** What was known at the decision, with nothing later. */
    original: jsonb("original").notNull(),
    evaluation: jsonb("evaluation").notNull(),
    answers: jsonb("answers").notNull(),
    conference: jsonb("conference").notNull(),
    patterns: jsonb("patterns").notNull(),
    engine: text("engine").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [uniqueIndex("trade_reviews_signal_idx").on(t.signalId), index("trade_reviews_at_idx").on(t.createdAt)],
);

export const improvementProposals = pgTable(
  "improvement_proposals",
  {
    id: serial("id").primaryKey(),
    versionId: text("version_id").notNull().references(() => strategyVersions.id),
    baselineId: text("baseline_id").notNull().references(() => strategyVersions.id),
    /** AGENT when it came from reviews, USER when it was entered by hand. */
    source: text("source").notNull(),
    pattern: text("pattern"),
    hypothesis: text("hypothesis").notNull(),
    evidence: jsonb("evidence").notNull(),
    ruleChange: jsonb("rule_change").notNull(),
    affected: text("affected").notNull(),
    expectedBenefit: text("expected_benefit").notNull(),
    disadvantages: text("disadvantages").notNull(),
    requiredValidation: jsonb("required_validation").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [uniqueIndex("improvement_proposals_version_idx").on(t.versionId)],
);

export const validationRuns = pgTable(
  "validation_runs",
  {
    id: serial("id").primaryKey(),
    versionId: text("version_id").notNull().references(() => strategyVersions.id),
    baselineId: text("baseline_id").notNull().references(() => strategyVersions.id),
    /** HISTORY for the backtest suite, FORWARD for candles that closed after the proposal. */
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    progress: integer("progress").notNull().default(0),
    params: jsonb("params").notNull(),
    result: jsonb("result"),
    passed: boolean("passed"),
    error: text("error"),
    startedAt: at("started_at"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("validation_runs_version_idx").on(t.versionId, t.startedAt)],
);

/** Every call to the Claude API with its measured tokens and estimated price. */
export const modelInvocations = pgTable(
  "model_invocations",
  {
    id: serial("id").primaryKey(),
    agent: text("agent").notNull(),
    purpose: text("purpose").notNull(),
    signalId: text("signal_id"),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    status: text("status").notNull(),
    error: text("error"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    durationMs: integer("duration_ms").notNull(),
    createdAt: at("created_at"),
  },
  (t) => [index("model_invocations_at_idx").on(t.createdAt)],
);

/* ============================ INTELLIGENCE LAYER ============================ */

/** One question put to historical data. The hypothesis key makes asking the same one twice impossible. */
export const researchExperiments = pgTable(
  "research_experiments",
  {
    id: serial("id").primaryKey(),
    /** Kind, timeframe, rules, pairs and the week of the data: the same key means the same question. */
    hypothesisKey: text("hypothesis_key").notNull(),
    kind: text("kind").notNull(), // ABLATION|OPTIMIZE|SHADOW
    hypothesis: text("hypothesis").notNull(),
    status: text("status").notNull().default("QUEUED"), // QUEUED|RUNNING|PAUSED|DONE|FAILED|CANCELLED
    phase: text("phase").notNull().default("SEARCH"), // SEARCH|FINE|FINAL
    priority: integer("priority").notNull().default(5),
    strategyVersion: text("strategy_version").notNull(),
    /** Pairs, timeframe, period, split, settings and variants: enough to run it again. */
    spec: jsonb("spec").notNull(),
    unitsDone: integer("units_done").notNull().default(0),
    unitsTotal: integer("units_total").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    /** Nobody else may work on it before this time. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    nextAt: timestamp("next_at", { withTimezone: true }),
    verdict: text("verdict"), // CANDIDATE|INSUFFICIENT|REJECTED|WATCHING
    result: jsonb("result"),
    error: text("error"),
    requestedBy: text("requested_by").notNull().default("SYSTEM"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("research_hypothesis_idx").on(t.hypothesisKey), index("research_status_idx").on(t.status, t.priority)],
);

/** Trades of one pair in one phase. A unit that is stored is never computed again. */
export const researchUnits = pgTable(
  "research_units",
  {
    id: serial("id").primaryKey(),
    experimentId: integer("experiment_id").notNull(),
    phase: text("phase").notNull(),
    symbol: text("symbol").notNull(),
    data: jsonb("data").notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("research_units_idx").on(t.experimentId, t.phase, t.symbol)],
);

/** What the orchestrator was told and what it did about it. */
export const agentEvents = pgTable(
  "agent_events",
  {
    id: serial("id").primaryKey(),
    /** The same event cannot be recorded twice. */
    dedupeKey: text("dedupe_key").notNull(),
    type: text("type").notNull(),
    subject: text("subject"),
    detail: jsonb("detail"),
    /** Agents that were asked to act. */
    agents: jsonb("agents").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_events_key_idx").on(t.dedupeKey), index("agent_events_at_idx").on(t.at)],
);

/**
 * Every graded signal the scanner found on M15, H1 and H4, and how it ended, whether or not anybody traded it.
 * A row that has ended is never changed again, so a win rate cannot be improved afterwards by newer rules.
 */
export const signalLedger = pgTable(
  "signal_ledger",
  {
    /** Pair, timeframe, side and candle. Not the exchange: after a change of exchange the same signal is not counted twice. */
    id: text("id").primaryKey(),
    exchange: text("exchange").notNull(),
    symbol: text("symbol").notNull(),
    tf: text("tf").notNull(),
    direction: text("direction").notNull(),
    grade: text("grade").notNull(),
    score: integer("score").notNull(),
    strategy: text("strategy").notNull(),
    strategyVersion: text("strategy_version").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull(),
    plan: jsonb("plan").notNull(),
    state: jsonb("state").notNull(),
    /** End of the last candle it was followed with. */
    readTo: bigint("read_to", { mode: "number" }).notNull(),
    costPct: doublePrecision("cost_pct").notNull(),
    status: text("status").notNull(),
    tpHit: integer("tp_hit").notNull().default(0),
    /** Result after costs; null while it runs and for one that never filled. */
    r: doublePrecision("r"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** First written more than one candle after it formed: the server slept, or had just been updated. */
    late: boolean("late").notNull().default(false),
    recordedAt: at("recorded_at"),
    /** Kind of market when it was given, and the configuration that gave it (signal_configs). Null on rows from before these were kept. */
    regime: text("regime"),
    configId: text("config_id"),
    /** What was known when it was given: strategies, parts of the score, indicator values, costs. Written once and never changed. */
    context: jsonb("context"),
  },
  (t) => [index("signal_ledger_confirmed_idx").on(t.confirmedAt), index("signal_ledger_closed_idx").on(t.closedAt)],
);

/**
 * Every signal the simulated account of Trader Faez decided on, once, when it was seen: the trades it took and the ones
 * it left, with the reason. Nothing here is an order. Size and entry are fixed at the decision; the outcome is copied
 * from signal_ledger when the signal ends, and never changes after that.
 */
export const traderTrades = pgTable(
  "trader_trades",
  {
    /** The id of the signal in signal_ledger. */
    id: text("id").primaryKey(),
    exchange: text("exchange").notNull(),
    symbol: text("symbol").notNull(),
    tf: text("tf").notNull(),
    direction: text("direction").notNull(),
    grade: text("grade").notNull(),
    score: integer("score").notNull(),
    strategy: text("strategy").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull(),
    decidedAt: at("decided_at"),
    /** SKIPPED, WAITING for its entry, OPEN, CLOSED, NOT_FILLED, or UNKNOWN when its candles were never read again. */
    status: text("status").notNull(),
    /** Why it was left. Null for a trade. */
    reason: text("reason"),
    /** The rules it was decided with. */
    rules: jsonb("rules"),
    equityBefore: doublePrecision("equity_before"),
    riskUsd: doublePrecision("risk_usd"),
    quantity: doublePrecision("quantity"),
    /** Price paid when it was already in the entry zone at the decision. Null when the order had to wait. */
    marketFill: doublePrecision("market_fill"),
    fill: doublePrecision("fill"),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    outcome: text("outcome"),
    r: doublePrecision("r"),
    net: doublePrecision("net"),
    costs: doublePrecision("costs"),
  },
  (t) => [index("trader_trades_decided_idx").on(t.decidedAt), index("trader_trades_status_idx").on(t.status)],
);

/**
 * Every configuration of the graded signals there has been, for M15, H1 and H4 apart. The values of one are never
 * changed: another set of values is another row with another id.
 */
export const signalConfigs = pgTable(
  "signal_configs",
  {
    /** M15.0 is the rules in the code, M15.1 the first change to them that a study wanted followed. */
    id: text("id").primaryKey(),
    tf: text("tf").notNull(),
    parentId: text("parent_id"),
    /** Values, strategies and exclusions that differ from the rules in the code (lab/space.ts). */
    patch: jsonb("patch").notNull(),
    hash: text("hash").notNull(),
    /** Rules the results were measured with. It cannot run on others. */
    rules: text("rules").notNull(),
    /** SHADOW, ACTIVE, RETIRED or REJECTED. */
    stage: text("stage").notNull(),
    verdict: text("verdict").notNull(),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence"),
    runId: text("run_id"),
    /** What was active before it, to go back to. */
    replacedId: text("replaced_id"),
    createdAt: at("created_at"),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [index("signal_configs_tf_idx").on(t.tf, t.stage)],
);

/** Every change of stage, who made it and why. Rows are only ever added. */
export const signalConfigEvents = pgTable(
  "signal_config_events",
  {
    id: serial("id").primaryKey(),
    configId: text("config_id").notNull().references(() => signalConfigs.id),
    fromStage: text("from_stage"),
    toStage: text("to_stage").notNull(),
    /** LAB for the research job, SYSTEM for an automatic step, USER for the operator. */
    actor: text("actor").notNull(),
    note: text("note").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signal_config_events_at_idx").on(t.at)],
);

/** What the research job and the daily diagnosis found, as they reported it. */
export const labReports = pgTable(
  "lab_reports",
  {
    /** The kind and what it covers, so that the same report is stored once. */
    id: text("id").primaryKey(),
    /** STUDY, STATE or LEDGER. */
    kind: text("kind").notNull(),
    tf: text("tf"),
    at: timestamp("at", { withTimezone: true }).notNull(),
    body: jsonb("body").notNull(),
    storedAt: at("stored_at"),
  },
  (t) => [index("lab_reports_kind_idx").on(t.kind, t.at)],
);

/* ============================ AGENT OPERATIONS ============================ */

/** Work the agents do by the clock (lib/ops). The key holds the job and its period, so a period is worked on once, whatever restarts in between. */
export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: serial("id").primaryKey(),
    key: text("key").notNull(),
    agent: text("agent").notNull(),
    job: text("job").notNull(),
    objective: text("objective").notNull(),
    /** Start of the period it covers. */
    periodAt: timestamp("period_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("QUEUED"), // QUEUED|RUNNING|DONE|FAILED|REPLACED
    priority: integer("priority").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
    /** A task that is still running at this time was cut off, and may be taken again. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    strategyVersion: text("strategy_version").notNull(),
    /** What it found: the evidence that it ran. */
    result: jsonb("result"),
    error: text("error"),
    createdAt: at("created_at"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
  },
  (t) => [uniqueIndex("agent_tasks_key_idx").on(t.key), index("agent_tasks_queue_idx").on(t.status, t.nextAt), index("agent_tasks_agent_idx").on(t.agent, t.createdAt)],
);

/** What the agents know. Something seen, an idea, the result of a test and a decision are four kinds and never overwrite each other. */
export const agentMemory = pgTable(
  "agent_memory",
  {
    id: serial("id").primaryKey(),
    /** The same thing seen again is the same row, seen once more. */
    key: text("key").notNull(),
    kind: text("kind").notNull(), // OBSERVATION|HYPOTHESIS|RESULT|DECISION
    agent: text("agent").notNull(),
    taskId: integer("task_id"),
    tf: text("tf"),
    strategyVersion: text("strategy_version").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    /** Where the numbers come from: the ledger of this server, or a run of the lab. */
    dataset: text("dataset").notNull(),
    config: jsonb("config"),
    periodFrom: timestamp("period_from", { withTimezone: true }),
    periodTo: timestamp("period_to", { withTimezone: true }),
    results: jsonb("results"),
    interpretation: text("interpretation"),
    /** Of an idea: OPEN, PROMISING or REJECTED. Of the others: NOTED. */
    status: text("status").notNull(),
    decision: text("decision"),
    seen: integer("seen").notNull().default(1),
    createdAt: at("created_at"),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_memory_key_idx").on(t.key), index("agent_memory_kind_idx").on(t.kind, t.status, t.lastAt)],
);
