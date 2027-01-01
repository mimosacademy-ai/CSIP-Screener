CREATE TABLE "agent_assessments" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"agent" text NOT NULL,
	"stance" text NOT NULL,
	"confidence" integer NOT NULL,
	"summary" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"concerns" jsonb NOT NULL,
	"output" jsonb,
	"engine" text NOT NULL,
	"fallback_reason" text,
	"model" text,
	"prompt_version" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_debates" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"trigger" text NOT NULL,
	"rounds" integer NOT NULL,
	"turns" jsonb NOT NULL,
	"ended_by" text NOT NULL,
	"summary" text NOT NULL,
	"engine" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"dedupe_key" text NOT NULL,
	"type" text NOT NULL,
	"subject" text,
	"detail" jsonb,
	"agents" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_memory" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"agent" text NOT NULL,
	"task_id" integer,
	"tf" text,
	"strategy_version" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"dataset" text NOT NULL,
	"config" jsonb,
	"period_from" timestamp with time zone,
	"period_to" timestamp with time zone,
	"results" jsonb,
	"interpretation" text,
	"status" text NOT NULL,
	"decision" text,
	"seen" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"agent" text NOT NULL,
	"job" text NOT NULL,
	"objective" text NOT NULL,
	"period_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"priority" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone,
	"strategy_version" text NOT NULL,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"duration_ms" integer
);
--> statement-breakpoint
CREATE TABLE "ai_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"context_signal_id" text,
	"tool_calls" jsonb,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"model" text,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_tool_audit" (
	"id" serial PRIMARY KEY NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"tool_name" text NOT NULL,
	"request_status" text DEFAULT 'OK' NOT NULL,
	"execution_duration_ms" integer DEFAULT 0 NOT NULL,
	"source" text DEFAULT 'mcp' NOT NULL,
	"user_id" text,
	"args_hash" text,
	"error_message" text,
	"result_bytes" integer
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"dedupe_key" text NOT NULL,
	"signal_id" text,
	"symbol" text,
	"type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"telegram_sent_at" timestamp with time zone,
	"telegram_ok" boolean
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backtest_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"params" jsonb NOT NULL,
	"symbols" jsonb NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error_message" text
);
--> statement-breakpoint
CREATE TABLE "backtest_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer,
	"symbol" text NOT NULL,
	"direction" text NOT NULL,
	"entry_tf" text NOT NULL,
	"period_days" integer NOT NULL,
	"sample_size" integer DEFAULT 0 NOT NULL,
	"sufficient_data" boolean DEFAULT false NOT NULL,
	"metrics" jsonb NOT NULL,
	"walk_forward" jsonb,
	"trades" jsonb,
	"preset_id" text,
	"strategy_version" text,
	"data_from_ms" bigint,
	"data_to_ms" bigint,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candles" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"tf" text NOT NULL,
	"open_time_ms" bigint NOT NULL,
	"close_time_ms" bigint NOT NULL,
	"open" double precision NOT NULL,
	"high" double precision NOT NULL,
	"low" double precision NOT NULL,
	"close" double precision NOT NULL,
	"volume" double precision DEFAULT 0 NOT NULL,
	"turnover" double precision DEFAULT 0 NOT NULL,
	"provider" text
);
--> statement-breakpoint
CREATE TABLE "exchanges" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"instrument" text DEFAULT 'USDT_PERPETUAL' NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"detail" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "health_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"component" text NOT NULL,
	"status" text NOT NULL,
	"detail" text,
	"data" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "improvement_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"baseline_id" text NOT NULL,
	"source" text NOT NULL,
	"pattern" text,
	"hypothesis" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"rule_change" jsonb NOT NULL,
	"affected" text NOT NULL,
	"expected_benefit" text NOT NULL,
	"disadvantages" text NOT NULL,
	"required_validation" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"symbol" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"exchange" text DEFAULT 'BYBIT' NOT NULL,
	"market_type" text DEFAULT 'USDT_PERPETUAL_LINEAR' NOT NULL,
	"base_coin" text NOT NULL,
	"quote_coin" text DEFAULT 'USDT' NOT NULL,
	"tick_size" double precision DEFAULT 0.0001 NOT NULL,
	"price_precision" integer DEFAULT 4 NOT NULL,
	"status" text DEFAULT 'Trading' NOT NULL,
	"turnover_24h" double precision DEFAULT 0 NOT NULL,
	"volume_24h" double precision DEFAULT 0 NOT NULL,
	"last_price" double precision,
	"price_change_pct_24h" double precision,
	"rank" integer DEFAULT 9999 NOT NULL,
	"history_ok" boolean DEFAULT false NOT NULL,
	"listed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"tf" text,
	"at" timestamp with time zone NOT NULL,
	"body" jsonb NOT NULL,
	"stored_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lifecycle_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"seq" integer NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"reason" text NOT NULL,
	"data" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"exchange" text NOT NULL,
	"instrument" text NOT NULL,
	"symbol" text NOT NULL,
	"tf" text NOT NULL,
	"candle_close_ms" bigint NOT NULL,
	"strategy_version" text NOT NULL,
	"data" jsonb NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_invocations" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent" text NOT NULL,
	"purpose" text NOT NULL,
	"signal_id" text,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_trades" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"strategy_version" text NOT NULL,
	"preset_id" text,
	"symbol" text NOT NULL,
	"v3_exchange" text,
	"v3_instrument_id" text,
	"v3_market_type" text,
	"v3_quote_currency" text,
	"v3_venue_pin" jsonb,
	"v3_signal_created_at_ms" bigint,
	"direction" text NOT NULL,
	"tf" text NOT NULL,
	"regime" text,
	"status" text NOT NULL,
	"equity_before" double precision NOT NULL,
	"risk_pct" double precision NOT NULL,
	"quantity" double precision NOT NULL,
	"planned_entry" double precision NOT NULL,
	"planned_stop" double precision NOT NULL,
	"planned_rr" double precision,
	"fill_price" double precision,
	"exit_price" double precision,
	"opened_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"outcome" text,
	"gross_pnl" double precision,
	"fees" double precision,
	"slippage" double precision,
	"funding" double precision,
	"net_pnl" double precision,
	"realized_r" double precision,
	"mfe_r" double precision,
	"mae_r" double precision,
	"ambiguous" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_experiments" (
	"id" serial PRIMARY KEY NOT NULL,
	"hypothesis_key" text NOT NULL,
	"kind" text NOT NULL,
	"hypothesis" text NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"phase" text DEFAULT 'SEARCH' NOT NULL,
	"priority" integer DEFAULT 5 NOT NULL,
	"strategy_version" text NOT NULL,
	"spec" jsonb NOT NULL,
	"units_done" integer DEFAULT 0 NOT NULL,
	"units_total" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"next_at" timestamp with time zone,
	"verdict" text,
	"result" jsonb,
	"error" text,
	"requested_by" text DEFAULT 'SYSTEM' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "research_units" (
	"id" serial PRIMARY KEY NOT NULL,
	"experiment_id" integer NOT NULL,
	"phase" text NOT NULL,
	"symbol" text NOT NULL,
	"data" jsonb NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "risk_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"allowed" boolean NOT NULL,
	"checks" jsonb NOT NULL,
	"size" jsonb,
	"account" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"preset_id" text DEFAULT 'intraday' NOT NULL,
	"strategy_version" text DEFAULT 'v3' NOT NULL,
	"provider" text,
	"signal_timeframes" jsonb DEFAULT '["15m","1h","4h"]'::jsonb NOT NULL,
	"total_pairs" integer DEFAULT 0 NOT NULL,
	"total_tasks" integer DEFAULT 0 NOT NULL,
	"completed_tasks" integer DEFAULT 0 NOT NULL,
	"successful_tasks" integer DEFAULT 0 NOT NULL,
	"failed_tasks" integer DEFAULT 0 NOT NULL,
	"processing_tasks" integer DEFAULT 0 NOT NULL,
	"completed_pairs" integer DEFAULT 0 NOT NULL,
	"signals_detected" integer DEFAULT 0 NOT NULL,
	"progress_pct" double precision DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"next_scheduled_at" timestamp with time zone,
	"duration_ms" integer,
	"market" jsonb,
	"error_message" text
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"trigger" text DEFAULT 'scheduler' NOT NULL,
	"kind" text DEFAULT 'MTF_SCAN' NOT NULL,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"provider" text,
	"pairs_selected" integer DEFAULT 0 NOT NULL,
	"pairs_scanned" integer DEFAULT 0 NOT NULL,
	"pairs_pending" integer DEFAULT 0 NOT NULL,
	"pairs_failed" integer DEFAULT 0 NOT NULL,
	"signals_detected" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	"error_message" text,
	"log" jsonb
);
--> statement-breakpoint
CREATE TABLE "scan_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"scan_job_id" integer NOT NULL,
	"symbol" text NOT NULL,
	"exchange" text DEFAULT 'BINANCE' NOT NULL,
	"timeframe" text NOT NULL,
	"rank" integer,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"signal_action" text,
	"score" integer,
	"rating" text,
	"entry_status" text,
	"detail" jsonb,
	"cached" boolean DEFAULT false NOT NULL,
	"duration_ms" integer,
	"error_message" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "signal_candidates" (
	"signal_id" text PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"exchange" text NOT NULL,
	"v3_exchange" text,
	"v3_instrument_id" text,
	"v3_venue_pin" jsonb,
	"direction" text NOT NULL,
	"tf" text NOT NULL,
	"state" text NOT NULL,
	"decision" text,
	"reasons" jsonb,
	"consensus" jsonb,
	"gates_passed" boolean DEFAULT false NOT NULL,
	"score" integer NOT NULL,
	"rating" text NOT NULL,
	"regime" text,
	"strategy_version" text NOT NULL,
	"preset_id" text,
	"snapshot_id" text,
	"evaluations" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal_config_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"config_id" text NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"actor" text NOT NULL,
	"note" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"tf" text NOT NULL,
	"parent_id" text,
	"patch" jsonb NOT NULL,
	"hash" text NOT NULL,
	"rules" text NOT NULL,
	"stage" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"evidence" jsonb,
	"run_id" text,
	"replaced_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "signal_indicator_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"indicator_name" text NOT NULL,
	"direction" text,
	"indicator_value" double precision,
	"confirmation_status" text NOT NULL,
	"raw_value" jsonb,
	"calculation_timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"strategy_version" text DEFAULT 'v3' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"tf" text NOT NULL,
	"direction" text NOT NULL,
	"grade" text NOT NULL,
	"score" integer NOT NULL,
	"strategy" text NOT NULL,
	"strategy_version" text NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"plan" jsonb NOT NULL,
	"state" jsonb NOT NULL,
	"read_to" bigint NOT NULL,
	"cost_pct" double precision NOT NULL,
	"status" text NOT NULL,
	"tp_hit" integer DEFAULT 0 NOT NULL,
	"r" double precision,
	"closed_at" timestamp with time zone,
	"late" boolean DEFAULT false NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"regime" text,
	"config_id" text,
	"context" jsonb
);
--> statement-breakpoint
CREATE TABLE "signal_outcomes" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"outcome" text NOT NULL,
	"realized_r" double precision,
	"triggered_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"duration_bars" integer,
	"evaluation_method" text DEFAULT 'TP1_BEFORE_SL' NOT NULL,
	"exchange" text DEFAULT 'BINANCE' NOT NULL,
	"is_backtest" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"symbol" text NOT NULL,
	"exchange" text DEFAULT 'BYBIT' NOT NULL,
	"provider" text,
	"market_type" text DEFAULT 'USDT_PERPETUAL_LINEAR' NOT NULL,
	"v3_exchange" text,
	"v3_instrument_id" text,
	"v3_market_type" text,
	"v3_quote_currency" text,
	"v3_venue_pin" jsonb,
	"v3_signal_created_at_ms" bigint,
	"direction" text NOT NULL,
	"entry_tf" text NOT NULL,
	"status" text DEFAULT 'SETUP_DETECTED' NOT NULL,
	"candle_open_time_ms" bigint NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"last_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"trigger_type" text DEFAULT 'BREAKOUT' NOT NULL,
	"trigger_price" double precision NOT NULL,
	"entry_zone_low" double precision NOT NULL,
	"entry_zone_high" double precision NOT NULL,
	"entry_price" double precision,
	"current_price" double precision,
	"stop_loss" double precision NOT NULL,
	"invalidation_level" double precision NOT NULL,
	"tp1" double precision NOT NULL,
	"tp2" double precision NOT NULL,
	"tp3" double precision NOT NULL,
	"rr_tp1" double precision NOT NULL,
	"rr_tp2" double precision NOT NULL,
	"rr_tp3" double precision NOT NULL,
	"risk_per_unit" double precision NOT NULL,
	"sl_source" text,
	"indicators" jsonb NOT NULL,
	"score_breakdown" jsonb NOT NULL,
	"gates" jsonb NOT NULL,
	"reasons" jsonb NOT NULL,
	"mtf" jsonb NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"rating" text DEFAULT 'D' NOT NULL,
	"entry_status" text,
	"preset_id" text,
	"strategy_version" text DEFAULT 'v3' NOT NULL,
	"anchor_time_ms" bigint,
	"net_rr" double precision,
	"btc_alignment" text,
	"trail_distance" double precision,
	"max_hold_ms" bigint,
	"funding_rate" double precision,
	"expires_at" timestamp with time zone,
	"triggered_at" timestamp with time zone,
	"historical_win_rate" double precision,
	"historical_sample_size" integer,
	"historical_period_days" integer,
	"historical_reference" jsonb,
	"tp1_hit_at" timestamp with time zone,
	"tp2_hit_at" timestamp with time zone,
	"tp3_hit_at" timestamp with time zone,
	"sl_hit_at" timestamp with time zone,
	"exit_at" timestamp with time zone,
	"exit_reason" text,
	"exit_price" double precision,
	"realized_r" double precision,
	"max_favorable_r" double precision,
	"max_adverse_r" double precision,
	"fee_cost" double precision
);
--> statement-breakpoint
CREATE TABLE "strategy_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "strategy_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"parent_id" text,
	"stage" text NOT NULL,
	"params" jsonb NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tf_analyses" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"tf" text NOT NULL,
	"candle_open_time_ms" bigint NOT NULL,
	"direction" text DEFAULT 'NEUTRAL' NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"indicators" jsonb NOT NULL,
	"provider" text,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" text NOT NULL,
	"kind" text NOT NULL,
	"strategy_version" text NOT NULL,
	"original" jsonb NOT NULL,
	"evaluation" jsonb NOT NULL,
	"answers" jsonb NOT NULL,
	"conference" jsonb NOT NULL,
	"patterns" jsonb NOT NULL,
	"engine" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trader_trades" (
	"id" text PRIMARY KEY NOT NULL,
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"tf" text NOT NULL,
	"direction" text NOT NULL,
	"grade" text NOT NULL,
	"score" integer NOT NULL,
	"strategy" text NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"rules" jsonb,
	"equity_before" double precision,
	"risk_usd" double precision,
	"quantity" double precision,
	"market_fill" double precision,
	"fill" double precision,
	"opened_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"outcome" text,
	"r" double precision,
	"net" double precision,
	"costs" double precision
);
--> statement-breakpoint
CREATE TABLE "trading_presets" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"built_in" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"configuration" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "validation_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"baseline_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"params" jsonb NOT NULL,
	"result" jsonb,
	"passed" boolean,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agent_assessments" ADD CONSTRAINT "agent_assessments_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_assessments" ADD CONSTRAINT "agent_assessments_snapshot_id_market_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."market_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_debates" ADD CONSTRAINT "agent_debates_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_debates" ADD CONSTRAINT "agent_debates_snapshot_id_market_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."market_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_version_id_strategy_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."strategy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_baseline_id_strategy_versions_id_fk" FOREIGN KEY ("baseline_id") REFERENCES "public"."strategy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_events" ADD CONSTRAINT "lifecycle_events_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_snapshots" ADD CONSTRAINT "market_snapshots_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_trades" ADD CONSTRAINT "paper_trades_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_decisions" ADD CONSTRAINT "risk_decisions_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_decisions" ADD CONSTRAINT "risk_decisions_snapshot_id_market_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."market_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_config_events" ADD CONSTRAINT "signal_config_events_config_id_signal_configs_id_fk" FOREIGN KEY ("config_id") REFERENCES "public"."signal_configs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strategy_events" ADD CONSTRAINT "strategy_events_version_id_strategy_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."strategy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_reviews" ADD CONSTRAINT "trade_reviews_signal_id_signal_candidates_signal_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signal_candidates"("signal_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "validation_runs" ADD CONSTRAINT "validation_runs_version_id_strategy_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."strategy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "validation_runs" ADD CONSTRAINT "validation_runs_baseline_id_strategy_versions_id_fk" FOREIGN KEY ("baseline_id") REFERENCES "public"."strategy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_assessments_once_idx" ON "agent_assessments" USING btree ("snapshot_id","agent");--> statement-breakpoint
CREATE INDEX "agent_assessments_signal_idx" ON "agent_assessments" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "agent_assessments_agent_idx" ON "agent_assessments" USING btree ("agent","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_debates_once_idx" ON "agent_debates" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "agent_debates_signal_idx" ON "agent_debates" USING btree ("signal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_events_key_idx" ON "agent_events" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "agent_events_at_idx" ON "agent_events" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memory_key_idx" ON "agent_memory" USING btree ("key");--> statement-breakpoint
CREATE INDEX "agent_memory_kind_idx" ON "agent_memory" USING btree ("kind","status","last_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tasks_key_idx" ON "agent_tasks" USING btree ("key");--> statement-breakpoint
CREATE INDEX "agent_tasks_queue_idx" ON "agent_tasks" USING btree ("status","next_at");--> statement-breakpoint
CREATE INDEX "agent_tasks_agent_idx" ON "agent_tasks" USING btree ("agent","created_at");--> statement-breakpoint
CREATE INDEX "ai_messages_session_idx" ON "ai_messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_tool_audit_ts_idx" ON "ai_tool_audit" USING btree ("timestamp");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_dedupe_idx" ON "alerts" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "alerts_created_idx" ON "alerts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "backtest_results_unique_idx" ON "backtest_results" USING btree ("symbol","direction","entry_tf","period_days");--> statement-breakpoint
CREATE INDEX "backtest_results_symbol_idx" ON "backtest_results" USING btree ("symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "candles_symbol_tf_open_idx" ON "candles" USING btree ("symbol","tf","open_time_ms");--> statement-breakpoint
CREATE INDEX "candles_lookup_idx" ON "candles" USING btree ("symbol","tf");--> statement-breakpoint
CREATE INDEX "health_events_at_idx" ON "health_events" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "improvement_proposals_version_idx" ON "improvement_proposals" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "instruments_rank_idx" ON "instruments" USING btree ("rank");--> statement-breakpoint
CREATE INDEX "lab_reports_kind_idx" ON "lab_reports" USING btree ("kind","at");--> statement-breakpoint
CREATE UNIQUE INDEX "lifecycle_events_seq_idx" ON "lifecycle_events" USING btree ("signal_id","seq");--> statement-breakpoint
CREATE INDEX "lifecycle_events_at_idx" ON "lifecycle_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "market_snapshots_signal_idx" ON "market_snapshots" USING btree ("signal_id","taken_at");--> statement-breakpoint
CREATE INDEX "model_invocations_at_idx" ON "model_invocations" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "paper_trades_signal_idx" ON "paper_trades" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "paper_trades_closed_idx" ON "paper_trades" USING btree ("status","closed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "research_hypothesis_idx" ON "research_experiments" USING btree ("hypothesis_key");--> statement-breakpoint
CREATE INDEX "research_status_idx" ON "research_experiments" USING btree ("status","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "research_units_idx" ON "research_units" USING btree ("experiment_id","phase","symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "risk_decisions_once_idx" ON "risk_decisions" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "risk_decisions_signal_idx" ON "risk_decisions" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "scan_jobs_started_idx" ON "scan_jobs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "scan_jobs_status_idx" ON "scan_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "scan_runs_started_idx" ON "scan_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "scan_tasks_job_idx" ON "scan_tasks" USING btree ("scan_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_tasks_job_symbol_tf_idx" ON "scan_tasks" USING btree ("scan_job_id","symbol","timeframe");--> statement-breakpoint
CREATE INDEX "scan_tasks_status_idx" ON "scan_tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "signal_candidates_updated_idx" ON "signal_candidates" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "signal_candidates_state_idx" ON "signal_candidates" USING btree ("state");--> statement-breakpoint
CREATE INDEX "signal_config_events_at_idx" ON "signal_config_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "signal_configs_tf_idx" ON "signal_configs" USING btree ("tf","stage");--> statement-breakpoint
CREATE UNIQUE INDEX "sis_signal_name_idx" ON "signal_indicator_snapshots" USING btree ("signal_id","indicator_name");--> statement-breakpoint
CREATE INDEX "signal_ledger_confirmed_idx" ON "signal_ledger" USING btree ("confirmed_at");--> statement-breakpoint
CREATE INDEX "signal_ledger_closed_idx" ON "signal_ledger" USING btree ("closed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "signal_outcomes_signal_idx" ON "signal_outcomes" USING btree ("signal_id","evaluation_method");--> statement-breakpoint
CREATE UNIQUE INDEX "signals_signal_id_idx" ON "signals" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "signals_symbol_idx" ON "signals" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "signals_status_idx" ON "signals" USING btree ("status");--> statement-breakpoint
CREATE INDEX "signals_score_idx" ON "signals" USING btree ("score");--> statement-breakpoint
CREATE INDEX "signals_rating_idx" ON "signals" USING btree ("rating");--> statement-breakpoint
CREATE INDEX "signals_entry_tf_idx" ON "signals" USING btree ("entry_tf");--> statement-breakpoint
CREATE INDEX "strategy_events_version_idx" ON "strategy_events" USING btree ("version_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "tf_analyses_unique_idx" ON "tf_analyses" USING btree ("symbol","tf","candle_open_time_ms");--> statement-breakpoint
CREATE INDEX "tf_analyses_symbol_idx" ON "tf_analyses" USING btree ("symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "trade_reviews_signal_idx" ON "trade_reviews" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "trade_reviews_at_idx" ON "trade_reviews" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "trader_trades_decided_idx" ON "trader_trades" USING btree ("decided_at");--> statement-breakpoint
CREATE INDEX "trader_trades_status_idx" ON "trader_trades" USING btree ("status");--> statement-breakpoint
CREATE INDEX "validation_runs_version_idx" ON "validation_runs" USING btree ("version_id","started_at");