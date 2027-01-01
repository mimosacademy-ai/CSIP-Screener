-- V3.1 additive migration: immutable venue pinning + distributed kill switch.
-- Safe against existing production data: all new columns are nullable and no
-- existing rows are rewritten. Backfill requires explicit venue verification.

ALTER TABLE "signals"
  ADD COLUMN IF NOT EXISTS "v3_exchange" text,
  ADD COLUMN IF NOT EXISTS "v3_instrument_id" text,
  ADD COLUMN IF NOT EXISTS "v3_market_type" text,
  ADD COLUMN IF NOT EXISTS "v3_quote_currency" text,
  ADD COLUMN IF NOT EXISTS "v3_venue_pin" jsonb,
  ADD COLUMN IF NOT EXISTS "v3_signal_created_at_ms" bigint;

ALTER TABLE "signal_candidates"
  ADD COLUMN IF NOT EXISTS "v3_exchange" text,
  ADD COLUMN IF NOT EXISTS "v3_instrument_id" text,
  ADD COLUMN IF NOT EXISTS "v3_venue_pin" jsonb;

ALTER TABLE "paper_trades"
  ADD COLUMN IF NOT EXISTS "v3_exchange" text,
  ADD COLUMN IF NOT EXISTS "v3_instrument_id" text,
  ADD COLUMN IF NOT EXISTS "v3_market_type" text,
  ADD COLUMN IF NOT EXISTS "v3_quote_currency" text,
  ADD COLUMN IF NOT EXISTS "v3_venue_pin" jsonb,
  ADD COLUMN IF NOT EXISTS "v3_signal_created_at_ms" bigint;

DO $$ BEGIN
  ALTER TABLE "signals" ADD CONSTRAINT "signals_v3_exchange_consistent"
    CHECK ("v3_exchange" IS NULL OR "v3_exchange" = "exchange");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "signals" ADD CONSTRAINT "signals_v3_venue_pin_complete"
    CHECK ("v3_venue_pin" IS NULL OR (
      "v3_exchange" IS NOT NULL AND "v3_instrument_id" IS NOT NULL
      AND "v3_market_type" IS NOT NULL AND "v3_quote_currency" IS NOT NULL
      AND "v3_signal_created_at_ms" IS NOT NULL
    ));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "paper_trades" ADD CONSTRAINT "paper_trades_v3_venue_pin_complete"
    CHECK ("v3_venue_pin" IS NULL OR (
      "v3_exchange" IS NOT NULL AND "v3_instrument_id" IS NOT NULL
      AND "v3_market_type" IS NOT NULL AND "v3_quote_currency" IS NOT NULL
      AND "v3_signal_created_at_ms" IS NOT NULL
    ));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "signals_v3_venue_idx" ON "signals" ("v3_exchange", "v3_instrument_id");
CREATE INDEX IF NOT EXISTS "paper_trades_v3_venue_idx" ON "paper_trades" ("v3_exchange", "v3_instrument_id");

CREATE TABLE IF NOT EXISTS "v3_kill_switch_state" (
  "id" integer PRIMARY KEY CHECK ("id" = 1),
  "active" boolean NOT NULL DEFAULT FALSE,
  "day_utc" bigint,
  "reason" text,
  "activated_at_ms" bigint,
  "triggering_equity" jsonb,
  "reset_at_ms" bigint,
  "reset_authorized_by" text,
  "activation_token" text,
  "version" bigint NOT NULL DEFAULT 1,
  "updated_at_ms" bigint NOT NULL
);

-- A strict reader must distinguish an inactive switch from a missing table/row.
INSERT INTO "v3_kill_switch_state" ("id", "active", "updated_at_ms")
VALUES (1, FALSE, 0)
ON CONFLICT ("id") DO NOTHING;

CREATE OR REPLACE FUNCTION v3_kill_switch_touch() RETURNS trigger AS $$
BEGIN
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  CREATE TRIGGER "v3_kill_switch_version" BEFORE UPDATE ON "v3_kill_switch_state"
    FOR EACH ROW EXECUTE FUNCTION v3_kill_switch_touch();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
