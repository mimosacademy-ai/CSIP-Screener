/**
 * Venue and account-tier fee schedule provider (V3.1 P0-C).
 *
 * Public endpoints do not expose an authenticated user's VIP tier, so account
 * tier information is accepted ONLY from explicit operator configuration.
 * Missing tier data degrades to a conservative configurable taker fallback,
 * never a fabricated VIP tier or maker rate. All schedules carry effective
 * dates, provenance and TTL expiry.
 */
import { BoundedCache } from "@/lib/v3/scannerPerformance";
import { fallbackSchedule, type FeeTier, type VenueFeeSchedule } from "@/lib/v3/fees";
import type { ExchangeId } from "@/lib/v3/types";

export type FeeScheduleOrigin = "PUBLIC_SCHEDULE" | "CONFIGURED_ACCOUNT_TIER" | "CONSERVATIVE_FALLBACK";

export type LoadedFeeSchedule = {
  schedule: VenueFeeSchedule;
  origin: FeeScheduleOrigin;
  loadedAtMs: number;
  expiresAtMs: number;
  effectiveDateMs: number | null;
  note: string;
};

export type FeeScheduleConfig = {
  /** TTL for loaded fee schedules, default 6 hours. */
  ttlMs?: number;
  /** Explicit operator-provided account tiers keyed by exchange. No credentials required. */
  accountTiers?: Record<string, { tierId: string; makerPct: number; takerPct: number; byInstrument?: FeeTier["byInstrument"] }>;
  /** Explicit operator override percentages applied to all classifications on a venue. */
  overrides?: Record<string, { makerPct?: number; takerPct?: number }>;
  now?: () => number;
};

/** Public baseline schedules documented as of 2026-01-01; always labelled as public baseline, not account-specific. */
const PUBLIC_BASELINE: Record<string, { makerPct: number; takerPct: number; source: string; effectiveDateMs: number }> = {
  BINANCE: { makerPct: 0.02, takerPct: 0.06, source: "BINANCE_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
  BYBIT: { makerPct: 0.02, takerPct: 0.055, source: "BYBIT_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
  OKX: { makerPct: 0.02, takerPct: 0.05, source: "OKX_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
  BITGET: { makerPct: 0.02, takerPct: 0.06, source: "BITGET_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
  GATE: { makerPct: 0.02, takerPct: 0.06, source: "GATE_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
  PIONEX: { makerPct: 0.05, takerPct: 0.05, source: "PIONEX_PUBLIC_FEE_SCHEDULE_BASELINE", effectiveDateMs: Date.UTC(2026, 0, 1) },
};

const DEFAULT_TTL_MS = 6 * 3_600_000;

function validRate(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

/** Validate parsed operator configuration; refuse malformed rates. */
export function validateFeeConfig(config: FeeScheduleConfig): void {
  for (const [exchange, tier] of Object.entries(config.accountTiers ?? {})) {
    if (!validRate(tier.makerPct) || !validRate(tier.takerPct)) {
      throw new Error(`Invalid fee rate configured for account tier on ${exchange}`);
    }
    for (const [inst, rates] of Object.entries(tier.byInstrument ?? {})) {
      if (!validRate(rates.makerPct) || !validRate(rates.takerPct)) {
        throw new Error(`Invalid instrument fee rate configured for ${exchange}:${inst}`);
      }
    }
  }
  for (const [exchange, ov] of Object.entries(config.overrides ?? {})) {
    if ((ov.makerPct !== undefined && !validRate(ov.makerPct)) || (ov.takerPct !== undefined && !validRate(ov.takerPct))) {
      throw new Error(`Invalid fee override configured for ${exchange}`);
    }
  }
}

/** Parse explicit operator configuration from V3_FEE_TIERS_JSON (no credentials). */
export function configFromEnv(now = Date.now): FeeScheduleConfig {
  const raw = process.env.V3_FEE_TIERS_JSON;
  if (!raw) return { now };
  try {
    const parsed = JSON.parse(raw) as FeeScheduleConfig;
    validateFeeConfig(parsed);
    return { ...parsed, now };
  } catch (err) {
    throw new Error(`V3_FEE_TIERS_JSON is invalid: ${(err as Error).message}`);
  }
}

export class VenueFeeProvider {
  private readonly cache: BoundedCache<string, LoadedFeeSchedule>;
  private readonly config: FeeScheduleConfig;

  constructor(config: FeeScheduleConfig = {}) {
    validateFeeConfig(config);
    this.config = config;
    this.cache = new BoundedCache<string, LoadedFeeSchedule>({
      ttlMs: config.ttlMs ?? DEFAULT_TTL_MS, maxEntries: 64, now: config.now ?? Date.now,
    });
  }

  /** Resolve a validated fee schedule with provenance and expiry. */
  load(args: {
    exchange: ExchangeId;
    instrumentId?: string;
    accountTierId?: string | null;
    /** Operator override for one quote, expressed as percent of notional. */
    overrides?: VenueFeeSchedule["accountOverrides"];
  }): LoadedFeeSchedule {
    const exchange = args.exchange.toUpperCase();
    const overrideKey = JSON.stringify(args.overrides ?? {});
    const key = `${exchange}|${args.accountTierId ?? ""}|${args.instrumentId ?? ""}|${overrideKey}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const now = this.config.now?.() ?? Date.now();
    const ttl = this.config.ttlMs ?? DEFAULT_TTL_MS;
    const account = this.config.accountTiers?.[exchange];
    const base = PUBLIC_BASELINE[exchange];
    const explicitTier = args.accountTierId ? account?.tierId === args.accountTierId : Boolean(account);

    let schedule: VenueFeeSchedule;
    let origin: FeeScheduleOrigin;
    let note: string;

    if (explicitTier && account) {
      const tier: FeeTier = {
        tierId: account.tierId, makerPct: account.makerPct, takerPct: account.takerPct,
        byInstrument: account.byInstrument, feeCurrency: "USDT",
        effectiveDateMs: base?.effectiveDateMs ?? null,
        source: "CONFIGURED_ACCOUNT_TIER",
      };
      schedule = { exchange, defaultTier: tier, tiers: { [tier.tierId]: tier }, accountTierId: tier.tierId, accountOverrides: args.overrides };
      origin = "CONFIGURED_ACCOUNT_TIER";
      note = "Explicit operator-configured account tier; no authenticated exchange data used";
    } else if (base) {
      const tier: FeeTier = {
        tierId: "PUBLIC_BASELINE", makerPct: base.makerPct, takerPct: base.takerPct,
        feeCurrency: "USDT", effectiveDateMs: base.effectiveDateMs, source: base.source,
      };
      schedule = { exchange, defaultTier: tier, accountOverrides: args.overrides };
      origin = "PUBLIC_SCHEDULE";
      note = args.accountTierId
        ? `Requested tier ${args.accountTierId} is not configured; conservative public taker baseline applied`
        : "Public baseline fee schedule; account VIP tier unknown";
    } else {
      schedule = fallbackSchedule(exchange, 0.1, 0.1);
      schedule.accountOverrides = args.overrides;
      origin = "CONSERVATIVE_FALLBACK";
      note = "No public fee schedule configured for venue; conservative 0.10% taker fallback";
    }
    // Explicit operator overrides are merged conservatively: never lower the
    // taker rate below the resolved baseline unless explicitly configured.
    const envOverride = this.config.overrides?.[exchange];
    if (envOverride) {
      if (envOverride.makerPct !== undefined) schedule.defaultTier.makerPct = envOverride.makerPct;
      if (envOverride.takerPct !== undefined) schedule.defaultTier.takerPct = envOverride.takerPct;
    }
    const loaded: LoadedFeeSchedule = {
      schedule, origin, loadedAtMs: now, expiresAtMs: now + ttl,
      effectiveDateMs: schedule.defaultTier.effectiveDateMs ?? null, note,
    };
    this.cache.set(key, loaded);
    return loaded;
  }

  invalidate(exchange?: ExchangeId): void {
    if (exchange) this.cache.invalidatePrefix(`${exchange.toUpperCase()}|`);
    else this.cache.clear();
  }

  get stats() { return this.cache.stats; }
}

const shared = globalThis as typeof globalThis & { __v3FeeProvider?: VenueFeeProvider };
export function sharedFeeProvider(): VenueFeeProvider {
  return (shared.__v3FeeProvider ??= new VenueFeeProvider(configFromEnv()));
}
export function configureFeeProvider(config: FeeScheduleConfig): VenueFeeProvider {
  return (shared.__v3FeeProvider = new VenueFeeProvider(config));
}
