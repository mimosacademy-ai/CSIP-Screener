/**
 * Deterministic, explicitly labelled venue-evidence seam for the real
 * PostgreSQL E2E fixture (tests/e2e.test.mts).
 *
 * The E2E exchange is a stand-in: global fetch/WebSocket are disabled. This
 * seam builds venue-shaped native observations through the REAL Bybit V3
 * adapter (same parsing, bucketing, provenance and staleness code as
 * production), fed by a deterministic in-memory transport and socket. The
 * returned origin is always SYNTHETIC_FIXTURE — never LIVE_PROVIDER — so the
 * approval pipeline evaluates it in labelled research mode. It does not change
 * the 70-point threshold, the measured-weight minimum, or any veto.
 *
 * Timestamps are fixed offsets from the call's wall clock so the fixture stays
 * fresh whenever the E2E is run; the values themselves are constants.
 */
import {
  readProductionVenueEvidence,
  setVenueEvidenceSeamForTests,
  type ProductionVenueEvidence,
} from "../src/lib/providers/productionEvidence";
import { createBybitV3Adapter, type V3SocketLike, type V3Transport } from "../src/lib/providers/v3Exchange";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Strong LONG-aligned, internally consistent Bybit native observations. */
export async function syntheticBybitE2eEvidence(symbol: string): Promise<ProductionVenueEvidence> {
  const at = Date.now();
  // The liquidation stream rejects prints older than its connection time, so
  // the deterministic clock starts in the past and advances to "now".
  let clock = at - 12 * MINUTE;
  const lastOiHour = Math.floor(at / HOUR) * HOUR - HOUR;

  const transport: V3Transport = async <T,>(opts: { path: string }): Promise<T> => {
    const { path } = opts;
    if (path.endsWith("/v5/market/open-interest")) {
      return {
        retCode: 0,
        retMsg: "OK",
        result: {
          symbol,
          category: "linear",
          list: [
            { openInterest: "100000", timestamp: String(lastOiHour - HOUR) },
            { openInterest: "106000", timestamp: String(lastOiHour) },
          ],
        },
      } as T;
    }
    if (path.endsWith("/v5/market/recent-trade")) {
      return {
        retCode: 0,
        retMsg: "OK",
        result: {
          category: "linear",
          list: [
            { execId: "e1", symbol, side: "Buy", size: "20", time: String(at - 4000) },
            { execId: "e2", symbol, side: "Buy", size: "45", time: String(at - 3000) },
            { execId: "e3", symbol, side: "Buy", size: "33", time: String(at - 2000) },
            { execId: "e4", symbol, side: "Sell", size: "1", time: String(at - 1000) },
          ],
        },
      } as T;
    }
    throw new Error(`E2E evidence seam: unexpected endpoint ${path}`);
  };

  const socket: V3SocketLike = {
    send: () => undefined,
    close: () => undefined,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };

  const adapter = createBybitV3Adapter({ transport, now: () => clock, socketFactory: () => socket });
  // Prime the cold liquidation stream, then open it at the past clock.
  await adapter.getLiquidationObservation({ symbol });
  socket.onopen?.();

  const emitLiquidation = (side: "Buy" | "Sell", qty: string, ts: number) =>
    socket.onmessage?.({
      data: JSON.stringify({
        topic: `allLiquidation.${symbol}`,
        data: [{ s: symbol, S: side, v: qty, p: "50000", T: ts }],
      }),
    });

  // Short liquidations dominate (supports a LONG squeeze thesis), 10 and 5
  // minutes before the decision — outside the 60s taker-flow overlap window.
  clock = at - 10 * MINUTE;
  emitLiquidation("Sell", "900", clock - 1);
  emitLiquidation("Sell", "820", clock - 2);
  clock = at - 5 * MINUTE;
  emitLiquidation("Sell", "700", clock - 1);

  // REST observations are received at the decision clock.
  clock = at;
  const evidence = await readProductionVenueEvidence(adapter, symbol, "SYNTHETIC_FIXTURE");
  adapter.liquidationStream.stop();
  return evidence;
}

/** Install the seam for the duration of the E2E process. */
export function installE2eVenueEvidenceSeam(): void {
  process.env.CSIP_E2E_FIXTURE_EVIDENCE = "1";
  setVenueEvidenceSeamForTests(async ({ exchange, symbol }) => {
    if (exchange !== "BYBIT") return null;
    return syntheticBybitE2eEvidence(symbol);
  });
}
