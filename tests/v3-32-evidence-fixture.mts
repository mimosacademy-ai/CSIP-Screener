/** Deliberately synthetic, venue-shaped messages for deterministic engineering tests. */
import { readProductionVenueEvidence } from "../src/lib/providers/productionEvidence";
import { createBinanceV3Adapter, type V3SocketLike, type V3Transport } from "../src/lib/providers/v3Exchange";

export async function syntheticBinanceEvidence(atMs: number) {
  const hour = 3_600_000;
  const lastOi = Math.floor(atMs / hour) * hour - hour;
  const symbol = "BTCUSDT";
  const transport: V3Transport = async <T,>({ path }: Parameters<V3Transport>[0]) => {
    if (path.endsWith("openInterestHist")) return [
      { symbol, timestamp: lastOi - hour, sumOpenInterest: "100000" },
      { symbol, timestamp: lastOi, sumOpenInterest: "106000" },
    ] as T;
    if (path.endsWith("aggTrades")) return [
      { a: 1, T: atMs - 4000, q: "20", m: false },
      { a: 2, T: atMs - 3000, q: "45", m: false },
      { a: 3, T: atMs - 2000, q: "33", m: false },
      { a: 4, T: atMs - 1000, q: "1", m: true },
      { a: 5, T: atMs + 3000, q: "9999", m: true },
      { a: 6, T: atMs - 1000, q: "9999" },
    ] as T;
    throw new Error(`Unexpected synthetic endpoint: ${path}`);
  };
  const socket: V3SocketLike = { send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null };
  let now = atMs - 12 * 60_000;
  const adapter = createBinanceV3Adapter({ transport, now: () => now, socketFactory: () => socket });
  await adapter.getLiquidationObservation({ symbol });
  socket.onopen?.();
  const emit = (o: Record<string, unknown>, st = 1) => socket.onmessage?.({ data: JSON.stringify({ e: "forceOrder", st, o }) });
  now = atMs - 10 * 60_000;
  const short = { s: symbol, S: "BUY", T: now - 1, X: "FILLED", q: "900", z: "80", ap: "50000" };
  emit(short);
  emit(short); // Exact Binance duplicate cannot earn a second vote.
  emit({ ...short, S: "SELL", s: "ETHUSDT" });
  emit({ ...short, S: "SELL" }, 2);
  emit({ ...short, S: "SELL", X: "NEW" });
  emit({ ...short, S: "SELL", T: now + 1000 });
  emit({ ...short, S: "SELL", z: "-50" });
  now = atMs - 5 * 60_000;
  emit({ ...short, S: "SELL", z: "3", T: now - 1 });
  now = atMs;
  emit({ ...short, S: "SELL", z: "9999", T: now - 250 }); // Native but overlaps recent taker flow, excluded from the liquidation vote.
  const evidence = await readProductionVenueEvidence(adapter, symbol, "SYNTHETIC_FIXTURE");
  socket.onclose?.({});
  const afterGap = await adapter.getLiquidationObservation({ symbol });
  adapter.liquidationStream.stop();
  return { evidence, afterGap };
}
