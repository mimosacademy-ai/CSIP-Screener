/** V3 backward-compatibility regression checks (offline). */
import "./env.mts";
import { readFileSync, readdirSync } from "node:fs";
import { suite, near } from "./v3-helpers.mts";
import { DEFAULT_SETTINGS, ratingForScore, PRODUCTION_SIGNAL_TIMEFRAMES, SIGNAL_TIMEFRAMES } from "../src/lib/config";
import { scoreSetup, NO_FLOW } from "../src/lib/engine/score";
import { roundTripCostPct, costBreakdown, feeRateFor } from "../src/lib/engine/execution";
import { fundingCostDetails } from "../src/lib/engine/funding";
import { makeLiveCostQuote, isLiveCostQuote } from "../src/lib/engine/liveCosting";
import { readBook, spreadPct, readBookLevels } from "../src/lib/providers/flow";
import { validateCandles, closedCandles } from "../src/lib/providers/types";
import { marketOf } from "../src/lib/markets";
import { decideRisk } from "../src/lib/agents/risk";
import { blendedR, positionSize, netRiskReward } from "../src/lib/engine/trade";
import { healthNow } from "../src/lib/health";
import type { Snapshot } from "../src/lib/agents/types";

const t = suite("V3 backward-compatibility regression");

// Legacy score contract unchanged when V3 inputs are absent
const legacy = scoreSetup({
  leg: {
    direction: "LONG", ema: { side: 1, distancePct: 1 },
    smc: { age: 0, trendAgrees: true, choch: true, fvg: true },
    vmc: { trigger: "CROSS", moneyFlow: true },
    macd: { agrees: true, expanding: true }, asi: { agrees: true, rising: true },
  } as Parameters<typeof scoreSetup>[0]["leg"],
  f: { emaStack: 1, rangePos: 0.3, swing: "HH_HL", rsi: 55, relVolume: 1.5, volumeBalance: 0.4, stretchAtr: 0.5, bbPos: 0.3 } as Parameters<typeof scoreSetup>[0]["f"],
  frames: [{ tf: "1h", side: 1, trend: 1 }],
  flow: NO_FLOW, netRr: 2, stopAtr: 1.8, atrIdeal: true, atrOk: true, vmcOk: true,
  s: DEFAULT_SETTINGS,
});
t.check("legacy score returns six parts and missing list", legacy.parts.length === 6 && legacy.missing.includes("order book on this side") && legacy.v3 === undefined && legacy.score >= 0 && legacy.score <= 100);
t.check("legacy score does not silently apply V3 quality penalty", legacy.qualityPenaltyPct === undefined);

// Legacy execution and cost functions unchanged
t.check("legacy roundTripCostPct formula unchanged", near(roundTripCostPct(DEFAULT_SETTINGS), 2 * (0.06 + 0.03) + 0.01));
t.check("legacy feeRateFor unchanged", near(feeRateFor(DEFAULT_SETTINGS, undefined, "LIMIT"), 0.06) && near(feeRateFor(DEFAULT_SETTINGS, undefined, "MARKET"), 0.06));
const quote = costBreakdown(DEFAULT_SETTINGS, {});
t.check("costBreakdown retains all ExecutionCostQuote fields", ["totalPct", "feePct", "slippagePct", "fundingPct", "entryFeePct", "exitFeePct", "entrySlippagePct", "exitSlippagePct"].every((k) => k in quote));
const liveQuote = makeLiveCostQuote(DEFAULT_SETTINGS, { exchange: "BINANCE", atrPct: 0.8, spreadPct: 0.02 });
t.check("live cost quote schema valid", isLiveCostQuote(liveQuote) && liveQuote.costBasis === "PUBLICATION_SNAPSHOT");

// Funding legacy semantics
const at8 = Date.UTC(2027, 0, 1, 8);
const d = fundingCostDetails("LONG", [{ fundingTimeMs: at8, rate: 0.0001 }], Date.UTC(2027, 0, 1, 1), Date.UTC(2027, 0, 1, 16));
t.check("eight-hour funding grid unchanged", d.complete && near(d.costPct, 0.01));

// Provider flow and candle validation contracts
const book = readBook([[99.9, "10"]], [[100.1, "10"]]);
t.check("legacy readBook contract unchanged", near(book.spreadPct!, 0.2) && near(book.depthUsd!, 999) && near(spreadPct(99.9, 100.1)!, 0.2));
const levels = readBookLevels([[99.9, "10"]], [[100.1, "10"]]);
t.check("additive readBookLevels returns multi-level depth", levels !== null && levels.asks.length === 1 && levels.bid === 99.9);
const step = 3_600_000;
const candles = [0, 1, 2].map((i) => ({ openTimeMs: i * step, closeTimeMs: (i + 1) * step - 1, open: 100, high: 102, low: 98, close: 101, volume: 10, turnover: 1000 }));
t.check("validateCandles and closedCandles unchanged", validateCandles(candles, "1h").length === 3 && closedCandles(candles, 2 * step - 1).length === 2);
t.check("market classification unchanged", marketOf("BTCUSDT") === "crypto" && marketOf("AAPLX") === "stock");

// Risk and trade APIs retained
const snap = {
  symbol: "BTCUSDT", exchange: "BINANCE", direction: "LONG", timeframe: "1h",
  problems: [], setup: { entry: 100, stop: 97, tp1: 103, tp2: 106, tp3: 109, stopAtr: 1.5, netRr: 2, atrPct: 0.8, zoneLow: 99.5, zoneHigh: 100.5 },
  flow: { spreadPct: 0.02, depthUsd: 100_000, fundingRate: 0.0001, imbalance: 0.1, turnover24h: 100_000_000 },
  price: { last: 100 },
} as unknown as Snapshot;
const account = { equity: 10_000, dayStartEquity: 10_000, dayPnl: 0, open: [] };
const risk = decideRisk(snap, account, DEFAULT_SETTINGS);
t.check("existing decideRisk response contract unchanged", typeof risk.allowed === "boolean" && typeof risk.overLimit === "boolean" && Array.isArray(risk.checks) && risk.size !== null && risk.account === account);
const plan = { direction: "LONG" as const, entry: 100, zoneLow: 99, zoneHigh: 101, stop: 97, tp: [103, 106, 109] as [number, number, number], confirmedMs: 0, entryExpiresMs: 1000, maxHoldMs: 10000 };
t.check("existing blendedR, positionSize and netRiskReward unchanged", near(blendedR(plan, 100, 3, 109, 0.2), 1.75 - 0.2 / 3) && positionSize(10_000, 0.5, 100, 97, 0.2)!.quantity > 0 && near(netRiskReward(100, 97, 109, 0.2), (9 - 0.2) / (3 + 0.2)));
t.check("rating thresholds unchanged", ratingForScore(92) === "A+" && ratingForScore(81) === "A" && ratingForScore(70) === "B" && ratingForScore(69) === "NONE");
t.check("timeframe constants unchanged", PRODUCTION_SIGNAL_TIMEFRAMES.join() === "1h,4h" && SIGNAL_TIMEFRAMES.join() === "15m,1h,4h");
t.check("health module still exports healthNow", typeof healthNow === "function" && typeof healthNow() === "object");

// API surface & frontend files intact
const routes = readdirSync("src/app/api", { recursive: true }).filter((f): f is string => typeof f === "string" && f.endsWith("route.ts"));
t.check("API route count preserved (>= 35)", routes.length >= 35, routes.length);
t.check("health endpoint intact", readFileSync("src/app/api/health/route.ts", "utf8").includes("export"));
t.check("frontend signal components intact", ["SignalCards.tsx", "DashboardV3.tsx", "PaperView.tsx"].every((f) => readFileSync(`src/components/${f}`, "utf8").length > 100));
t.done();
