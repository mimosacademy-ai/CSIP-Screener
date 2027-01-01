import type { MarketProvider } from "./types";
import { binanceV3Observations, bybitV3Observations, type AggressorFlowResult, type LiquidationResult, type OpenInterestResult } from "./v3Exchange";

export type ProductionVenueEvidence = {
  origin: "LIVE_PROVIDER" | "RECORDED_PROVIDER" | "SYNTHETIC_FIXTURE";
  openInterest: OpenInterestResult | null;
  aggressorFlow: AggressorFlowResult | null;
  liquidations: LiquidationResult | null;
};

const pending = new Map<string, Promise<ProductionVenueEvidence>>();

/**
 * Deterministic, explicitly labelled seam for offline E2E fixtures. Test code
 * may install a transport that returns venue-shaped observations, but the seam
 * can never supply `LIVE_PROVIDER` evidence: fixture data stays labelled
 * `SYNTHETIC_FIXTURE`/`RECORDED_PROVIDER` and the approval path evaluates it in
 * research mode. Production code never installs a seam.
 */
export type VenueEvidenceSeam = (args: { exchange: string; symbol: string }) => Promise<ProductionVenueEvidence | null> | ProductionVenueEvidence | null;

let venueEvidenceSeam: VenueEvidenceSeam | null = null;

export function setVenueEvidenceSeamForTests(seam: VenueEvidenceSeam | null): void {
  if (seam !== null && process.env.CSIP_E2E_FIXTURE_EVIDENCE !== "1") {
    throw new Error("The deterministic venue-evidence seam is disabled unless CSIP_E2E_FIXTURE_EVIDENCE=1");
  }
  venueEvidenceSeam = seam;
}

async function readObservation<T>(read: () => Promise<T> | undefined): Promise<T | null> {
  try { return await read() ?? null; } catch { return null; }
}

/** One snapshot per in-flight venue/contract; constituent feeds fail independently. */
export function loadProductionVenueEvidence(args: { exchange: string; symbol: string }): Promise<ProductionVenueEvidence> {
  if (venueEvidenceSeam) {
    return Promise.resolve()
      .then(() => venueEvidenceSeam!(args))
      .then((evidence) => {
        if (evidence) {
          if (evidence.origin === "LIVE_PROVIDER") {
            throw new Error("A fixture evidence seam cannot impersonate LIVE_PROVIDER observations");
          }
          return evidence;
        }
        return loadLiveProductionVenueEvidence(args);
      });
  }
  return loadLiveProductionVenueEvidence(args);
}

function loadLiveProductionVenueEvidence({ exchange, symbol }: { exchange: string; symbol: string }): Promise<ProductionVenueEvidence> {
  const key = `${exchange}:${symbol}`;
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const adapter = /^[A-Z0-9]{2,28}USDT$/.test(symbol)
    ? exchange === "BINANCE" ? binanceV3Observations : exchange === "BYBIT" ? bybitV3Observations : undefined
    : undefined;
  const task = readProductionVenueEvidence(adapter, symbol, "LIVE_PROVIDER").finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

/** Collector used by the live loader and fixture transports (callers must label the origin). */
export async function readProductionVenueEvidence(
  adapter: Pick<MarketProvider, "getOpenInterestObservation" | "getAggressorFlowObservation" | "getLiquidationObservation"> | undefined,
  symbol: string,
  origin: ProductionVenueEvidence["origin"],
): Promise<ProductionVenueEvidence> {
  // Start a cold stream immediately, but capture its buffer only after REST requests finish.
  const args = { symbol };
  const start = readObservation(() => adapter?.getLiquidationObservation?.(args));
  const [openInterest, aggressorFlow] = await Promise.all([
    readObservation(() => adapter?.getOpenInterestObservation?.({ ...args, limit: 4 })),
    readObservation(() => adapter?.getAggressorFlowObservation?.({ ...args, limit: 500 })),
  ]);
  await start;
  const liquidations = await readObservation(() => adapter?.getLiquidationObservation?.(args));
  return { origin, openInterest, aggressorFlow, liquidations };
}
