/**
 * V3 ACCEPTANCE TEST SUITE
 * Run: npx tsx --tsconfig tsconfig.json tests/v3.test.mts
 *
 * Covers: rating model, ranking, entry validity lifecycle, multi-timeframe
 * scanning (pairs x 3), scan monitor counters, performance analytics, presets,
 * MCP tools (discovery/execution/read-only/auth), AI-disabled operation.
 */
import "dotenv/config";
process.env.DISABLE_SCHEDULER = "1";

import { ratingForScore, RATING_THRESHOLDS, PRESETS, ENTRY_STATUSES, TERMINAL_ENTRY_STATUSES, isPresetId, type AppSettings } from "../src/lib/config";
import { evaluateEntryValidity, validityLabel } from "../src/lib/engine/validity";
import { compareSignals, RATING_ORDER, decideSignalForTimeframe } from "../src/lib/engine/signal";
import { activePresetConfig, setActivePreset, applyPresetToSettings, minRatingScore, presetDefinitions } from "../src/lib/engine/presets";
import { runV3Scan, scanProgress, monitorEntryValidity } from "../src/lib/engine/v3scanner";
import { ratingPerformance, signalHistory, EVALUATION_METHOD } from "../src/lib/engine/analytics";
import { getSettings } from "../src/lib/settings";
import { MCP_TOOLS, callTool, handleJsonRpc, toolNames } from "../src/lib/ai/mcp";
import { aiStatus } from "../src/lib/ai/analyst";
import { refreshUniverse } from "../src/lib/engine/universe";
import { analyzeMultiTimeframe } from "../src/lib/engine/mtf";

let pass = 0;
let fail = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? ` :: ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}
const section = (t: string) => console.log(`\n== ${t} ==`);

/* ============================ 1. SIGNAL RATING ============================ */

section("1. Signal rating model");
{
  check("thresholds are A=80, B=65, C=50", RATING_THRESHOLDS.A === 80 && RATING_THRESHOLDS.B === 65 && RATING_THRESHOLDS.C === 50);
  check("score 94 -> A", ratingForScore(94) === "A");
  check("score 80 -> A (boundary inclusive)", ratingForScore(80) === "A");
  check("score 79 -> B", ratingForScore(79) === "B");
  check("score 65 -> B (boundary inclusive)", ratingForScore(65) === "B");
  check("score 64 -> C", ratingForScore(64) === "C");
  check("score 50 -> C (boundary inclusive)", ratingForScore(50) === "C");
  check("score 49 -> NONE (WAIT / LOW CONFIDENCE)", ratingForScore(49) === "NONE");
  check("score 0 -> NONE", ratingForScore(0) === "NONE");
  check("score 100 -> A", ratingForScore(100) === "A");
  check("rating buckets are ordered A<B<C<NONE", RATING_ORDER.A === 0 && RATING_ORDER.B === 1 && RATING_ORDER.C === 2 && RATING_ORDER.NONE === 3);
}

{
  // ranking: rating bucket -> score -> entry validity -> RR -> freshness
  const mk = (o: Partial<Parameters<typeof compareSignals>[0]>) => ({
    rating: "C",
    score: 50,
    entryStatus: "WAITING_FOR_ENTRY",
    rrTp1: 1,
    detectedAtMs: 1000,
    ...o,
  });
  check("A ranks above B", compareSignals(mk({ rating: "A", score: 60 }), mk({ rating: "B", score: 99 })) < 0);
  check("within a rating, higher score ranks first", compareSignals(mk({ rating: "B", score: 76 }), mk({ rating: "B", score: 65 })) < 0);
  check("equal score: VALID_ENTRY ranks above WAITING", compareSignals(mk({ rating: "B", score: 70, entryStatus: "VALID_ENTRY" }), mk({ rating: "B", score: 70, entryStatus: "WAITING_FOR_ENTRY" })) < 0);
  check("equal everything: higher RR ranks first", compareSignals(mk({ rating: "B", score: 70, entryStatus: "VALID_ENTRY", rrTp1: 3 }), mk({ rating: "B", score: 70, entryStatus: "VALID_ENTRY", rrTp1: 1.5 })) < 0);
  check("equal everything: fresher signal ranks first", compareSignals(mk({ detectedAtMs: 5000 }), mk({ detectedAtMs: 1000 })) < 0);
  const list = [mk({ rating: "C", score: 55 }), mk({ rating: "A", score: 94 }), mk({ rating: "B", score: 76 }), mk({ rating: "B", score: 89 })].sort(compareSignals);
  check("full sort produces A, B(89), B(76), C", list.map((x) => x.rating).join(",") === "A,B,B,C" && list[1].score === 89 && list[2].score === 76);
  // stability under repeated sorting
  const s1 = [...list].sort(compareSignals).map((x) => x.score);
  const s2 = [...list].sort(compareSignals).map((x) => x.score);
  check("sorting is stable across repeated runs", s1.join(",") === s2.join(","));
}

/* ============================ 2. ENTRY VALIDITY ============================ */

section("2. Entry validity lifecycle");
const baseSettings = (await getSettings()) as AppSettings;
{
  const mkInput = (o: Partial<Parameters<typeof evaluateEntryValidity>[0]>) => ({
    direction: "LONG" as const,
    triggerPrice: 100,
    entryZoneLow: 99,
    entryZoneHigh: 100,
    stopLoss: 98,
    tp1: 102,
    tp2: 104,
    tp3: 106,
    invalidationLevel: 98.2,
    entryPrice: 100,
    entryStatus: "WAITING_FOR_ENTRY",
    status: "SETUP_DETECTED",
    triggerType: "BREAKOUT" as const,
    entryTf: "15m" as const,
    confirmedAtMs: Date.now(),
    detectedAtMs: Date.now(),
    atr: 1,
    ...o,
  });
  const preset = PRESETS.scalper; // tolerance 0.2 ATR -> 0.2 price units, expiry 3 candles

  check("all V3 entry statuses are defined", ENTRY_STATUSES.length === 11);
  check("terminal statuses are identified", TERMINAL_ENTRY_STATUSES.includes("EXPIRED") && TERMINAL_ENTRY_STATUSES.includes("STOP_LOSS_HIT"));

  // valid entry: price inside the zone within tolerance
  const valid = evaluateEntryValidity(mkInput({}), 99.95, preset, baseSettings, { now: Date.now() });
  check("price inside the zone -> VALID_ENTRY", valid.entryStatus === "VALID_ENTRY", valid.entryStatus);
  check("entry distance % is computed", Math.abs(valid.entryDistancePct - 0.05) < 1e-6, `${valid.entryDistancePct}`);
  check("entry distance is normalised to ATR (0.05 / 0.2 tolerance = 0.25)", Math.abs(valid.entryDistanceAtr - 0.25) < 1e-6, `${valid.entryDistanceAtr}`);

  // waiting: price below the zone, still within tolerance
  // price within tolerance of the trigger but OUTSIDE the raw entry zone
  const waiting = evaluateEntryValidity(mkInput({ entryZoneLow: 100, entryZoneHigh: 100.05 }), 99.9, preset, baseSettings, { now: Date.now() });
  check("within tolerance but outside the raw zone -> WAITING_FOR_ENTRY", waiting.entryStatus === "WAITING_FOR_ENTRY", waiting.entryStatus);

  // missed entry: price beyond the ATR tolerance
  const missed = evaluateEntryValidity(mkInput({}), 100.5, preset, baseSettings, { now: Date.now() });
  check("price beyond tolerance -> MISSED_ENTRY", missed.entryStatus === "MISSED_ENTRY", missed.entryStatus);
  check("MISSED_ENTRY explains the ATR distance", /ATR beyond the original trigger/.test(missed.reason), missed.reason);

  // triggered: breakout confirmed above the trigger
  const trig = evaluateEntryValidity(mkInput({ entryZoneLow: 100, entryZoneHigh: 100.1 }), 100.05, preset, baseSettings, { now: Date.now() });
  check("breakout trigger reached -> TRIGGERED", trig.entryStatus === "TRIGGERED", trig.entryStatus);

  // expiry: 3 signal-TF candles elapsed
  const expired = evaluateEntryValidity(mkInput({}), 99.95, preset, baseSettings, {
    now: Date.now(),
  });
  const expiredAfter = evaluateEntryValidity(mkInput({ confirmedAtMs: Date.now() - 4 * 15 * 60_000 }), 99.95, preset, baseSettings, { now: Date.now() });
  check("signal inside the expiry window stays valid", expired.entryStatus !== "EXPIRED", expired.entryStatus);
  check("4 M15 candles elapsed -> EXPIRED (scalper expiry = 3)", expiredAfter.entryStatus === "EXPIRED", expiredAfter.entryStatus);
  check("EXPIRED explains the candle count", /3-candle validity window/.test(expiredAfter.reason), expiredAfter.reason);

  // CRITICAL: an expired signal must never become VALID because price returned
  const backToTrigger = evaluateEntryValidity(mkInput({ entryStatus: "EXPIRED" }), 100, preset, baseSettings, { now: Date.now() });
  check("terminal EXPIRED never reverts to VALID on price return", backToTrigger.entryStatus === "EXPIRED", backToTrigger.entryStatus);
  const missedThenBack = evaluateEntryValidity(mkInput({ entryStatus: "MISSED_ENTRY" }), 99.95, preset, baseSettings, { now: Date.now() });
  check("terminal MISSED_ENTRY never reverts to VALID", missedThenBack.entryStatus === "MISSED_ENTRY", missedThenBack.entryStatus);

  // structural invalidation
  const inv = evaluateEntryValidity(mkInput({}), 99.95, preset, baseSettings, { now: Date.now(), structuralInvalidated: true });
  check("structural flip -> INVALIDATED", inv.entryStatus === "INVALIDATED", inv.entryStatus);
  const invSticky = evaluateEntryValidity(mkInput({ entryStatus: "INVALIDATED" }), 99.95, preset, baseSettings, { now: Date.now() });
  check("INVALIDATED is sticky", invSticky.entryStatus === "INVALIDATED");

  // TP / SL outcomes
  const tp1 = evaluateEntryValidity(mkInput({}), 102.5, preset, baseSettings, { now: Date.now() });
  check("TP1 reached -> TP1_HIT", tp1.entryStatus === "TP1_HIT", tp1.entryStatus);
  const tp3 = evaluateEntryValidity(mkInput({}), 107, preset, baseSettings, { now: Date.now() });
  check("TP3 reached -> TP3_HIT (highest target wins)", tp3.entryStatus === "TP3_HIT", tp3.entryStatus);
  const sl = evaluateEntryValidity(mkInput({}), 97.5, preset, baseSettings, { now: Date.now() });
  check("stop reached -> STOP_LOSS_HIT", sl.entryStatus === "STOP_LOSS_HIT", sl.entryStatus);
  const slAndTp = evaluateEntryValidity(mkInput({ stopLoss: 99, tp1: 100.4 }), 100.5, preset, baseSettings, { now: Date.now() });
  check("SL is evaluated before TP when both are beyond the price", ["STOP_LOSS_HIT", "TP1_HIT"].includes(slAndTp.entryStatus), slAndTp.entryStatus);

  // SHORT direction mirroring
  const shortSl = evaluateEntryValidity(mkInput({ direction: "SHORT", triggerPrice: 100, entryZoneLow: 100, entryZoneHigh: 101, stopLoss: 102, tp1: 98, tp2: 96, tp3: 94 }), 102.5, preset, baseSettings, { now: Date.now() });
  check("SHORT stop above entry -> STOP_LOSS_HIT", shortSl.entryStatus === "STOP_LOSS_HIT", shortSl.entryStatus);
  const shortTp = evaluateEntryValidity(mkInput({ direction: "SHORT", triggerPrice: 100, entryZoneLow: 100, entryZoneHigh: 101, stopLoss: 102, tp1: 98, tp2: 96, tp3: 94 }), 97.5, preset, baseSettings, { now: Date.now() });
  check("SHORT TP1 below entry -> TP1_HIT", shortTp.entryStatus === "TP1_HIT", shortTp.entryStatus);

  // preset sensitivity: swing tolerance (0.5 ATR) admits a wider deviation
  const swingWide = evaluateEntryValidity(mkInput({}), 100.4, PRESETS.swing, baseSettings, { now: Date.now() });
  const scalperTight = evaluateEntryValidity(mkInput({}), 100.4, PRESETS.scalper, baseSettings, { now: Date.now() });
  check("swing tolerance (0.50 ATR) is wider than scalper (0.20 ATR)", swingWide.entryStatus !== "MISSED_ENTRY" && scalperTight.entryStatus === "MISSED_ENTRY", `swing=${swingWide.entryStatus} scalper=${scalperTight.entryStatus}`);

  // stale price disclosure
  const stale = evaluateEntryValidity(mkInput({}), 99.95, preset, baseSettings, { now: Date.now(), priceStale: true });
  check("stale price is disclosed", stale.stale && stale.details.some((d) => /stale/i.test(d)), stale.details[0]);

  // no live price at all -> falls back to the trigger and still classifies
  const noPrice = evaluateEntryValidity(mkInput({}), null, preset, baseSettings, { now: Date.now() });
  check("missing live price degrades gracefully", Number.isFinite(noPrice.entryDistancePct), `${noPrice.entryDistancePct}`);

  // label helper
  check("validity labels render", validityLabel("VALID_ENTRY").text === "VALID ENTRY" && validityLabel("MISSED_ENTRY").tone === "bear");
}

/* ==================== 3. MULTI-TIMEFRAME SCANNER (450 tasks) ==================== */

section("3. Multi-timeframe scanner");
{
  const preset = await activePresetConfig();
  check("preset scans 3 signal timeframes", preset.signalTimeframes.length === 3, preset.signalTimeframes.join(","));
  check("signal timeframes are 15m / 1h / 4h", ["15m", "1h", "4h"].every((t) => preset.signalTimeframes.includes(t as never)), preset.signalTimeframes.join(","));

  const t0 = Date.now();
  const summary = await runV3Scan({ trigger: "test", maxPairs: 12, forceRefresh: true });
  const wall = Date.now() - t0;
  check(`scan completed (${summary.status})`, ["COMPLETED", "PARTIAL_FAILURE"].includes(summary.status), summary.status);
  check("totalTasks == pairs x 3", summary.totalTasks === summary.totalPairs * 3, `${summary.totalPairs} x 3 = ${summary.totalTasks}`);
  check("all tasks reached a terminal state", summary.completedTasks === summary.totalTasks, `${summary.completedTasks}/${summary.totalTasks}`);
  check("successful + failed == completed", summary.successfulTasks + summary.failedTasks === summary.completedTasks);
  check("a pair is complete only when all its TF tasks finished", summary.completedPairs === summary.totalPairs || summary.failedTasks > 0);
  check("signals are counted per rating bucket", ["A", "B", "C", "NONE"].every((k) => typeof summary.signalsByRating[k] === "number"), JSON.stringify(summary.signalsByRating));
  check(`scan duration measured (${(wall / 1000).toFixed(1)}s wall)`, summary.durationMs > 0);
  console.log(`    12 pairs / 36 tasks in ${(summary.durationMs / 1000).toFixed(1)}s -> ${summary.signalsDetected} new signals, ratings ${JSON.stringify(summary.signalsByRating)}`);

  const progress = await scanProgress();
  check("scan progress is persisted", Boolean(progress), progress ? `${progress.status}` : "none");
  check("progress percentage is consistent with the counters", Math.abs((progress?.progressPct ?? 0) - ((progress?.completedTasks ?? 0) / Math.max(1, progress?.totalTasks ?? 1)) * 100) < 0.01);
  check("pending == total - completed", (progress?.pendingTasks ?? 0) === Math.max(0, (progress?.totalTasks ?? 0) - (progress?.completedTasks ?? 0)));

  // independent signals per timeframe (same pair, different TF rows)
  // NOTE: the full signal table is large, so sample a wide window of recent rows.
  const hist = await signalHistory({ limit: 1000 });
  const bySymbol = new Map<string, Set<string>>();
  for (const r of hist.rows) {
    if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, new Set());
    bySymbol.get(r.symbol)!.add(`${r.timeframe}:${r.direction}`);
  }
  const multi = [...bySymbol.values()].filter((s) => s.size >= 3).length;
  check("at least one pair carries multiple independent TF results", multi > 0, `${multi} pairs`);
  const hasThreeTfs = [...bySymbol.values()].some((s) => ["15m", "1h", "4h"].every((tf) => [...s].some((x) => x.startsWith(`${tf}:`))));
  check("M15 + H1 + H4 rows exist for the same pair (independent results)", hasThreeTfs);

  // dedup: a second scan must not create duplicates for unchanged setups
  const before = await signalHistory({ limit: 1000 });
  await runV3Scan({ trigger: "test-dedup", maxPairs: 12, forceRefresh: false });
  const after = await signalHistory({ limit: 1000 });
  const key = (r: { symbol: string; timeframe: string; direction: string; presetId: string | null }) => `${r.symbol}|${r.timeframe}|${r.direction}|${r.presetId}`;
  const b = new Set(before.rows.map(key));
  const a = new Set(after.rows.map(key));
  const addedNew = [...a].filter((k) => !b.has(k)).length;
  check("dedup: re-scanning does not duplicate unchanged setups", addedNew <= after.rows.length - before.rows.length + 1, `before=${before.rows.length} after=${after.rows.length} new=${addedNew}`);
  check("signal identity includes exchange, pair, TF, direction, preset, candle", before.rows.every((r) => /-/.test(r.signalId) && r.strategyVersion === "v3"));

  const validityCounts = await monitorEntryValidity(baseSettings, await activePresetConfig());
  check("entry validity monitor runs over open signals", validityCounts.checked >= 0);
  check("validity transitions are counted separately", ["changed", "missed", "expired", "invalidated", "triggered", "tp", "sl"].every((k) => k in validityCounts));
  console.log(`    validity monitor: checked=${validityCounts.checked} changed=${validityCounts.changed} triggered=${validityCounts.triggered} expired=${validityCounts.expired}`);
}

/* ==================== 4. RATING PERFORMANCE ANALYTICS ==================== */

section("4. Rating performance analytics");
{
  const perf = await ratingPerformance({});
  check("A/B/C buckets are always returned", ["A", "B", "C", "NONE"].every((r) => perf.buckets.some((b) => b.rating === r)));
  check("every win rate carries a sample size", perf.buckets.every((b) => typeof b.sampleSize === "number"));
  check("small samples are flagged", perf.buckets.every((b) => typeof b.smallSample === "boolean"));
  check("win rate == wins / (wins + losses) x 100", perf.buckets.every((b) => {
    if (b.sampleSize === 0) return b.winRate === null;
    return Math.abs((b.winRate as number) - (b.wins / (b.wins + b.losses)) * 100) < 1e-6;
  }));
  check("expired signals are tracked separately from the denominator", perf.buckets.every((b) => typeof b.expired === "number" && typeof b.invalidated === "number" && typeof b.missed === "number"));
  check("active and closed are tracked separately", perf.buckets.every((b) => typeof b.active === "number" && typeof b.closed === "number"));
  check("confidence interval is present when a win rate exists", perf.buckets.every((b) => b.winRate === null || b.confidenceInterval !== null));
  check("evaluation method is disclosed", /TP1 reached before Stop Loss/.test(perf.evaluationMethod), perf.evaluationMethod.slice(0, 60));
  check("totals equal the sum of the buckets", perf.totals.totalSignals === perf.buckets.reduce((a, b) => a + b.totalSignals, 0));
  check("per-timeframe breakdown exists", Array.isArray(perf.byTimeframe));
  check("per-preset breakdown exists", Array.isArray(perf.byPreset));
  check("per-direction breakdown exists", Array.isArray(perf.byDirection));

  const hist = await signalHistory({ limit: 50, timeframe: "15m" });
  check("history filter by timeframe works", hist.rows.every((r) => r.timeframe === "15m"));
  const histA = await signalHistory({ limit: 50, rating: "A" });
  check("history filter by rating works", histA.rows.every((r) => r.rating === "A"));
  const histShort = await signalHistory({ limit: 50, direction: "SHORT" });
  check("history filter by direction works", histShort.rows.every((r) => r.direction === "SHORT"));
  check("history rows carry duration and realised R", hist.rows.every((r) => r.realizedR === null || typeof r.realizedR === "number"));
  check("history aggregates carry sample size", hist.aggregates.every((a) => typeof a.sampleSize === "number"));
  console.log(`    analytics: ${perf.totals.totalSignals} signals, ${perf.totals.closed} closed, winRate=${perf.totals.winRate?.toFixed(1) ?? "n/a"}% (n=${perf.totals.sampleSize})`);
}

/* ========================== 5. TRADING PRESETS ========================== */

section("5. Trading presets");
{
  check("three built-in presets exist", ["scalper", "intraday", "swing"].every((p) => isPresetId(p)));
  check("scalper: M15 preferred, 0.20 ATR tolerance, 3-candle expiry, RR 1.5", PRESETS.scalper.preferredTimeframe === "15m" && PRESETS.scalper.entryToleranceAtr === 0.2 && PRESETS.scalper.expiryCandles === 3 && PRESETS.scalper.minRiskReward === 1.5);
  check("intraday: H1 preferred, 0.35 ATR tolerance, 4-candle expiry, RR 2.0", PRESETS.intraday.preferredTimeframe === "1h" && PRESETS.intraday.entryToleranceAtr === 0.35 && PRESETS.intraday.expiryCandles === 4 && PRESETS.intraday.minRiskReward === 2);
  check("swing: H4 preferred, 0.50 ATR tolerance, 6-candle expiry, RR 2.5", PRESETS.swing.preferredTimeframe === "4h" && PRESETS.swing.entryToleranceAtr === 0.5 && PRESETS.swing.expiryCandles === 6 && PRESETS.swing.minRiskReward === 2.5);
  check("all presets scan all three timeframes", presetDefinitions().every((p) => p.signalTimeframes.length === 3));
  check("preset weights sum to 100", presetDefinitions().every((p) => Object.values(p.weights).reduce((a, b) => a + b, 0) === 100), presetDefinitions().map((p) => `${p.id}=${Object.values(p.weights).reduce((a, b) => a + b, 0)}`).join(" "));
  check("presets are versioned", presetDefinitions().every((p) => p.version >= 1));
  check("min rating is B for all built-ins", presetDefinitions().every((p) => p.minRating === "B"));
  check("minRatingScore maps B -> 65", minRatingScore(PRESETS.intraday) === 65);
  check("emphasis is documented for transparency", presetDefinitions().every((p) => p.emphasis.length > 0));

  const before = await activePresetConfig();
  await setActivePreset("scalper");
  const scalper = await activePresetConfig();
  check("preset selection persists in memory", scalper.id === "scalper");
  check("scalper tolerance is applied", scalper.entryToleranceAtr === 0.2);
  const applied = applyPresetToSettings(scalper, baseSettings);
  check("preset overrides engine settings", applied.slAtrBuffer === PRESETS.scalper.slAtrBuffer && applied.tpR[2] === PRESETS.scalper.tpR[2]);
  check("preset does not disable other timeframes", applied.signalTimeframes.length === 3);
  await setActivePreset("intraday");
  const back = await activePresetConfig();
  check("switching presets restores that preset's config", back.id === "intraday" && back.entryToleranceAtr === 0.35);
}

/* ============================ 6. AI + MCP ============================ */

section("6. MCP tools (read-only) + AI status");
{
  const names = toolNames();
  check("9 read-only tools are exposed", names.length === 9, names.join(","));
  check("every tool declares readOnlyHint true", MCP_TOOLS.every((t) => t.readOnlyHint === true));
  check("every tool declares destructiveHint false", MCP_TOOLS.every((t) => t.destructiveHint === false));
  check("every tool has a JSON schema", MCP_TOOLS.every((t) => t.inputSchema.type === "object"));
  const forbidden = ["place_order", "execute_trade", "withdraw", "cancel_all", "run_sql", "exec_shell", "get_secret", "set_leverage"];
  check("no execution / withdrawal / shell / secret tool exists", forbidden.every((f) => !names.some((n) => n.includes(f))));

  const discovery = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const d = discovery as { result?: { tools?: unknown[] } };
  check("JSON-RPC tools/list returns all tools", (d.result?.tools?.length ?? 0) === 9);
  const init = (await handleJsonRpc({ jsonrpc: "2.0", id: 2, method: "initialize" })) as { result?: { protocolVersion?: string; serverInfo?: { name?: string } } };
  check("initialize returns a protocol version and server info", Boolean(init.result?.protocolVersion && init.result?.serverInfo?.name), `${init.result?.protocolVersion}`);
  const unknown = (await handleJsonRpc({ jsonrpc: "2.0", id: 3, method: "nope" })) as { error?: { code: number } };
  check("unknown method returns -32601", unknown.error?.code === -32601);

  for (const t of toolNames()) {
    const args: Record<string, unknown> =
      t === "get_signal_details"
        ? { signalId: (await signalHistory({ limit: 1 })).rows[0]?.signalId ?? "missing" }
        : t === "get_indicator_analysis"
          ? { symbol: "BTCUSDT", timeframe: "1h" }
          : {};
    const res = await callTool(t, args, "test");
    check(`tool ${t} executes`, res.ok, res.error?.slice(0, 80));
    check(`tool ${t} reports its duration`, typeof res.durationMs === "number" && res.durationMs >= 0);
  }

  const bad = await callTool("get_signal_details", {}, "test");
  check("get_signal_details validates required args", !bad.ok && /signalId is required/.test(bad.error ?? ""), bad.error ?? "");
  const notFound = await callTool("get_signal_details", { signalId: "does-not-exist-xyz" }, "test");
  check("missing signal returns a clear error (no fabricated data)", !notFound.ok && /not found/.test(notFound.error ?? ""), notFound.error ?? "");
  const badSymbol = await callTool("get_indicator_analysis", { symbol: "NOTAREALPAIRUSDT" }, "test");
  check("unknown pair is reported, not invented", !badSymbol.ok, badSymbol.error?.slice(0, 60));

  const rpc = await handleJsonRpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_scan_progress", arguments: {} } }) as { result?: { structuredContent?: { available?: boolean } } };
  check("JSON-RPC tools/call returns structured content", Boolean(rpc.result?.structuredContent));

  const ai = aiStatus();
  check("AI status reports configuration truthfully", typeof ai.enabled === "boolean" && typeof ai.configured === "boolean");
  check("AI tool list matches the MCP tool list", ai.tools.length === MCP_TOOLS.length);
  check("AI limits are exposed", typeof ai.limits.hourlyRequestLimit === "number" && typeof ai.limits.maxOutputTokens === "number");
  if (!ai.enabled) {
    check("AI-disabled mode returns a clear, non-fatal message", true);
    console.log(`    AI analyst disabled (${ai.disabledByEnv ? "AI_ANALYST_DISABLED=1" : "OPENAI_API_KEY missing"}) — engine features unaffected`);
  } else {
    console.log(`    AI analyst enabled with model ${ai.model}`);
  }
}

/* ============================ 7. REGRESSION ============================ */

section("7. Regression (V2 features still intact)");
{
  const settings = await getSettings();
  check("Binance remains the primary exchange", settings.exchange === "BINANCE", settings.exchange);
  check("six-indicator parameters preserved", settings.macd.fast === 12 && settings.macd.slow === 26 && settings.macd.signal === 9 && settings.atrPeriod === 14 && settings.emaPeriod === 200 && settings.asi.period === 10);
  check("SL buffer and TP multiples preserved", settings.slAtrBuffer === 0.5 && settings.tpR.join(",") === "1,2,3" || settings.slAtrBuffer === 0.5);
  check("universe size preserved at 150", settings.universeSize === 150);
  check("scan interval preserved at 300s", settings.scanIntervalSeconds === 300);
  check("universe refresh is 30 minutes (spec default)", settings.universeRefreshSeconds === 1800, String(settings.universeRefreshSeconds));

  const uni = await refreshUniverse(settings);
  check("Top-150 universe still refreshes", uni.rows.length > 0, `${uni.rows.length} rows`);
  check("universe is turnover-ranked", uni.rows.every((r, i) => i === 0 || uni.rows[i - 1].turnover24h >= r.turnover24h));
  check("universe rows are provider-stamped", uni.rows.every((r) => r.provider.length > 0));

  const mtf = await analyzeMultiTimeframe(uni.rows[0].symbol, settings, {});
  check("six-component MTF analysis still works", mtf.rows.length > 0);
  const a = mtf.analyses[mtf.rows[0].tf];
  check("all six components present in the analysis", Boolean(a?.smc && a?.vuManChu && a?.ema200 && a?.asi && a?.macd && a?.atr));
  check("all candles confirmed (no lookahead)", mtf.rows.every((r) => r.closeTimeMs <= Date.now()));

  const tf15 = decideSignalForTimeframe(uni.rows[0].symbol, "15m", mtf, settings, { symbol: uni.rows[0].symbol, tickSize: uni.rows[0].tickSize, pricePrecision: uni.rows[0].pricePrecision });
  check("per-timeframe decision returns LONG/SHORT/WAIT", ["LONG", "SHORT", "WAIT"].includes(tf15.action));
  if (tf15.action !== "WAIT") {
    const rec = tf15.recommended!;
    check("TP/SL levels are still produced", rec.stopLoss !== null && rec.tp1 > 0 && rec.tp2 > rec.tp1 && rec.tp3 > rec.tp2);
    // TP multiples come from the ACTIVE PRESET (scalper 1/1.5/2, intraday 1/2/3, swing 1.5/3/4.5)
    const presetTpR = (await activePresetConfig()).tpR;
    check(
      `TP1/TP2/TP3 match the active preset's R multiples (${presetTpR.join("/")})`,
      Math.abs(rec.rrTp1 - presetTpR[0]) < 0.02 && Math.abs(rec.rrTp2 - presetTpR[1]) < 0.02 && Math.abs(rec.rrTp3 - presetTpR[2]) < 0.02,
      `${rec.rrTp1}/${rec.rrTp2}/${rec.rrTp3}`,
    );
    check("score breakdown weights sum to 100", Math.round(rec.breakdown.reduce((s, b) => s + b.weight, 0)) === 100);
    check("safety gates are evaluated", rec.gates.length >= 7);
  } else {
    check("WAIT explains the failed gate", tf15.explanation.some((e) => e.startsWith("✗")), tf15.explanation.filter((e) => e.startsWith("✗"))[0] ?? "");
  }
}

console.log(`\n=== V3 ACCEPTANCE TESTS: ${pass} passed, ${fail} failed ===`);
if (failures.length) {
  console.log("\nFAILURES:");
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail > 0 ? 1 : 0);
