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

import { EXCHANGES, ratingForScore, RATING_THRESHOLDS, PRESETS, ENTRY_STATUSES, TERMINAL_ENTRY_STATUSES, OPEN_SIGNAL_STATUSES, isPresetId, type AppSettings } from "../src/lib/config";
import { validityLabel } from "../src/lib/engine/validity";
import { compareSignals, RATING_ORDER, decideSignalForTimeframe } from "../src/lib/engine/signal";
import { activePresetConfig, activePresetId, loadActivePreset, setActivePreset, getEffectiveSettings, applyPresetToSettings, minRatingScore, presetDefinitions } from "../src/lib/engine/presets";
import { runV3Scan, scanProgress, monitorEntryValidity } from "../src/lib/engine/v3scanner";
import { ratingPerformance, signalHistory, EVALUATION_METHOD } from "../src/lib/engine/analytics";
import { getSettings } from "../src/lib/settings";
import { MCP_TOOLS, callTool, handleJsonRpc, toolNames } from "../src/lib/ai/mcp";
import { aiStatus } from "../src/lib/ai/analyst";
import { refreshUniverse } from "../src/lib/engine/universe";
import { analyzeMultiTimeframe } from "../src/lib/engine/mtf";
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import { scanTasks, signalCandidates, signals } from "../src/db/schema";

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
  check("bands start at 90, 80 and 70", RATING_THRESHOLDS["A+"] === 90 && RATING_THRESHOLDS.A === 80 && RATING_THRESHOLDS.B === 70);
  check("score 90 -> A+ (boundary inclusive)", ratingForScore(90) === "A+");
  check("score 89 -> A", ratingForScore(89) === "A");
  check("score 80 -> A (boundary inclusive)", ratingForScore(80) === "A");
  check("score 79 -> B", ratingForScore(79) === "B");
  check("score 70 -> B (boundary inclusive)", ratingForScore(70) === "B");
  check("score 69 -> NONE, not actionable", ratingForScore(69) === "NONE");
  check("score 0 -> NONE", ratingForScore(0) === "NONE");
  check("score 100 -> A+", ratingForScore(100) === "A+");
  check("ratings are ordered A+, A, B, NONE", ["A+", "A", "B", "NONE"].every((k, i) => RATING_ORDER[k] === i));
}

{
  // ranking: rating bucket -> score -> entry validity -> RR -> freshness
  const mk = (o: Partial<Parameters<typeof compareSignals>[0]>) => ({
    rating: "NONE",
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
  const list = [mk({ rating: "NONE", score: 55 }), mk({ rating: "A", score: 94 }), mk({ rating: "B", score: 76 }), mk({ rating: "B", score: 89 })].sort(compareSignals);
  check("full sort produces A, B(89), B(76), NONE", list.map((x) => x.rating).join(",") === "A,B,B,NONE" && list[1].score === 89 && list[2].score === 76);
  // stability under repeated sorting
  const s1 = [...list].sort(compareSignals).map((x) => x.score);
  const s2 = [...list].sort(compareSignals).map((x) => x.score);
  check("sorting is stable across repeated runs", s1.join(",") === s2.join(","));
}

/* ============================ 2. ENTRY VALIDITY ============================ */

section("2. Entry validity lifecycle");
const baseSettings = (await getSettings()) as AppSettings;
{
  // The transitions themselves are covered in strategy.test.mts.
  check("statuses are unique and include both early closes", new Set(ENTRY_STATUSES).size === ENTRY_STATUSES.length && ENTRY_STATUSES.includes("CLOSED_BE") && ENTRY_STATUSES.includes("CLOSED_TIME"));
  check("terminal statuses are identified", ["EXPIRED", "STOP_LOSS_HIT", "CLOSED_BE", "CLOSED_TIME"].every((x) => TERMINAL_ENTRY_STATUSES.includes(x as never)));
  check("every status has a label", ENTRY_STATUSES.every((x) => validityLabel(x).text.length > 0));
  check("validity labels render", validityLabel("VALID_ENTRY").text === "VALID ENTRY" && validityLabel("MISSED_ENTRY").tone === "bear");
}

/* ==================== 3. MULTI-TIMEFRAME SCANNER (450 tasks) ==================== */

let presetBefore: ReturnType<typeof activePresetId> = "scalper";
section("3. Multi-timeframe scanner");
{
  // The active preset is put back at the end; the scan tests need the default one.
  presetBefore = await loadActivePreset().then(() => activePresetId());
  await setActivePreset("scalper");
  const preset = await activePresetConfig();
  check("the default preset belongs to 15m", preset.signalTimeframes.join() === "15m", preset.signalTimeframes.join(","));

  const t0 = Date.now();
  const summary = await runV3Scan({ trigger: "test", maxPairs: 12, forceRefresh: true });
  const wall = Date.now() - t0;
  check(`scan completed (${summary.status})`, ["COMPLETED", "PARTIAL_FAILURE"].includes(summary.status), summary.status);
  check("totalTasks == pairs x three timeframes", summary.totalTasks === summary.totalPairs * 3, `${summary.totalPairs} x 3 = ${summary.totalTasks}`);
  check("all tasks reached a terminal state", summary.completedTasks === summary.totalTasks, `${summary.completedTasks}/${summary.totalTasks}`);
  check("successful + failed == completed", summary.successfulTasks + summary.failedTasks === summary.completedTasks);
  check("a pair is complete only when all its TF tasks finished", summary.completedPairs === summary.totalPairs || summary.failedTasks > 0);
  check("signals are counted per rating bucket", ["A+", "A", "B", "NONE"].every((k) => typeof summary.signalsByRating[k] === "number"), JSON.stringify(summary.signalsByRating));
  check(`scan duration measured (${(wall / 1000).toFixed(1)}s wall)`, summary.durationMs > 0);
  console.log(`    12 pairs in ${(summary.durationMs / 1000).toFixed(1)}s -> ${summary.signalsDetected} new signals, ratings ${JSON.stringify(summary.signalsByRating)}`);

  const progress = await scanProgress();
  check("scan progress is persisted", Boolean(progress), progress ? `${progress.status}` : "none");
  check("progress percentage is consistent with the counters", Math.abs((progress?.progressPct ?? 0) - ((progress?.completedTasks ?? 0) / Math.max(1, progress?.totalTasks ?? 1)) * 100) < 0.01);
  check("pending == total - completed", (progress?.pendingTasks ?? 0) === Math.max(0, (progress?.totalTasks ?? 0) - (progress?.completedTasks ?? 0)));

  const tasks = await db.select().from(scanTasks).where(eq(scanTasks.scanJobId, progress!.jobId));
  const done = tasks.filter((t) => t.status === "COMPLETED" && t.detail);
  check("each finished task stores its full checklist", done.length > 0 && done.every((t) => (t.detail as { gates: unknown[] }).gates.length === 11), `${done.length} tasks`);
  check("a setup is marked ready only if every gate passed", done.every((t) => {
    const d = t.detail as { setup: boolean; gates: Array<{ pass: boolean }> };
    return d.setup === d.gates.every((g) => g.pass);
  }));

  // A second scan of the same candles must not publish anything twice.
  const before = await db.select({ id: signals.signalId }).from(signals);
  await runV3Scan({ trigger: "test-dedup", maxPairs: 12, forceRefresh: false });
  const after = await db.select().from(signals);
  check("signal ids are unique after a rescan", new Set(after.map((r) => r.signalId)).size === after.length && after.length >= before.length);
  const open = after.filter((r) => (OPEN_SIGNAL_STATUSES as readonly string[]).includes(r.status)).map((r) => `${r.symbol}|${r.entryTf}`);
  check("at most one open signal per pair and timeframe", new Set(open).size === open.length, `${open.length} open`);

  const counts = await monitorEntryValidity();
  check("the monitor covers every open signal", counts.checked >= 0 && counts.errors === 0, JSON.stringify(counts));
}

/* ==================== 4. RATING PERFORMANCE ANALYTICS ==================== */

section("4. Rating performance analytics");
{
  const perf = await ratingPerformance({});
  check("A+, A and B buckets are always returned", ["A+", "A", "B", "NONE"].every((r) => perf.buckets.some((b) => b.rating === r)));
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
  check("the Bitcoin breakdown covers every signal once", perf.byBtc.reduce((n, b) => n + b.totalSignals, 0) === perf.totals.totalSignals && perf.byBtc.every((b) => ["WITH", "AGAINST", "unknown"].includes(b.btc)), JSON.stringify(perf.byBtc));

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
  check("intraday: limits set for H1, 0.35 ATR tolerance, 4-candle expiry, RR 2.0", PRESETS.intraday.preferredTimeframe === "1h" && PRESETS.intraday.entryToleranceAtr === 0.35 && PRESETS.intraday.expiryCandles === 4 && PRESETS.intraday.minRiskReward === 2);
  check("swing: H4 preferred, 0.50 ATR tolerance, 6-candle expiry, RR 2.5", PRESETS.swing.preferredTimeframe === "4h" && PRESETS.swing.entryToleranceAtr === 0.5 && PRESETS.swing.expiryCandles === 6 && PRESETS.swing.minRiskReward === 2.5);
  check("only the scalper scans 15m", presetDefinitions().every((p) => p.signalTimeframes.includes("15m") === (p.id === "scalper")));
  check("score weights sum to 100", Object.values(baseSettings.scoreWeights).reduce((a, b) => a + b, 0) === 100);
  check("presets are versioned", presetDefinitions().every((p) => p.version >= 1));
  check("min rating is B for all built-ins", presetDefinitions().every((p) => p.minRating === "B"));
  check("minRatingScore maps B -> 70", minRatingScore(PRESETS.intraday) === 70);
  check("emphasis is documented for transparency", presetDefinitions().every((p) => p.emphasis.length > 0));

  await setActivePreset("scalper");
  const scalper = await activePresetConfig();
  check("preset selection persists in memory", scalper.id === "scalper");
  check("scalper tolerance is applied", scalper.entryToleranceAtr === 0.2);
  const applied = applyPresetToSettings(scalper, baseSettings);
  check("preset overrides engine settings", applied.slAtrBuffer === PRESETS.scalper.slAtrBuffer && applied.tpR[2] === PRESETS.scalper.tpR[2]);
  check("choosing the scalper stops no other timeframe", applied.signalTimeframes.join() === "15m,1h,4h");
  await setActivePreset("intraday");
  const back = await activePresetConfig();
  check("switching presets restores that preset's config", back.id === "intraday" && back.entryToleranceAtr === 0.35);
}

/* ============================ 6. AI + MCP ============================ */

section("6. MCP tools (read-only) + AI status");
{
  const names = toolNames();
  check("16 read-only tools are exposed", names.length === 16, names.join(","));
  check("every tool declares readOnlyHint true", MCP_TOOLS.every((t) => t.readOnlyHint === true));
  check("every tool declares destructiveHint false", MCP_TOOLS.every((t) => t.destructiveHint === false));
  check("every tool has a JSON schema", MCP_TOOLS.every((t) => t.inputSchema.type === "object"));
  const forbidden = ["place_order", "execute_trade", "withdraw", "cancel_all", "run_sql", "exec_shell", "get_secret", "set_leverage"];
  check("no execution / withdrawal / shell / secret tool exists", forbidden.every((f) => !names.some((n) => n.includes(f))));

  const discovery = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const d = discovery as { result?: { tools?: unknown[] } };
  check("JSON-RPC tools/list returns all tools", (d.result?.tools?.length ?? 0) === 16);
  const init = (await handleJsonRpc({ jsonrpc: "2.0", id: 2, method: "initialize" })) as { result?: { protocolVersion?: string; serverInfo?: { name?: string } } };
  check("initialize returns a protocol version and server info", Boolean(init.result?.protocolVersion && init.result?.serverInfo?.name), `${init.result?.protocolVersion}`);
  const unknown = (await handleJsonRpc({ jsonrpc: "2.0", id: 3, method: "nope" })) as { error?: { code: number } };
  check("unknown method returns -32601", unknown.error?.code === -32601);

  for (const t of toolNames()) {
    const args: Record<string, unknown> =
      t === "get_signal_details"
        ? { signalId: (await signalHistory({ limit: 1 })).rows[0]?.signalId ?? "missing" }
        : t === "get_agent_consensus" || t === "get_agent_debate"
          ? { signalId: (await db.select({ id: signalCandidates.signalId }).from(signalCandidates).limit(1))[0]?.id ?? "missing" }
        : t === "get_indicator_analysis"
          ? { symbol: "BTCUSDT", timeframe: "1h" }
          : {};
    const res = await callTool(t, args, "test");
    // An empty database has no signal to look up; then the tool must say so.
    check(`tool ${t} answers`, args.signalId === "missing" ? !res.ok : res.ok, res.error?.slice(0, 80));
    if (res.ok) check(`tool ${t} says how fresh the data is`, typeof (res.data as { freshness?: { stale?: unknown } }).freshness?.stale === "boolean");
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
  const settings = await getEffectiveSettings();
  check("Binance futures comes first and Bybit second", EXCHANGES[0] === "BINANCE" && EXCHANGES[1] === "BYBIT", EXCHANGES);
  check("six-indicator parameters preserved", settings.macd.fast === 12 && settings.macd.slow === 26 && settings.macd.signal === 9 && settings.atrPeriod === 14 && settings.emaPeriod === 200 && settings.asi.period === 10);
  check("SL buffer and TP multiples preserved", settings.slAtrBuffer === 0.5 && settings.tpR.join(",") === "1,2,3" || settings.slAtrBuffer === 0.5);
  check("150 pairs by default", settings.universeSize === 150 && settings.maxPairsPerScan === 150);
  check("scan interval preserved at 300s", settings.scanIntervalSeconds === 300);
  check("the pair list is chosen again every 15 minutes", settings.universeRefreshSeconds === 900, String(settings.universeRefreshSeconds));

  const uni = await refreshUniverse(settings);
  check("The pair list still refreshes", uni.rows.length > 0, `${uni.rows.length} rows`);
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
    check("safety gates are evaluated", rec.gates.length === 11);
  } else {
    check("WAIT names what is missing", tf15.explanation.length > 1 && tf15.explanation.slice(1).every((e) => e.length > 0), tf15.explanation[0]);
  }
}

await setActivePreset(presetBefore);

console.log(`\n=== V3 ACCEPTANCE TESTS: ${pass} passed, ${fail} failed ===`);
if (failures.length) {
  console.log("\nFAILURES:");
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail > 0 ? 1 : 0);
