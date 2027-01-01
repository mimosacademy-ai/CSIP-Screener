/**
 * Publication-time execution quotes for the live paper account.
 *
 * A live signal has no historical funding series at publication. Its quote therefore
 * uses the configured whole-trade funding allowance and says so explicitly. The
 * quote is stored in the approved market snapshot so a later monitor pass cannot
 * silently substitute newer settings, a different exchange, or a later market quote.
 */
import type { Snapshot } from "@/lib/agents/types";
import type { AppSettings } from "@/lib/config";
import {
  costBreakdown,
  type ExecutionCostQuote,
  type ExecutionSettings,
} from "./execution";
import type { FundingProjection } from "@/lib/v3/fundingV3";

export type LiveCostInput = {
  exchange: string;
  /** ATR as a percentage of price, measured on the signal candle. */
  atrPct?: number | null;
  /** Order-book spread as a percentage, measured at publication. */
  spreadPct?: number | null;
  /** Optional V3 per-venue funding projection (never labelled as actual funding). */
  fundingProjection?: FundingProjection;
  /** Optional V3 dynamic entry/exit leg quotes. */
  v3Legs?: { entryFeePct: number; exitFeePct: number; entrySlippagePct: number; exitSlippagePct: number };
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const quotedNumber = (value: unknown, name: string): number => {
  if (!finite(value)) throw new Error(`Stored cost quote has no finite ${name}`);
  return value;
};

/** Validate the complete quote before trusting JSON read back from a snapshot. */
export function isLiveCostQuote(value: unknown): value is ExecutionCostQuote {
  if (!value || typeof value !== "object") return false;
  const q = value as Record<string, unknown>;
  const required = ["totalPct", "feePct", "slippagePct", "fundingPct", "entryFeePct", "exitFeePct", "entrySlippagePct", "exitSlippagePct"];
  if (!required.every((key) => finite(q[key]))) return false;
  if ((q.feePct as number) < 0 || (q.slippagePct as number) < 0 || (q.entryFeePct as number) < 0 || (q.exitFeePct as number) < 0 || (q.entrySlippagePct as number) < 0 || (q.exitSlippagePct as number) < 0) return false;
  if (q.fundingSource !== undefined && !["HISTORICAL", "HYBRID", "ESTIMATED"].includes(String(q.fundingSource))) return false;
  if (q.fundingComplete !== undefined && typeof q.fundingComplete !== "boolean") return false;
  if (q.estimatedFundingWindows !== undefined && (typeof q.estimatedFundingWindows !== "number" || !Number.isSafeInteger(q.estimatedFundingWindows) || q.estimatedFundingWindows < 0)) return false;
  if (q.costBasis !== undefined && !["PUBLICATION_SNAPSHOT", "LEGACY_SNAPSHOT", "LEGACY_SETTINGS"].includes(String(q.costBasis))) return false;
  const tolerance = 1e-8;
  return Math.abs((q.totalPct as number) - ((q.feePct as number) + (q.slippagePct as number) + (q.fundingPct as number))) <= tolerance
    && Math.abs((q.feePct as number) - ((q.entryFeePct as number) + (q.exitFeePct as number))) <= tolerance
    && Math.abs((q.slippagePct as number) - ((q.entrySlippagePct as number) + (q.exitSlippagePct as number))) <= tolerance;
}

/**
 * Build the live quote from information available at the signal, never from a
 * later monitor bar. The funding allowance is an estimate, not observed funding.
 */
export function makeLiveCostQuote(s: ExecutionSettings, input: LiveCostInput): ExecutionCostQuote {
  if ((s.execution?.fundingMode ?? "HYBRID") === "HISTORICAL") {
    throw new Error("HISTORICAL funding mode requires a loaded funding result; a live snapshot cannot estimate it");
  }
  const atrPct = finite(input.atrPct) && input.atrPct >= 0 ? input.atrPct : undefined;
  const spreadPct = finite(input.spreadPct) && input.spreadPct >= 0 ? input.spreadPct : undefined;
  const quote = costBreakdown(s, {
    exchange: input.exchange,
    entryOrder: "LIMIT",
    exitOrder: "MARKET",
    volatilityPct: atrPct,
    entryVolatilityPct: atrPct,
    exitVolatilityPct: atrPct,
    spreadPct,
    entrySpreadPct: spreadPct,
    exitSpreadPct: spreadPct,
    fundingPct: input.fundingProjection?.costPct ?? s.fundingReservePct,
    fundingSource: "ESTIMATED",
    fundingComplete: input.fundingProjection ? input.fundingProjection.fallbackWindows === 0 && input.fundingProjection.expectedWindows > 0 : false,
    ...(input.fundingProjection ? { estimatedFundingWindows: input.fundingProjection.fallbackWindows + input.fundingProjection.predictedWindows } : {}),
  });
  const withV3 = input.v3Legs ? {
    ...quote,
    entryFeePct: input.v3Legs.entryFeePct,
    exitFeePct: input.v3Legs.exitFeePct,
    entrySlippagePct: input.v3Legs.entrySlippagePct,
    exitSlippagePct: input.v3Legs.exitSlippagePct,
    feePct: input.v3Legs.entryFeePct + input.v3Legs.exitFeePct,
    slippagePct: input.v3Legs.entrySlippagePct + input.v3Legs.exitSlippagePct,
  } : quote;
  return {
    ...withV3,
    totalPct: withV3.feePct + withV3.slippagePct + withV3.fundingPct,
    costBasis: "PUBLICATION_SNAPSHOT",
  };
}

/** Settings captured in a snapshot, including execution overrides when present. */
function snapshotSettings(s: AppSettings, snap: Snapshot): ExecutionSettings {
  const costs = snap.basis?.costs;
  if (!costs) return s;
  return {
    feeRatePct: quotedNumber(costs.feeRatePct, "feeRatePct"),
    slippagePct: quotedNumber(costs.slippagePct, "slippagePct"),
    fundingReservePct: quotedNumber(costs.fundingReservePct, "fundingReservePct"),
    execution: costs.execution,
  };
}

/**
 * Read the exact publication quote. Older snapshots without one are reconstructed
 * from their own saved flow/settings and marked as legacy; malformed quotes and
 * historical-only modes are refused rather than silently replaced with a cheaper one.
 */
export function quoteFromSnapshot(s: AppSettings, data: unknown, options: { requireSavedBasis?: boolean } = {}): { quote: ExecutionCostQuote; legacy: boolean } {
  if (!data || typeof data !== "object") throw new Error("Approved market snapshot is missing its cost basis");
  const snap = data as Snapshot;
  const costs = snap.basis?.costs;
  if (options.requireSavedBasis && !costs) throw new Error("Approved snapshot has no saved cost basis");
  if (costs?.error) throw new Error(costs.error);
  if (costs?.quote !== undefined) {
    if (!isLiveCostQuote(costs.quote) || !costs.quote.fundingSource || !costs.quote.costBasis) {
      throw new Error("Approved snapshot contains an invalid execution cost quote or missing provenance");
    }
    return { quote: costs.quote, legacy: costs.quote.costBasis.startsWith("LEGACY") };
  }
  if (!snap.exchange || !snap.setup || !Number.isFinite(snap.setup.atrPct)) {
    throw new Error("Approved snapshot lacks the inputs needed for a live cost quote");
  }
  const quote = makeLiveCostQuote(snapshotSettings(s, snap), {
    exchange: snap.exchange,
    atrPct: snap.setup.atrPct,
    spreadPct: snap.flow?.spreadPct,
  });
  return { quote: { ...quote, costBasis: costs ? "LEGACY_SNAPSHOT" : "LEGACY_SETTINGS" }, legacy: true };
}
