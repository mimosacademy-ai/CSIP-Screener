/** Mocked funding-history pagination tests; no real exchange requests. */
import { binanceProvider } from "../src/lib/providers/binance";
import { bybitProvider } from "../src/lib/providers/bybit";
import { pionexProvider } from "../src/lib/providers/pionex";
import { okxProvider } from "../src/lib/providers/okx";
import { bitgetProvider } from "../src/lib/providers/bitget";
import { gateProvider } from "../src/lib/providers/gate";
import { loadFundingHistory } from "../src/lib/engine/fundingHistory";
import { resetLimits } from "../src/lib/providers/http";
import { createFundingPagination } from "../src/lib/providers/fundingPagination";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++;
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};
const H = 8 * 3_600_000;
const realFetch = globalThis.fetch;
const mock = (handler: (url: URL) => unknown) => {
  globalThis.fetch = (async (input: string | URL | Request) => new Response(JSON.stringify(handler(new URL(String(input)))), { status: 200, headers: { "content-type": "application/json" } })) as never;
};
const row = (time: number) => ({ fundingTime: time, fundingRate: "0.0001" });
const ratesAt = (rows: Array<{ fundingTimeMs: number; rate: number }>, time: number) =>
  rows.filter((r) => r.fundingTimeMs === time).map((r) => r.rate).sort((a, b) => a - b).join();

try {
  resetLimits();
  const binanceRows = Array.from({ length: 1001 }, (_, i) => row((i + 1) * H));
  let binanceCalls = 0;
  mock((url) => {
    if (url.pathname !== "/fapi/v1/fundingRate") throw new Error(`unexpected ${url.pathname}`);
    binanceCalls++;
    const start = Number(url.searchParams.get("startTime") ?? 0);
    const end = Number(url.searchParams.get("endTime") ?? 1001 * H);
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    return binanceRows.filter((r) => r.fundingTime >= start && r.fundingTime <= end).slice(0, limit);
  });
  const binance = await binanceProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 1001 * H, limit: 1001 });
  check("Binance follows the funding cursor beyond one 1000-row page", binanceCalls === 2 && binance.length === 1001 && binance[0].fundingTimeMs === H && binance.at(-1)?.fundingTimeMs === 1001 * H, { binanceCalls, length: binance.length });

  resetLimits();
  const bybitRows = Array.from({ length: 201 }, (_, i) => ({ fundingRate: "0.0001", fundingRateTimestamp: String((i + 1) * H) }));
  let bybitCalls = 0;
  mock((url) => {
    if (url.pathname !== "/v5/market/funding/history") throw new Error(`unexpected ${url.pathname}`);
    bybitCalls++;
    const start = Number(url.searchParams.get("startTime") ?? 0);
    const end = Number(url.searchParams.get("endTime") ?? 201 * H);
    const limit = Number(url.searchParams.get("limit") ?? 200);
    const list = bybitRows.filter((r) => Number(r.fundingRateTimestamp) >= start && Number(r.fundingRateTimestamp) <= end).sort((a, b) => Number(b.fundingRateTimestamp) - Number(a.fundingRateTimestamp)).slice(0, limit);
    return { retCode: 0, retMsg: "OK", result: { list } };
  });
  const bybit = await bybitProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 201 * H, limit: 201 });
  check("Bybit follows newest-first pages without losing the oldest record", bybitCalls === 2 && bybit.length === 201 && bybit[0].fundingTimeMs === H && bybit.at(-1)?.fundingTimeMs === 201 * H, { bybitCalls, length: bybit.length });

  resetLimits();
  const pionexRows = Array.from({ length: 501 }, (_, i) => ({ fundingRate: "0.0001", fundingTime: (i + 1) * H }));
  let pionexCalls = 0;
  mock((url) => {
    if (url.pathname !== "/api/v1/market/fundingRates") throw new Error(`unexpected ${url.pathname}`);
    pionexCalls++;
    const end = Number(url.searchParams.get("endTime") ?? 501 * H);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    const rates = pionexRows.filter((r) => r.fundingTime <= end).sort((a, b) => b.fundingTime - a.fundingTime).slice(0, limit);
    return { result: true, data: { rates } };
  });
  const pionex = await pionexProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 501 * H, limit: 501 });
  check("Pionex follows endTime pages and preserves the full range", pionexCalls === 2 && pionex.length === 501 && pionex[0].fundingTimeMs === H && pionex.at(-1)?.fundingTimeMs === 501 * H, { pionexCalls, length: pionex.length });

  resetLimits();
  const binanceDuplicateRows = [
    ...Array.from({ length: 999 }, () => row(H)),
    row(2 * H),
    ...Array.from({ length: 999 }, () => row(3 * H)),
    row(4 * H),
  ];
  let binanceDuplicateCalls = 0;
  mock((url) => {
    if (url.pathname !== "/fapi/v1/fundingRate") throw new Error(`unexpected ${url.pathname}`);
    binanceDuplicateCalls++;
    const start = Number(url.searchParams.get("startTime") ?? 0);
    const end = Number(url.searchParams.get("endTime") ?? 4 * H);
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    return binanceDuplicateRows.filter((r) => r.fundingTime >= start && r.fundingTime <= end).slice(0, limit);
  });
  const binanceDuplicates = await binanceProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: H, endMs: 4 * H, limit: 4 });
  check("Binance continues after duplicate rows at its cursor boundary", binanceDuplicateCalls === 2 && binanceDuplicates.length === 4 && binanceDuplicates.map((r) => r.fundingTimeMs).join() === [H, 2 * H, 3 * H, 4 * H].join(), { binanceDuplicateCalls, rows: binanceDuplicates });

  resetLimits();
  const bybitDuplicateRows = [
    ...Array.from({ length: 199 }, () => ({ fundingRate: "0.0001", fundingRateTimestamp: String(4 * H) })),
    { fundingRate: "0.0001", fundingRateTimestamp: String(3 * H) },
    ...Array.from({ length: 199 }, () => ({ fundingRate: "0.0001", fundingRateTimestamp: String(2 * H) })),
    { fundingRate: "0.0001", fundingRateTimestamp: String(H) },
  ];
  let bybitDuplicateCalls = 0;
  mock((url) => {
    if (url.pathname !== "/v5/market/funding/history") throw new Error(`unexpected ${url.pathname}`);
    bybitDuplicateCalls++;
    const start = Number(url.searchParams.get("startTime") ?? 0);
    const end = Number(url.searchParams.get("endTime") ?? 4 * H);
    const limit = Number(url.searchParams.get("limit") ?? 200);
    const list = bybitDuplicateRows.filter((r) => Number(r.fundingRateTimestamp) >= start && Number(r.fundingRateTimestamp) <= end).sort((a, b) => Number(b.fundingRateTimestamp) - Number(a.fundingRateTimestamp)).slice(0, limit);
    return { retCode: 0, retMsg: "OK", result: { list } };
  });
  const bybitDuplicates = await bybitProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: H, endMs: 4 * H, limit: 4 });
  check("Bybit does not stop on duplicate newest rows", bybitDuplicateCalls === 2 && bybitDuplicates.length === 4 && bybitDuplicates.map((r) => r.fundingTimeMs).join() === [H, 2 * H, 3 * H, 4 * H].join(), { bybitDuplicateCalls, rows: bybitDuplicates });

  resetLimits();
  const pionexDuplicateRows = [
    ...Array.from({ length: 499 }, () => ({ fundingRate: "0.0001", fundingTime: 5 * H })),
    { fundingRate: "0.0001", fundingTime: 4 * H },
    ...Array.from({ length: 499 }, () => ({ fundingRate: "0.0001", fundingTime: 3 * H })),
    { fundingRate: "0.0001", fundingTime: 2 * H },
  ];
  let pionexDuplicateCalls = 0;
  mock((url) => {
    if (url.pathname !== "/api/v1/market/fundingRates") throw new Error(`unexpected ${url.pathname}`);
    pionexDuplicateCalls++;
    const end = Number(url.searchParams.get("endTime") ?? 5 * H);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    const rates = pionexDuplicateRows.filter((r) => r.fundingTime <= end).sort((a, b) => b.fundingTime - a.fundingTime).slice(0, limit);
    return { result: true, data: { rates } };
  });
  const pionexDuplicates = await pionexProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 2 * H, endMs: 5 * H, limit: 4 });
  check("Pionex does not stop on duplicate newest rows", pionexDuplicateCalls === 2 && pionexDuplicates.length === 4 && pionexDuplicates.map((r) => r.fundingTimeMs).join() === [2 * H, 3 * H, 4 * H, 5 * H].join(), { pionexDuplicateCalls, rows: pionexDuplicates });

  resetLimits();
  mock((url) => {
    if (url.pathname !== "/api/v5/public/funding-rate") throw new Error(`unexpected ${url.pathname}`);
    return { code: "0", data: [{ fundingRate: "9", realizedRate: "0.0002", settFundingRate: "0.0003", settState: "settled" }] };
  });
  const okxCurrent = await okxProvider.getFundingRate!("BTCUSDT");
  check("OKX current cost uses the settled rate, never the predicted fundingRate", okxCurrent === 0.0003, { okxCurrent });

  resetLimits();
  const okxRows = Array.from({ length: 401 }, (_, i) => ({
    fundingTime: String((i + 1) * H), fundingRate: "9", realizedRate: "0.0001",
  }));
  let okxCalls = 0;
  const okxCursors: number[] = [];
  mock((url) => {
    if (url.pathname !== "/api/v5/public/funding-rate-history") throw new Error(`unexpected ${url.pathname}`);
    okxCalls++;
    const after = Number(url.searchParams.get("after"));
    const limit = Number(url.searchParams.get("limit") ?? 400);
    okxCursors.push(after);
    return { code: "0", data: okxRows.filter((r) => Number(r.fundingTime) < after).sort((a, b) => Number(b.fundingTime) - Number(a.fundingTime)).slice(0, limit) };
  });
  const okx = await okxProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 401 * H, limit: 401 });
  check("OKX follows the exclusive after cursor and uses realizedRate", okxCalls === 2 && okx.length === 401 && okx.every((r) => r.rate === 0.0001) && okxCursors[0] === 401 * H + 1 && okxCursors[1] === 2 * H && okx[0].fundingTimeMs === H && okx.at(-1)?.fundingTimeMs === 401 * H, { okxCalls, okxCursors, length: okx.length });

  resetLimits();
  const okxConflictRows = [
    ...Array.from({ length: 399 }, () => ({ fundingTime: String(2 * H), fundingRate: "9", realizedRate: "0.0001" })),
    { fundingTime: String(2 * H), fundingRate: "9", realizedRate: "0.0002" },
    { fundingTime: String(H), fundingRate: "9", realizedRate: "0.0001" },
  ];
  mock((url) => {
    if (url.pathname !== "/api/v5/public/funding-rate-history") throw new Error(`unexpected ${url.pathname}`);
    const after = Number(url.searchParams.get("after"));
    const limit = Number(url.searchParams.get("limit") ?? 400);
    return { code: "0", data: okxConflictRows.filter((r) => Number(r.fundingTime) < after).sort((a, b) => Number(b.fundingTime) - Number(a.fundingTime)).slice(0, limit) };
  });
  const okxConflict = await loadFundingHistory(okxProvider, "BTCUSDT", 0, 3 * H, 2);
  check("OKX conflicting realized rates remain an incomplete settlement window", !okxConflict.complete && okxConflict.missingWindows === 1 && okxConflict.events.length === 1 && okxConflict.events[0].fundingTimeMs === H, okxConflict);

  resetLimits();
  const bitgetRows = Array.from({ length: 101 }, (_, i) => ({ fundingTime: String((i + 1) * H), fundingRate: "0.0001" }));
  let bitgetCalls = 0;
  const bitgetPages: number[] = [];
  mock((url) => {
    if (url.pathname !== "/api/v2/mix/market/history-fund-rate") throw new Error(`unexpected ${url.pathname}`);
    bitgetCalls++;
    const pageNo = Number(url.searchParams.get("pageNo") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 100);
    bitgetPages.push(pageNo);
    return { code: "00000", msg: "success", data: bitgetRows.sort((a, b) => Number(b.fundingTime) - Number(a.fundingTime)).slice((pageNo - 1) * pageSize, pageNo * pageSize) };
  });
  const bitget = await bitgetProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 101 * H, limit: 101 });
  check("Bitget follows numbered pages without losing the oldest record", bitgetCalls === 2 && bitgetPages.join() === "1,2" && bitget.length === 101 && bitget[0].fundingTimeMs === H && bitget.at(-1)?.fundingTimeMs === 101 * H, { bitgetCalls, bitgetPages, length: bitget.length });

  resetLimits();
  const bitgetConflictRows = [
    ...Array.from({ length: 100 }, (_, i) => ({ fundingTime: String((101 - i) * H), fundingRate: "0.0001" })),
    { fundingTime: String(2 * H), fundingRate: "0.0002" },
    { fundingTime: String(H), fundingRate: "0.0001" },
  ];
  mock((url) => {
    if (url.pathname !== "/api/v2/mix/market/history-fund-rate") throw new Error(`unexpected ${url.pathname}`);
    const pageNo = Number(url.searchParams.get("pageNo") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 100);
    return { code: "00000", msg: "success", data: bitgetConflictRows.slice((pageNo - 1) * pageSize, pageNo * pageSize) };
  });
  const bitgetConflict = await loadFundingHistory(bitgetProvider, "BTCUSDT", 0, 102 * H, 101);
  check("Bitget conflicting page rows remain an incomplete settlement window", !bitgetConflict.complete && bitgetConflict.missingWindows === 1 && bitgetConflict.events.every((e) => e.fundingTimeMs !== 2 * H), bitgetConflict);

  resetLimits();
  const gateRows = Array.from({ length: 1001 }, (_, i) => ({ t: (i + 1) * H / 1000, r: "0.0001" }));
  let gateCalls = 0;
  const gateCursors: number[] = [];
  mock((url) => {
    if (url.pathname !== "/api/v4/futures/usdt/funding_rate") throw new Error(`unexpected ${url.pathname}`);
    gateCalls++;
    const from = Number(url.searchParams.get("from") ?? 0);
    const to = Number(url.searchParams.get("to"));
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    gateCursors.push(to);
    return gateRows.filter((r) => r.t >= from && r.t < to).sort((a, b) => b.t - a.t).slice(0, limit);
  });
  const gate = await gateProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 1001 * H, limit: 1001 });
  check("Gate follows exclusive second-based to cursors", gateCalls === 2 && gate.length === 1001 && gateCursors[0] === 1001 * H / 1000 + 1 && gateCursors[1] === 2 * H / 1000 && gate[0].fundingTimeMs === H && gate.at(-1)?.fundingTimeMs === 1001 * H, { gateCalls, gateCursors, length: gate.length });

  resetLimits();
  let longRangeLimit = 0;
  const captureProvider: typeof okxProvider = {
    ...okxProvider,
    getFundingHistory: async (args) => {
      longRangeLimit = args.limit ?? 0;
      return [];
    },
  };
  const longRange = await loadFundingHistory(captureProvider, "BTCUSDT", 0, 1002 * H);
  check("loading a long range does not truncate the default request at 1000 windows", longRange.expectedWindows === 1001 && longRangeLimit >= 1001 && !longRange.complete, { longRangeLimit, expected: longRange.expectedWindows });

  resetLimits();
  const gateConflictRows = [
    ...Array.from({ length: 999 }, () => ({ t: 2 * H / 1000, r: "0.0001" })),
    { t: 2 * H / 1000, r: "0.0002" },
    { t: H / 1000, r: "0.0001" },
  ];
  mock((url) => {
    if (url.pathname !== "/api/v4/futures/usdt/funding_rate") throw new Error(`unexpected ${url.pathname}`);
    const from = Number(url.searchParams.get("from") ?? 0);
    const to = Number(url.searchParams.get("to"));
    const limit = Number(url.searchParams.get("limit") ?? 1000);
    return gateConflictRows.filter((r) => r.t >= from && r.t < to).sort((a, b) => b.t - a.t).slice(0, limit);
  });
  const gateConflict = await loadFundingHistory(gateProvider, "BTCUSDT", 0, 3 * H, 2);
  check("Gate conflicting second-based rows remain an incomplete settlement window", !gateConflict.complete && gateConflict.missingWindows === 1 && gateConflict.events.length === 1 && gateConflict.events[0].fundingTimeMs === H, gateConflict);

  // Each of these fixtures has a full first page and a conflicting value on
  // the following page. The first page also contains a row beyond the selected
  // distinct-row boundary, so an implementation that stops at the limit misses it.
  resetLimits();
  let binanceCrossCalls = 0;
  const binanceCrossFirst = [...Array.from({ length: 998 }, () => row(H)), row(2 * H), row(3 * H)];
  mock(() => {
    binanceCrossCalls++;
    return binanceCrossCalls === 1 ? binanceCrossFirst : [{ ...row(2 * H), fundingRate: "0.0002" }];
  });
  const binanceCross = await binanceProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("Binance retains a conflict from the page after its distinct-row limit", binanceCrossCalls === 2 && ratesAt(binanceCross, 2 * H) === "0.0001,0.0002", { binanceCrossCalls, rows: binanceCross });

  resetLimits();
  let bybitCrossCalls = 0;
  const bybitCrossFirst = [
    ...Array.from({ length: 198 }, () => ({ fundingRate: "0.0001", fundingRateTimestamp: String(6 * H) })),
    { fundingRate: "0.0001", fundingRateTimestamp: String(5 * H) },
    { fundingRate: "0.0001", fundingRateTimestamp: String(4 * H) },
  ];
  mock(() => {
    bybitCrossCalls++;
    return bybitCrossCalls === 1
      ? { retCode: 0, retMsg: "OK", result: { list: bybitCrossFirst } }
      : { retCode: 0, retMsg: "OK", result: { list: [{ fundingRate: "0.0002", fundingRateTimestamp: String(5 * H) }] } };
  });
  const bybitCross = await bybitProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("Bybit retains a conflict from the page after its distinct-row limit", bybitCrossCalls === 2 && ratesAt(bybitCross, 5 * H) === "0.0001,0.0002", { bybitCrossCalls, rows: bybitCross });

  resetLimits();
  let pionexCrossCalls = 0;
  const pionexCrossFirst = [
    ...Array.from({ length: 498 }, () => ({ fundingRate: "0.0001", fundingTime: 6 * H })),
    { fundingRate: "0.0001", fundingTime: 5 * H },
    { fundingRate: "0.0001", fundingTime: 4 * H },
  ];
  mock(() => {
    pionexCrossCalls++;
    return pionexCrossCalls === 1
      ? { result: true, data: { rates: pionexCrossFirst } }
      : { result: true, data: { rates: [{ fundingRate: "0.0002", fundingTime: 5 * H }] } };
  });
  const pionexCross = await pionexProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("Pionex retains a conflict from the page after its distinct-row limit", pionexCrossCalls === 2 && ratesAt(pionexCross, 5 * H) === "0.0001,0.0002", { pionexCrossCalls, rows: pionexCross });

  resetLimits();
  let okxCrossCalls = 0;
  const okxCrossFirst = [
    ...Array.from({ length: 398 }, () => ({ fundingTime: String(6 * H), fundingRate: "9", realizedRate: "0.0001" })),
    { fundingTime: String(5 * H), fundingRate: "9", realizedRate: "0.0001" },
    { fundingTime: String(4 * H), fundingRate: "9", realizedRate: "0.0001" },
  ];
  mock(() => {
    okxCrossCalls++;
    return { code: "0", data: okxCrossCalls === 1 ? okxCrossFirst : [{ fundingTime: String(5 * H), fundingRate: "9", realizedRate: "0.0002" }] };
  });
  const okxCross = await okxProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("OKX retains a conflict from the page after its distinct-row limit", okxCrossCalls === 2 && ratesAt(okxCross, 5 * H) === "0.0001,0.0002", { okxCrossCalls, rows: okxCross });

  resetLimits();
  let bitgetCrossCalls = 0;
  const bitgetCrossFirst = [
    ...Array.from({ length: 98 }, () => ({ fundingTime: String(6 * H), fundingRate: "0.0001" })),
    { fundingTime: String(5 * H), fundingRate: "0.0001" },
    { fundingTime: String(4 * H), fundingRate: "0.0001" },
  ];
  mock(() => {
    bitgetCrossCalls++;
    return { code: "00000", msg: "success", data: bitgetCrossCalls === 1 ? bitgetCrossFirst : [{ fundingTime: String(5 * H), fundingRate: "0.0002" }] };
  });
  const bitgetCross = await bitgetProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("Bitget retains a conflict from the page after its distinct-row limit", bitgetCrossCalls === 2 && ratesAt(bitgetCross, 5 * H) === "0.0001,0.0002", { bitgetCrossCalls, rows: bitgetCross });

  resetLimits();
  let gateCrossCalls = 0;
  const gateCrossFirst = [
    ...Array.from({ length: 998 }, () => ({ t: 6 * H / 1000, r: "0.0001" })),
    { t: 5 * H / 1000, r: "0.0001" },
    { t: 4 * H / 1000, r: "0.0001" },
  ];
  mock(() => {
    gateCrossCalls++;
    return gateCrossCalls === 1 ? gateCrossFirst : [{ t: 5 * H / 1000, r: "0.0002" }];
  });
  const gateCross = await gateProvider.getFundingHistory!({ symbol: "BTCUSDT", startMs: 0, endMs: 6 * H, limit: 2 });
  check("Gate retains a conflict from the page after its distinct-row limit", gateCrossCalls === 2 && ratesAt(gateCross, 5 * H) === "0.0001,0.0002", { gateCrossCalls, rows: gateCross });

  const boundary = createFundingPagination(2);
  boundary.add([{ fundingTimeMs: H, rate: 0.0001 }, { fundingTimeMs: 2 * H, rate: 0.0001 }], 0);
  check("the distinct-row limit does not stop before the grace page", !boundary.stop(0, 1000, 1000));
  boundary.add([{ fundingTimeMs: H, rate: 0.0002 }, { fundingTimeMs: 3 * H, rate: 0.0001 }], 1);
  check("the grace page keeps a selected conflict but cannot exceed the distinct-row cap", boundary.stop(1, 1000, 1000) && boundary.rows().length === 3 && ratesAt(boundary.rows(), H) === "0.0001,0.0002" && !boundary.rows().some((r) => r.fundingTimeMs === 3 * H), boundary.rows());
  check("a short grace page also stops immediately", (() => { const p = createFundingPagination(1); p.add([{ fundingTimeMs: H, rate: 0.0001 }], 0); p.add([{ fundingTimeMs: H, rate: 0.0002 }], 1); return p.stop(1, 1, 1000); })());
} finally {
  globalThis.fetch = realFetch;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
