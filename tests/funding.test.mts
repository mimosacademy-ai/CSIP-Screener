/** Funding accounting and coverage fixtures; no network or database. Run: npm run test:funding */
import { DEFAULT_SETTINGS } from "../src/lib/config";
import { costBreakdown } from "../src/lib/engine/execution";
import { fundingCashflow, fundingCostDetails, fundingCostForMode, fundingWindowsBetween } from "../src/lib/engine/funding";
import { loadFundingHistory } from "../src/lib/engine/fundingHistory";
import { mergeRuns, summarize, type ReplayResult } from "../src/lib/engine/replay";
import { isLiveCostQuote, makeLiveCostQuote, quoteFromSnapshot } from "../src/lib/engine/liveCosting";
import type { Snapshot } from "../src/lib/agents/types";
import type { MarketProvider } from "../src/lib/providers/types";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++;
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const H = 8 * 3_600_000;
const from = Date.UTC(2027, 0, 1, 1);
const to = from + 17 * 3_600_000;
const at8 = from + 7 * 3_600_000;
const at16 = at8 + H;
const events = [{ fundingTimeMs: at8, rate: 0.0001 }, { fundingTimeMs: at16, rate: -0.0002 }];

check("settlement interval excludes entry and exit boundaries", fundingWindowsBetween(Date.UTC(2027, 0, 1), Date.UTC(2027, 0, 1, 8)).length === 0 && fundingWindowsBetween(Date.UTC(2027, 0, 1), Date.UTC(2027, 0, 1, 16)).length === 1);
const long = fundingCostDetails("LONG", events, from, to);
const short = fundingCostDetails("SHORT", events, from, to);
check("observed rates have the correct direction signs", long.complete && short.complete && near(long.costPct, -0.01) && near(short.costPct, 0.01), { long, short });
check("funding cashflow is a payment for a long and a rebate for a short", fundingCashflow("LONG", 1000, 0.0001) === -0.1 && fundingCashflow("SHORT", 1000, 0.0001) === 0.1);

const partial = fundingCostDetails("LONG", [events[0]], from, to, { missingWindowPct: 0.01 });
check("partial history prices every missing window and stays hybrid", !partial.complete && partial.knownWindows === 1 && partial.estimatedWindows === 1 && partial.source === "HYBRID" && near(partial.costPct, 0.02), partial);
let refused = false;
try { fundingCostDetails("LONG", [events[0]], from, to); } catch { refused = true; }
check("partial history without an estimate is refused", refused);
const estimated = fundingCostDetails("LONG", [], from, to, { fallbackPct: 0.05 });
check("legacy fallback is labelled estimated and covers all windows", !estimated.complete && estimated.estimatedWindows === 2 && near(estimated.costPct, 0.05), estimated);
let nonPositiveEstimateRefused = false;
try { fundingCostDetails("LONG", [events[0]], from, to, { missingWindowPct: 0 }); } catch { nonPositiveEstimateRefused = true; }
check("a missing settlement cannot be estimated as a zero-cost or negative rebate", nonPositiveEstimateRefused);
const perWindowWinsOverLegacyFallback = fundingCostDetails("LONG", [], from, to, { fallbackPct: 0.05, missingWindowPct: 0.01 });
check("a per-window estimate takes precedence over the legacy whole-trade reserve", near(perWindowWinsOverLegacyFallback.costPct, 0.02) && perWindowWinsOverLegacyFallback.estimatedWindows === 2, perWindowWinsOverLegacyFallback);

const duplicate = fundingCostDetails("LONG", [events[0], events[0], events[1]], from, to);
check("identical duplicate settlements do not double charge", duplicate.complete && near(duplicate.costPct, long.costPct), duplicate);
const conflicting = fundingCostDetails("LONG", [events[0], { ...events[0], rate: 0.009 }, events[1]], from, to, { missingWindowPct: 0.01 });
check("conflicting duplicate rates become an estimated missing window", !conflicting.complete && conflicting.estimatedWindows === 1 && near(conflicting.costPct, -0.01), conflicting);

const provider = (rows: unknown, withReader = true) => ({
  id: "TEST",
  ...(withReader ? { getFundingHistory: async () => rows } : {}),
} as unknown as MarketProvider);
const covered = await loadFundingHistory(provider(events), "ETHUSDT", from, to);
check("loader marks a fully observed settlement grid complete", covered.complete && covered.expectedWindows === 2 && covered.missingWindows === 0, covered);
const hole = await loadFundingHistory(provider([events[0]]), "ETHUSDT", from, to);
check("a nonempty but partial response is not complete", !hole.complete && hole.missingWindows === 1 && hole.events.length === 1, hole);
const conflictRows = [events[0], { ...events[0], rate: 0.009 }, events[1]];
const conflict = await loadFundingHistory(provider(conflictRows), "ETHUSDT", from, to);
check("loader does not hide conflicting settlement records", !conflict.complete && conflict.missingWindows === 1, conflict);
const noReader = await loadFundingHistory(provider([], false), "ETHUSDT", from, to);
check("a provider without a reader is explicitly incomplete", !noReader.complete && noReader.missingWindows === 2, noReader);
const emptyRange = await loadFundingHistory(provider([], false), "ETHUSDT", from, from + 1000);
check("a range with no settlement needs no funding history", emptyRange.complete && emptyRange.expectedWindows === 0, emptyRange);

const estimatedMode = fundingCostForMode("LONG", events, from, to, { mode: "ESTIMATED", fallbackPct: 0.05, missingWindowPct: 0.01 });
check("estimated mode ignores observed rates", !estimatedMode.complete && estimatedMode.source === "ESTIMATED" && near(estimatedMode.costPct, 0.05), estimatedMode);
const historicalMode = fundingCostForMode("LONG", events, from, to, { mode: "HISTORICAL", fallbackPct: 0.05 });
check("historical mode uses complete observations only", historicalMode.complete && historicalMode.source === "HISTORICAL" && near(historicalMode.costPct, long.costPct), historicalMode);
let historicalGapRefused = false;
try { fundingCostForMode("LONG", [events[0]], from, to, { mode: "HISTORICAL", fallbackPct: 0.05, missingWindowPct: 0.01 }); } catch { historicalGapRefused = true; }
check("historical mode refuses a gap instead of hybridizing it", historicalGapRefused);

const quote = costBreakdown({ feeRatePct: 0.06, slippagePct: 0.03, fundingReservePct: 0.01, execution: { slippageVolatilityMultiplier: 1, slippageReferenceVolatilityPct: 0.5 } }, {
  entryVolatilityPct: 0.5, exitVolatilityPct: 1, fundingPct: -0.02, fundingSource: "HISTORICAL", fundingComplete: true,
});
check("entry and exit volatility are side-specific and rebates remain negative", near(quote.entrySlippagePct, 0.03) && near(quote.exitSlippagePct, 0.06) && near(quote.fundingPct, -0.02) && quote.fundingComplete === true, quote);

// Live paper costs come from the signal's own snapshot, not from whatever
// settings or order book happen to be present on a later monitor pass.
const liveSettings = {
  ...DEFAULT_SETTINGS,
  execution: {
    ...DEFAULT_SETTINGS.execution,
    feesByExchange: { OKX: { makerPct: 0.1, takerPct: 0.2 } },
    slippageVolatilityMultiplier: 1,
    slippageReferenceVolatilityPct: 0.5,
    slippageSpreadMultiplier: 1,
    slippageReferenceSpreadPct: 0.1,
  },
};
const liveQuote = makeLiveCostQuote(liveSettings, { exchange: "OKX", atrPct: 1, spreadPct: 0.2 });
check("live quote uses exchange fees and signal ATR/spread pressure", near(liveQuote.entryFeePct, 0.1) && near(liveQuote.exitFeePct, 0.2) && near(liveQuote.entrySlippagePct, 0.09) && near(liveQuote.exitSlippagePct, 0.09) && near(liveQuote.totalPct, 0.49), liveQuote);
check("live funding allowance is explicitly estimated and incomplete", liveQuote.fundingSource === "ESTIMATED" && liveQuote.fundingComplete === false && liveQuote.costBasis === "PUBLICATION_SNAPSHOT" && isLiveCostQuote(liveQuote), liveQuote);
const liveSnapshot = {
  exchange: "OKX", setup: { atrPct: 1 }, flow: { spreadPct: 0.2 },
  basis: { costs: { feeRatePct: 0.06, slippagePct: 0.03, fundingReservePct: 0.01, execution: liveSettings.execution, quote: liveQuote } },
} as Snapshot;
const laterSettings = { ...liveSettings, feeRatePct: 9, slippagePct: 9, fundingReservePct: 9, execution: { ...liveSettings.execution, feesByExchange: { OKX: { makerPct: 9, takerPct: 9 } } } };
const reread = quoteFromSnapshot(laterSettings, { ...liveSnapshot, flow: { spreadPct: 100 } });
check("monitor rereads the immutable publication quote, not later settings or flow", reread.quote.totalPct === liveQuote.totalPct && !reread.legacy, reread);
const legacySnapshot = { ...liveSnapshot, basis: { costs: { ...liveSnapshot.basis!.costs, quote: undefined } } } as Snapshot;
const legacyRead = quoteFromSnapshot(liveSettings, legacySnapshot);
check("an older snapshot is reconstructed and labeled legacy", legacyRead.legacy && legacyRead.quote.costBasis === "LEGACY_SNAPSHOT" && near(legacyRead.quote.totalPct, liveQuote.totalPct), legacyRead);
let missingBasisRefused = false;
try { quoteFromSnapshot(liveSettings, { exchange: "OKX", setup: { atrPct: 1 } }, { requireSavedBasis: true }); } catch { missingBasisRefused = true; }
check("monitor-style rereads refuse a snapshot with no saved cost basis", missingBasisRefused);
let malformedQuoteRefused = false;
try { quoteFromSnapshot(liveSettings, { ...liveSnapshot, basis: { costs: { ...liveSnapshot.basis!.costs, quote: { ...liveQuote, totalPct: 0 } } } }); } catch { malformedQuoteRefused = true; }
check("a malformed stored quote is refused instead of silently repriced", malformedQuoteRefused);
let liveHistoricalRefused = false;
try { makeLiveCostQuote({ ...liveSettings, execution: { ...liveSettings.execution, fundingMode: "HISTORICAL" } }, { exchange: "OKX" }); } catch { liveHistoricalRefused = true; }
check("historical-only funding cannot be invented for a live snapshot", liveHistoricalRefused);
const emptyRun = (): ReplayResult => ({ trades: [], signals: 0, unfilled: 0, openAtEnd: 0, setups: [], funnel: [], chance: null });
const incompleteRun = { ...emptyRun(), fundingComplete: false, fundingWarning: "one settlement is missing" };
const provenanceMetrics = summarize(incompleteRun, DEFAULT_SETTINGS, 0, H);
check("an incomplete loader result reaches stored replay assumptions", provenanceMetrics.fundingComplete === false && provenanceMetrics.fundingWarning === "one settlement is missing" && provenanceMetrics.assumptions.some((a) => a.includes("one settlement is missing")), provenanceMetrics);
const mergedProvenance = mergeRuns([incompleteRun, { ...emptyRun(), fundingComplete: true }]);
check("combined backtests retain incomplete funding provenance", mergedProvenance.fundingComplete === false && mergedProvenance.fundingWarning === "one settlement is missing", mergedProvenance);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
