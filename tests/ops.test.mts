/**
 * The agents: their tasks by the clock, what survives a crash, what they remember, and the path of an idea from a losing
 * signal to a verdict. The signals are made up. The part with a database only runs on one whose name ends in "_test".
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:ops
 */
import "./env.mts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.DATABASE_URL ??= "postgres://none:none@127.0.0.1:1/none";
const { DEFAULT_SETTINGS, LAB_ONLY, OPPORTUNITY_STRATEGIES } = await import("../src/lib/config");
const { strategyRegister, strategyLabel } = await import("../src/lib/engine/strategies");
const { stageOf, STAGES } = await import("../src/lib/engine/stage");
const { conditionsAt } = await import("../src/lib/intel/conditions");
const { buildSeries } = await import("../src/lib/engine/confluence");
const { REGIMES } = await import("../src/lib/intel/regime");
const { CREW } = await import("../src/lib/intel/orchestrator");
const { JOBS, ideaKey, verdictOn } = await import("../src/lib/ops/jobs");
const { buildDigest, digestAlert } = await import("../src/lib/ops/digest");
const { buildProposal } = await import("../src/lib/ops/proposal");
const { ProposalView } = await import("../src/components/FinalProposal");
const { promotionProblem } = await import("../src/lib/lab/registry");
const { OWN_WATCHED, withOwnTrials } = await import("../src/lib/lab/trials");
const { AXIS_MS } = await import("../src/lib/ops/malay");
const { Report } = await import("../src/components/WeeklyReport");
const { nextPeriod, periodOf } = await import("../src/lib/ops/clock");
const { sanitizeSettingsPatch } = await import("../src/lib/settings-validator");
const { tryIdeas } = await import("../src/lib/lab/cli");
const { emptyState, LAB_RULES, stateSchema } = await import("../src/lib/lab/report");
const { study } = await import("../src/lib/lab/study");
const { applyPatch, AXIS_KEYS, baseSettings, patchHash, patchKey } = await import("../src/lib/lab/space");
const { WEEK } = await import("../src/lib/lab/tally");
const { evidence } = await import("../src/components/OperationsCentre");
const { statsOf, streaks, stability } = await import("../src/lib/engine/signalResults");
type Tally = import("../src/lib/lab/tally").Tally;
type Observation = import("../src/lib/lab/evaluate").Observation;

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 600)}`}`);
}
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const s = structuredClone(DEFAULT_SETTINGS);

console.log("1. The register of strategies");
{
  const list = strategyRegister(s.opportunities.strategies);
  check("every strategy has a card with its assumption, entry, end and ranges", list.length === OPPORTUNITY_STRATEGIES.length && list.every((x) => [x.description, x.assumes, x.entry, x.invalid].every((t) => t.length > 15) && x.ranges.length > 0 && x.family !== null && x.version >= 1));
  check("suited and unsuited markets are real and do not overlap", list.every((x) => [...x.suits, ...x.avoids].every((r) => REGIMES.includes(r)) && !x.suits.some((r) => x.avoids.includes(r))));
  check("the ones of the lab are not running", list.filter((x) => x.status === "LAB_ONLY").map((x) => x.id).sort().join() === [...LAB_ONLY].sort().join());
  check("a signal can name the version of its rule", strategyLabel("TREND") === "TREND/1" && strategyLabel("STRICT") === "STRICT");
}

console.log("1b. The weekly report (made-up numbers)");
{
  const sum = (trades: number, expectancy: number, half: number) => ({ trades, expectancy, winRate: 0.5, profitFactor: 1, perWeek: 9, low: expectancy - half, high: expectancy + half, costs50: null, gross: null });
  const trial = (tf: string, kind: string, group: string, tried: ReturnType<typeof sum>, verdict = "NO_BETTER", rules = LAB_RULES) => ({ tf, kind, group, key: group, patch: {}, cause: null, idea: `try ${group}`, at: "2026-12-30", rules, fromMs: 0, toMs: 1, tried, running: sum(9000, -0.06, 0.01), ahead: null, verdict, reason: "" });
  const row = (tf: string, strategy: string, n: number, average: number) => ({ tf, strategy, n, wins: Math.round(n * 0.45), r: n * average, sq: n * (1 + average * average), weekN: 10, weekR: 1 });
  const trials = [trial("1h", "STRATEGY", "SR_REACTION", sum(20000, -0.05, 0.02)), trial("15m", "STRATEGY", "MACD_SHIFT", sum(90000, -0.08, 0.01)), trial("1h", "STRATEGY", "TREND", sum(20000, 0.01, 0.03)), trial("1h", "HYPOTHESIS", "stop", sum(50000, -0.048, 0.01), "BETTER"), trial("4h", "HYPOTHESIS", "old", sum(50000, 0.2, 0.01), "BETTER", "v1/1")] as never;
  const live = [row("1h", "SR_REACTION", 400, -0.4), row("1h", "TREND", 400, 0.3), row("1h", "PULLBACK", 99, -2), row("15m", "MACD_SHIFT", 400, 0.3), row("4h", "TREND", 40, -0.5)];
  const ready = (id: string, tf: "15m" | "1h" | "4h", problem: string | null) => ({ id, tf, against: "X.0", forward: { days: 30, trades: 150, average: 0.02, running: -0.05, ahead: 0.9 }, problem });
  const d = buildDigest(live, { trials }, []), [m15, h1, h4] = d;
  check("the weakest and strongest stand beside their history", h1.weakest?.id === "SR_REACTION" && h1.weakest.history === "AGREES" && h1.strongest?.id === "TREND" && h1.strongest.history === "UNCLEAR", h1);
  check("a live winner that lost on history is marked as contradicted", m15.strongest?.history === "OPPOSITE" && m15.weakest === null, m15);
  check("under a hundred signals nothing is judged", h4.verdict === "TOO_FEW" && h4.weakest === null && h1.weakest?.id !== "PULLBACK");
  check("an idea that loses less is not called profitable, and older rules do not count", h1.idea?.profitable === false && h1.idea.average < 0 && h4.idea === null, [h1.idea, h4.idea]);
  check("the total holds every signal, also of small strategies", h1.trades === 899 && Math.abs((h1.average as number) - (400 * -0.4 + 400 * 0.3 + 99 * -2) / 899) < 1e-9);
  const waiting = buildDigest(live, { trials }, [ready("H1.1", "1h", null), ready("H4.1", "4h", "Watched for 3 of 28 days"), ready("M15.1", "15m", null)]);
  check("only a proven H1 or H4 configuration asks for a decision", waiting.flatMap((f) => f.ready.map((c) => c.id)).join() === "H1.1" && waiting[2].watched === 1);
  check("the alert says whether a decision is needed", digestAlert(d).title.includes("tiada keputusan") && digestAlert(waiting).message.includes("H1.1") && !digestAlert(waiting).message.includes("M15.1"));
  const html = (x: typeof d) => renderToStaticMarkup(createElement(Report, { data: { stored: true, from: 0, to: 7 * DAY, digest: x } as never }));
  check("the page warns of a contradiction and asks only when something waits", html(d).includes("Sejarah bercanggah") && html(d).includes("Tiada keputusan diperlukan") && html(waiting).includes("1 preset menunggu") && html(waiting).includes("#cadangan"));
  check("without any signal it still reads", buildDigest([], { trials: [] }, []).every((f) => f.average === null && f.verdict === "TOO_FEW") && !html(buildDigest([], { trials: [] }, [])).includes("NaN"));
}

console.log("1c. The final proposal (made-up numbers)");
{
  const base = baseSettings("4h"), at = Date.now(), guard = s.lab;
  const jobs = {
    DATA: { at, status: "DONE", result: { late: false, charts: 150, failedCharts: 0, exchange: "okx" } }, REGIME: { at, status: "DONE", result: { btc: { "4h": "STRONG_BULL" } } },
    PERFORMANCE: { at, status: "DONE", result: { frames: [{ tf: "4h", ended: 210, winRate: 0.49, average: -0.12, low: -0.24, high: -0.01 }] } }, EXPOSURE: { at, status: "DONE", result: { withinLimits: true, paperPositions: 1, oneSided: false } },
    INVESTIGATE: { at, status: "DONE", result: { frames: [] } }, CHECK: { at, status: "DONE", result: { problems: [] } },
  };
  const frame = (watched: unknown[] = []) => ({ tf: "4h" as const, runningId: "H4.0", now: base, base, trials: [], study: { compared: 110, opened: true, verdict: "REJECTED" }, cause: null, watched }) as never;
  const one = (id: string, problem: string | null, verdict = "VALIDATED") => ({ id, patch: { set: { minStop: 4, hold: 24 }, skip: ["SR_REACTION|RANGING|*"] }, verdict, problem, forward: { days: 12, trades: 60, average: 0.02, running: -0.05, ahead: 0.75 } });
  const [keep] = buildProposal([frame()], jobs, guard, at), [watch] = buildProposal([frame([one("H4.1", "Watched for 12 of 28 days")])], jobs, guard, at), [go] = buildProposal([frame([one("H4.1", "Watched for 12 of 28 days"), one("H4.2", null, "LOSES_LESS")])], jobs, guard, at);
  const say = (f: typeof keep, a: string) => f.opinions.find((o) => o.agent === a);
  check("each of the twelve agents speaks once", [keep, watch, go].every((f) => f.opinions.map((o) => o.agent).sort().join() === Object.keys(CREW).sort().join()), keep.opinions.map((o) => o.agent));
  check("without a candidate the running settings stay, and a loss is said", keep.conclusion === "KEEP" && keep.candidate === null && !keep.settings.some((x) => x.changed) && !!say(keep, "CHIEF")?.text.includes("masih rugi"), say(keep, "CHIEF"));
  check("a candidate that is not proven is shown but cannot be approved", watch.conclusion === "WATCHING" && watch.candidate?.ready === false && !!say(watch, "CHIEF")?.text.includes("12 daripada 28 hari"), say(watch, "CHIEF"));
  const idea = { ...one("H4.101", null, "WATCH_ONLY"), problem: promotionProblem({ stage: "SHADOW", rules: LAB_RULES, verdict: "WATCH_ONLY" }, { days: 90, trades: 900, average: 0.2, running: -0.1, ahead: 1 }, guard, "USER") };
  const [followed] = buildProposal([frame([idea])], jobs, guard, at), [both] = buildProposal([frame([idea, one("H4.3", "Watched for 12 of 28 days")])], jobs, guard, at);
  check("an idea followed for evidence can never be approved, however well it does, and stands behind a studied one", idea.problem !== null && followed.conclusion === "WATCHING" && followed.candidate?.ready === false && !!say(followed, "CHIEF")?.text.includes("mengumpul bukti sahaja") && say(followed, "EVOLUTION")?.stance === "NOTE" && both.candidate?.id === "H4.3", [idea.problem, say(followed, "CHIEF")]);
  check("the proven one is asked about first, and losing less is not called profit", go.conclusion === "READY" && go.candidate?.id === "H4.2" && go.candidate.others === 1 && !!say(go, "CHIEF")?.text.includes("belum terbukti untung"), go.candidate);
  check("every setting stands beside what it becomes", go.settings.length === AXIS_KEYS.length && go.settings.filter((x) => x.changed).map((x) => `${x.key} ${x.now}>${x.next}`).join() === "minStop 1.5>4,hold 96>24" && go.exclusions.added.join() === "SR_REACTION|RANGING|*" && go.exclusions.removed.length === 0, go.settings.filter((x) => x.changed));
  check("every setting has a Malay name and is inside its range", AXIS_KEYS.every((k) => AXIS_MS[k]) && go.settings.every((x) => !x.outside), go.settings.filter((x) => x.outside));
  const other = { ...(frame([one("H4.2", null)]) as unknown as Record<string, unknown>), now: applyPatch(base, { set: { minStop: 4, hold: 24 }, skip: ["TREND|RANGING|*"] }) } as never, swap = buildProposal([other], jobs, guard, at)[0];
  check("a swap of exclusions is shown though their number stays", swap.exclusions.added.length === 1 && swap.exclusions.removed.join() === "TREND|RANGING|*" && renderToStaticMarkup(createElement(ProposalView, { data: { at, canOperate: null, frames: [swap] } as never, error: null, message: null, locked: false, act: async () => undefined })).includes("1 ditambah, 1 dibuang"));
  const decided = buildProposal([{ ...(frame() as unknown as Record<string, unknown>), study: { compared: 110, opened: true, verdict: "VALIDATED" } } as never], jobs, guard, at)[0];
  check("a study whose candidate was decided is not called a failure", !!say(decided, "VALIDATOR")?.text.includes("sudah diputuskan") && !!say(keep, "VALIDATOR")?.text.includes("tidak lulus"));
  const old = buildProposal([frame()], { ...jobs, PERFORMANCE: { ...jobs.PERFORMANCE, at: at - 7 * HOUR }, DATA: { ...jobs.DATA, status: "FAILED" } } as never, guard, at)[0];
  check("an old or failed report is not counted as an opinion", say(old, "PERFORMANCE")?.stance === "NO_DATA" && say(old, "DATA")?.stance === "NO_DATA" && !say(old, "CHIEF")?.text.includes("rugi"));
  const silent = buildProposal([frame([one("H4.2", null)])], {}, guard, at)[0];
  check("agents without a report do not hide a proven candidate", silent.conclusion === "READY" && silent.opinions.filter((o) => o.stance === "NO_DATA").length >= 5);
  const late = buildProposal([frame([one("H4.2", null)])], { ...jobs, DATA: { ...jobs.DATA, result: { late: true } } } as never, guard, at)[0];
  check("an objection is told to the operator", say(late, "DATA")?.stance === "AGAINST" && !!say(late, "CHIEF")?.text.includes("1 ejen meminta"), say(late, "CHIEF"));
  const page = (f: typeof keep, locked = false) => renderToStaticMarkup(createElement(ProposalView, { data: { at, canOperate: null, frames: [f] } as never, error: null, message: null, locked, act: async () => undefined }));
  const button = (html: string) => /<button[^>]*>Luluskan[^<]*/.exec(html)?.[0] ?? "";
  check("only a proven candidate has a working approve button", button(page(go)) !== "" && !button(page(go)).includes("disabled") && button(page(watch)).includes("disabled") && button(page(go, true)).includes("disabled") && button(page(keep)) === "" && !page(keep).includes("NaN"), [button(page(go)), button(page(watch))]);
}

console.log("1d. Ideas that are followed for evidence");
{
  const empty = emptyState("2027-01-01T00:00:00.000Z"), with2 = withOwnTrials(empty), ids = (x: typeof empty) => x.configs.filter((c) => c.status === "SHADOW").map((c) => c.id).join();
  check("both are joined once, are valid, and carry the right name", ids(with2) === "H1.101,H4.101" && ids(withOwnTrials(with2)) === "H1.101,H4.101" && stateSchema.safeParse(with2).success && OWN_WATCHED.every((c) => c.hash === patchHash(c.patch)) && ids(empty) === "");
  const dropped = { ...with2, configs: with2.configs.map((c) => (c.id === "H1.101" ? { ...c, status: "DROPPED" as const } : c)) };
  check("one that the lab dropped is not followed again, and older rules get none", ids(withOwnTrials(dropped)) === "H4.101" && ids(withOwnTrials({ ...empty, rules: "v0/1" })) === "");
}

console.log("2. Where a signal stands");
{
  const cases: Array<[string, boolean, number, boolean, string]> = [
    ["WATCHING", false, 0, false, "DETECTED"], ["WAITING_FOR_ENTRY", false, 0, false, "PENDING_ENTRY"], ["ACTIVE", false, 0, false, "ACTIVE"], ["TP1_HIT", false, 1, false, "ACTIVE"], ["STOP_LOSS_HIT", true, 0, false, "SL_HIT"],
    ["CLOSED_TRAIL", true, 1, false, "TP_HIT"], ["TP3_HIT", true, 3, false, "TP_HIT"], ["CLOSED_BE", true, 1, false, "TP_HIT"], ["CLOSED_TIME", true, 0, false, "EXPIRED"], ["EXPIRED", true, 0, false, "EXPIRED"], ["INVALIDATED", true, 0, false, "INVALIDATED"],
    ["MISSED_ENTRY", true, 0, false, "CANCELLED"], ["ACTIVE", false, 0, true, "UNRESOLVED"],
  ];
  check("each status has its stage", cases.every(([a, b, c, d, want]) => stageOf(a, b, c, d) === want), cases.filter(([a, b, c, d, want]) => stageOf(a, b, c, d) !== want));
  check("all nine stages are used", new Set(cases.map((c) => c[4])).size === STAGES.length);
}

console.log("3. Passing states of a market");
{
  const candles = (path: (i: number) => number, n = 420) => Array.from({ length: n }, (_, i) => { const o = path(i - 1), c = path(i); return { openTimeMs: i * HOUR, closeTimeMs: (i + 1) * HOUR - 1, open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c, volume: 100 }; });
  const at = (path: (i: number) => number, i = 419) => conditionsAt(buildSeries(candles(path), s), i);
  const wave = (i: number) => Math.sin(i / 3) * 0.6;
  check("a trend that speeds up is accelerating", at((i) => 100 + wave(i) + (i > 395 ? (i - 395) ** 1.6 * 0.12 : 0)).includes("ACCELERATION"));
  check("a flat market is not", !at((i) => 100 + wave(i)).includes("ACCELERATION"));
  check("a quiet stretch is ready for a break", at((i) => 100 + wave(i) * (i > 385 ? 0.05 : 3)).includes("BREAKOUT_READY"));
  const jump = (i: number) => 100 + wave(i) + (i > 408 ? Math.min(i - 408, 8) * 3 + Math.max(0, i - 416) * 0.1 : 0);
  check("a move far from its average that slows down is running out", [417, 418, 419].some((i) => at(jump, i).includes("EXHAUSTION")));
  const all = buildSeries(candles(jump), s), cut = buildSeries(candles(jump).slice(0, 415), s);
  check("a later candle does not change an earlier reading", JSON.stringify(conditionsAt(all, 414)) === JSON.stringify(conditionsAt(cut, 414)));
}

console.log("4. The clock");
{
  const o = s.operations, now = Date.UTC(2026, 11, 31, 10, 31), iso = (ms: number) => new Date(ms).toISOString();
  check("the quarter begins once its candles have been read", iso(periodOf("CHECK", o, now)) === "2026-12-31T10:15:00.000Z" && iso(periodOf("CHECK", o, now + 2 * MIN)) === "2026-12-31T10:30:00.000Z");
  check("hour, day and week begin where they should", iso(periodOf("SUMMARY", o, now)) === "2026-12-31T10:00:00.000Z" && iso(periodOf("DAY", o, now)) === "2026-12-31T00:00:00.000Z" && iso(periodOf("WEEK", o, now)) === "2026-12-28T00:00:00.000Z", iso(periodOf("WEEK", o, now)));
  check("the next one is always ahead", (["CHECK", "SUMMARY", "DAY", "WEEK"] as const).every((e) => nextPeriod(e, o, now) > now && periodOf(e, o, nextPeriod(e, o, now)) > periodOf(e, o, now)));
  const { patch, rejected } = sanitizeSettingsPatch({ operations: { enabled: false, checkMinutes: 1, summaryMinutes: 90 } });
  check("Settings can change the schedule within its limits", rejected.length === 0 && JSON.stringify(patch.operations) === '{"enabled":false,"checkMinutes":5,"summaryMinutes":90}', { patch, rejected });
  const { research, risk, agents, learning, operations: ops } = DEFAULT_SETTINGS;
  check("everything the risk and agents form sends is taken", sanitizeSettingsPatch({ research, risk, maxSpreadPct: DEFAULT_SETTINGS.maxSpreadPct, agents, learning, operations: ops }).rejected.length === 0);
  check("every job belongs to an agent that exists", Object.values(JOBS).every((j) => j.agent in CREW));
  check("nothing in a job asks a language model", !/askClaude|anthropic/i.test(Object.values(JOBS).map((j) => String(j.run)).join()));
}

console.log("5. Figures");
{
  const cell = { found: 40, ended: 40, wins: 16, tp1: 16, unfilled: 0, unknown: 0, late: 0, sumR: -8, upR: 16, downR: 24, sqR: 40, hours: 80 };
  const x = statsOf([cell]);
  check("average win and loss, time held and range", x.averageWin === 1 && x.averageLoss === -1 && x.averageHours === 2 && Math.abs((x.averageRange?.[0] ?? 0) + 0.2 + 1.96 * Math.sqrt(0.96 / 39)) < 1e-9, x);
  check("a small sample says so", x.sample === "SMALL" && statsOf([{ ...cell, ended: 10 }]).sample === "FEW" && statsOf([]).sample === "NONE" && statsOf([{ ...cell, ended: 100 }]).sample === "ENOUGH");
  check("losses in a row, at worst and now", JSON.stringify(streaks([true, false, false, false, true, false, false])) === '{"worst":3,"now":2}' && streaks([]).worst === 0);
  const w = stability([{ day: "2026-12-07", r: 5, n: 20 }, { day: "2026-12-13", r: 5, n: 20 }, { day: "2026-12-14", r: -4, n: 20 }, { day: "2026-12-21", r: 9, n: 3 }]);
  check("weeks begin on Monday and tiny ones do not count", w.weeks === 2 && w.good === 1 && Math.abs((w.spread as number) - Math.sqrt(2) * 0.225) < 1e-9, w);
  check("a result is told in words", evidence({ scans: { finished: 3, expected: 4 }, problems: ["a", "b"], memoryMb: 210, none: null }).join("|") === "scans: finished 3, expected 4|problems: a; b|memory mb: 210", evidence({ scans: { finished: 3, expected: 4 }, problems: ["a", "b"], memoryMb: 210, none: null }));
}

console.log("6. Ideas are tried once, on years that had no part in them");
const tf = "1h" as const, base = baseSettings(tf);
const W0 = 2800, weeks = 60, span = { fromMs: W0 * WEEK, toMs: (W0 + weeks) * WEEK };
const tally = (r: number, n = 20): Tally => Object.fromEntries(Array.from({ length: weeks }, (_, i) => [W0 + i, [n, n * r + (i % 3) - 1, n / 2, n, n, n]]));
const finding = (patch: unknown, cause = "STOP_TOO_NEAR", group = "Stop under 2 ATR") => ({ cause, group, trades: 100, share: 0.3, average: -0.3, rest: 0, belief: 1, cost: -30, hypothesis: `Try ${group}`, patch });
const state = emptyState("2026-12-31T00:00:00.000Z");
state.pulse = [{ tf, fromMs: 0, toMs: 1, pairs: 1, diagnosis: { findings: [finding({ set: { minStop: 3 } }), finding({ set: { minScore: 80 } }, "TOO_PERMISSIVE", "Score under 80"), finding(null, "ONE_SIDE", "Longs")] } as never }];
let asked = 0;
const evaluate = async (patches: unknown[], got: { fromMs: number; toMs: number }, borders: number[]) => {
  check("a trade that the sealed period decided is left out", borders.includes(span.toMs));
  asked += patches.length;
  check("only the years before the sealed period are read", got.toMs <= span.toMs);
  return Object.fromEntries(patches.map((p) => { const k = patchKey(p as never); return [k, { tally: k === "minStop=3" ? tally(0.1) : k === "only VOLATILITY" ? tally(0.1, 1) : tally(-0.1), signals: 1 }]; }));
};
{
  const first = await tryIdeas(state, tf, span, evaluate as never, 0.19, 60);
  const by = (k: string) => first.find((t) => t.key === k);
  check("every strategy alone, and every idea with a change", first.length === OPPORTUNITY_STRATEGIES.length + 2, first.map((t) => t.key));
  check("better in both halves, the same, and too few are told apart", by("minStop=3")?.verdict === "BETTER" && by("minScore=80")?.verdict === "NO_BETTER" && by("only VOLATILITY")?.verdict === "TOO_FEW", first.map((t) => [t.key, t.verdict, t.ahead]));
  state.trials.push(...first);
  check("what is written can be read again", stateSchema.safeParse(JSON.parse(JSON.stringify(state))).success, stateSchema.safeParse(JSON.parse(JSON.stringify(state))).error?.issues[0]);
  asked = 0;
  check("the same questions are not asked twice", (await tryIdeas(state, tf, span, evaluate as never, 0.19, 60)).length === 0 && asked === 0);
  check("a trial settles an idea; an unknown one stays open", verdictOn(state, tf, { set: { minStop: 3 } })?.status === "PROMISING" && verdictOn(state, tf, { set: { minScore: 80 } })?.status === "REJECTED" && verdictOn(state, tf, { set: { minScore: 85 } }) === null && verdictOn(state, "4h", { set: { minStop: 3 } }) === null);
  check("a cause keeps one name from day to day", ideaKey(tf, { cause: "COSTS", group: "Costs take 0.071R", share: 1 }) === ideaKey(tf, { cause: "COSTS", group: "Costs take 0.069R", share: 1 }) && ideaKey(tf, { cause: "A", group: "x", share: 0.2 }) !== ideaKey(tf, { cause: "A", group: "y", share: 0.2 }));
}
{
  // An idea that came from candles of the sealed period, and is good everywhere.
  const start = W0 * WEEK, seal = (W0 + 130) * WEEK, end = (W0 + 160) * WEEK;
  const list = (r: number, a: number, b: number): Observation[] => Array.from({ length: 160 * 10 }, (_, i): Observation => ({ symbol: `P${i % 7}`, long: i % 2 === 0, at: start + i * (WEEK / 10), exit: start + i * (WEEK / 10) + HOUR, r: r + ((i * 7919) % 11) / 10 - 0.5, status: "X", tpHit: 0, mfe: 0, mae: 0, hold: 1, strategy: "TREND", regime: "RANGING", side: "NONE", grade: "B", score: 72, risk: 2, stopAtr: 2.2, costShare: 0.05, htf: 0.7, structure: 0.7, momentum: 0.7, timing: 0.7, stretch: 1.5, atrRank: 0.5 })).filter((o) => o.at >= a && o.at < b);
  const run = async (patches: never[], p: { fromMs: number; toMs: number }, _: number[], detail: boolean) => Object.fromEntries(patches.map((q) => { const k = patchKey(q), l = list(k.includes("minStop=6") ? 0.4 : -0.1, p.fromMs, p.toMs), t: Tally = {}; for (const o of l) { const c = (t[Math.floor(o.at / WEEK)] ??= [0, 0, 0, 0, 0, 0]); c[0]++; c[1] += o.r as number; if ((o.r as number) > 0) { c[2]++; c[4] += o.r as number; } else c[5] -= o.r as number; c[3] += 0.5; } return [k, { tally: t, signals: l.length, ...(detail ? { list: l } : {}) }]; }));
  const go = (trials: Array<{ patch: never; reason: string }>) => study({ startMs: start, sealMs: seal, endMs: end, firstTrainMs: 52 * WEEK, foldMs: 26 * WEEK, random: 0, refine: 4, seed: 1, costPct: 0.19, base }, run as never, undefined, 0, trials);
  const without = await go([]), withIt = await go([{ patch: { set: { minStop: 6 } } as never, reason: "from a trial" }]);
  check("the study takes the idea of a trial in", without.origins.TRIAL === 0 && withIt.origins.TRIAL === 1 && withIt.candidate?.key.includes("minStop=6") === true, [withIt.verdict, withIt.candidate?.key]);
  check("no fold but the last could have chosen it", withIt.folds.every((f) => !f.chosen));
  check("and it is never called validated, however well it does in the sealed period", withIt.verdict !== "VALIDATED" && withIt.checks.some((c) => c.name === "Thought of before the sealed period" && !c.pass), withIt.checks);
}

if (!new URL(process.env.DATABASE_URL).pathname.endsWith("_test")) {
  console.log("\nThe part with a database was left out: DATABASE_URL does not end in _test.");
} else {
  const { eq, sql } = await import("drizzle-orm");
  const { db } = await import("../src/db");
  const { agentMemory, agentTasks, alerts, labReports, scanJobs, signalConfigs, signalLedger } = await import("../src/db/schema");
  const Q = await import("../src/lib/ops/queue");
  const { remember } = await import("../src/lib/ops/memory");
  const { forgetClock, plan, workOnce } = await import("../src/lib/ops/clock");
  const { digestNow } = await import("../src/lib/ops/digest");
  const { proposalNow } = await import("../src/lib/ops/proposal");
  const { crewReport, operations, knowledge } = await import("../src/lib/ops/view");
  const { researchNow } = await import("../src/lib/ops/research");
  const { signalRecords, readRecordFilter, PAGE } = await import("../src/lib/engine/signalRecords");
  const { forgetAnswers } = await import("../src/lib/answers");
  const { forgetLab, accept } = await import("../src/lib/lab/sync");
  const { Centre } = await import("../src/components/OperationsCentre");
  const { Register } = await import("../src/components/ResearchView");
  await db.execute(sql`truncate agent_tasks, agent_memory, agent_events, alerts, signal_ledger, scan_jobs, lab_reports, signal_configs, signal_config_events, signals, app_settings restart identity cascade`);
  const g = globalThis as unknown as Record<string, unknown>;
  g.__registryState = { active: { id: "TEST", exchange: "TEST" }, activeStatus: "CONNECTED", primary: { id: "TEST" }, reports: [], failover: false, primaryUpSince: null, drops: [], checkedAt: Date.now() + HOUR };
  const now = Date.UTC(2026, 11, 31, 10, 33), task = (job: string, periodMs: number, priority = 5) => ({ agent: "CHIEF" as const, job, objective: `Test ${job}`, periodMs, priority, strategyVersion: "v6" });
  const row = async (key: string) => (await db.select().from(agentTasks).where(eq(agentTasks.key, key)))[0];

  console.log("7. The queue");
  {
    check("a period is planned once", (await Q.enqueue(task("A", 0), now)) && !(await Q.enqueue(task("A", 0), now)));
    await Q.enqueue(task("B", 0, 1), now);
    const [one, two, none] = [await Q.claim(now), await Q.claim(now), await Q.claim(now)];
    check("the most urgent goes first, and nobody gets the same task", one?.job === "B" && two?.job === "A" && none === null, [one?.job, two?.job]);
    check("work that is done keeps its evidence", (await Q.perform(one as never, async () => ({ seen: 3 }), () => now)) === "DONE" && JSON.stringify((await row(Q.taskKey("B", 0))).result) === '{"seen":3}');
    check("a failure is tried again later", (await Q.perform(two as never, async () => { throw new Error("no luck"); }, () => now)) === "QUEUED" && (await Q.claim(now)) === null && (await row(Q.taskKey("A", 0))).error === "no luck");
    const again = await Q.claim(now + 3 * MIN);
    await Q.perform(again as never, async () => { throw new Error("no luck"); }, () => now + 3 * MIN);
    const last = await Q.claim(now + 20 * MIN);
    check("after three times it has failed, and is left alone", (await Q.perform(last as never, async () => { throw new Error("no luck"); }, () => now + 20 * MIN)) === "FAILED" && (await Q.claim(now + DAY)) === null);
    await Q.enqueue(task("C", 0), now);
    const lost = await Q.claim(now);
    await Q.enqueue(task("E", 0), now);
    const leaky = await Q.claim(now);
    await Q.perform(leaky as never, async () => { throw new Error("Failed query: select secret\nparams: 42"); }, () => now);
    check("what a database says does not reach the page", (await row(Q.taskKey("E", 0))).error === "The database refused or did not answer");
    const limits = Q.QUEUE as { limitMs: number }, usual = limits.limitMs;
    limits.limitMs = 30;
    await Q.enqueue(task("F", 0), now);
    check("a task that hangs gives up by itself", (await Q.perform((await Q.claim(now)) as never, () => new Promise(() => undefined), () => now)) === "QUEUED" && (await row(Q.taskKey("F", 0))).error === "It took too long");
    limits.limitMs = usual;
    await db.delete(agentTasks).where(eq(agentTasks.key, Q.taskKey("F", 0)));
    await db.delete(agentTasks).where(eq(agentTasks.key, Q.taskKey("E", 0)));
    check("a task whose server stopped is not taken while its lease runs", (await Q.claim(now + MIN)) === null);
    const taken = await Q.claim(now + 6 * MIN);
    check("and is taken again when it is over", taken?.id === lost?.id && taken?.attempts === 2);
    await Q.perform(lost as never, async () => ({ from: "the first" }), () => now + 7 * MIN);
    check("the one that was given up on cannot write its end over the second", (await row(Q.taskKey("C", 0))).status === "RUNNING");
    await Q.perform(taken as never, async () => ({ from: "the second" }), () => now + 8 * MIN);
    check("the second can", JSON.stringify((await row(Q.taskKey("C", 0))).result) === '{"from":"the second"}');
    await Q.enqueue(task("D", 0), now);
    await Q.enqueue(task("D", 15 * MIN), now);
    check("a newer period replaces one nobody got to", (await row(Q.taskKey("D", 0))).status === "REPLACED" && (await row(Q.taskKey("D", 15 * MIN))).status === "QUEUED");
  }

  console.log("8. What is remembered");
  {
    const m = { key: "K1", kind: "HYPOTHESIS" as const, agent: "INVESTIGATOR" as const, taskId: 1, strategyVersion: "v6", subject: "S", text: "first", dataset: "d" };
    check("something new is told", (await remember([m])).join() === "K1");
    await remember([{ ...m, text: "again" }]);
    await remember([{ ...m, text: "second", taskId: 2 }]);
    const [r] = await db.select().from(agentMemory).where(eq(agentMemory.key, "K1"));
    check("a task done twice counts once, a second day counts again", r.seen === 2 && r.text === "second", r);
    await remember([{ ...m, key: "K2", kind: "RESULT", text: "it lost" }]);
    await remember([{ ...m, key: "K2", kind: "RESULT", text: "it won", taskId: 9 }]);
    check("a result is never rewritten", (await db.select().from(agentMemory).where(eq(agentMemory.key, "K2")))[0].text === "it lost");
  }

  console.log("9. From losing signals to a verdict");
  {
    await db.execute(sql`truncate agent_tasks, agent_memory restart identity`);
    const M15 = 15 * MIN, plan0 = (at: number) => ({ direction: "LONG", entry: 100, zoneLow: 99.9, zoneHigh: 100.1, stop: 98, tp: [102, 104, 106], confirmedMs: at, entryExpiresMs: at + 4 * M15, maxHoldMs: 96 * M15, trail: 1 });
    // Twenty weeks: signals with weak momentum lose, the others win a little.
    const rows = Array.from({ length: 1200 }, (_, i): typeof signalLedger.$inferInsert => {
      const weak = i % 3 === 0, at = now - 140 * DAY + i * (138 * DAY / 1200), win = weak ? i % 4 === 0 : i % 5 < 3, r = win ? 1 : -1;
      return { id: `S${i}`, exchange: "TEST", symbol: `P${i % 9}USDT`, tf: "1h", direction: i % 2 ? "LONG" : "SHORT", grade: "B", score: 72, strategy: weak ? "MACD_SHIFT" : "TREND", strategyVersion: "v6", confirmedAt: new Date(at), plan: plan0(at), readTo: at + HOUR, costPct: 0.19, status: win ? "CLOSED_TRAIL" : "STOP_LOSS_HIT", tpHit: win ? 1 : 0, r, closedAt: new Date(at + 2 * HOUR), regime: "WEAK_BULL", configId: "H1.0",
        state: { phase: "CLOSED", status: win ? "CLOSED_TRAIL" : "STOP_LOSS_HIT", fill: 100, filledMs: at, tpHit: win ? 1 : 0, exit: 98, closedMs: at + 2 * HOUR, mfe: 1, mae: -1, r, ambiguous: false }, context: { side: "WITH", parts: { htf: 0.8, structure: 0.7, momentum: weak ? 0.2 : 0.8 }, stopAtr: 2.5, costShare: 0.05, readings: { stretch: 1.2, atrRank: 0.5 }, conditions: weak ? ["EXHAUSTION"] : [] } };
    });
    await db.insert(signalLedger).values(rows);
    await db.insert(scanJobs).values({ status: "COMPLETED", totalPairs: 150, completedPairs: 150, successfulTasks: 450, startedAt: new Date(now - MIN), completedAt: new Date(now - 30_000), durationMs: 20_000 });
    g.__market = { at: now, exchange: "TEST", btc: { "1h": { regime: "WEAK_BULL", confidence: 70, bars: 12, sinceMs: now - 12 * HOUR, transition: null, closeMs: now - HOUR, evidence: ["EMA 20, 50 and 200 are in rising order"] } }, breadth: {} };
    forgetClock(); forgetLab(); forgetAnswers();
    const shared = { ...structuredClone(state), updatedAt: new Date(now).toISOString() };
    shared.trials.push({ ...shared.trials[0], kind: "HYPOTHESIS", key: "needMomentum=0.4", patch: { set: { needMomentum: 0.4 } }, group: "Momentum below 0.4", cause: "WEAK_MOMENTUM", verdict: "NO_BETTER", reason: "no better" });
    shared.history.push({ id: "H1-x", tf, at: new Date(now - DAY).toISOString(), compared: 108, verdict: "REJECTED", reason: "Failed: above zero", config: null, sealFromMs: 1, sealToMs: 2, opened: true });
    await accept(shared);
    const made = await plan(s, now);
    check("waking plans the newest period of each job and no older one", made === Object.keys(JOBS).length && (await plan(s, now)) === 0, made);
    const ends: string[] = [];
    for (let e = await workOnce(s, now); e; e = await workOnce(s, now)) ends.push(e);
    check("all jobs run, the checks first", ends.length === Object.keys(JOBS).length && ends.every((e) => e.endsWith(":DONE")) && ends[0] === "CHECK:DONE", ends);
    if (!ends.every((e) => e.endsWith(":DONE"))) console.log((await db.select().from(agentTasks)).filter((t) => t.error).map((t) => [t.job, t.error]));
    const memory = await db.select().from(agentMemory), idea = memory.find((x) => x.key.startsWith("IDEA:1h:WEAK_MOMENTUM"));
    check("weak momentum was found to lose and became an idea", idea !== undefined, memory.map((x) => x.key));
    check("the test that had been made settled it the same day", idea?.status === "REJECTED" && idea.interpretation?.includes("no better") === true, idea);
    check("other ideas stay open until they are tested", memory.some((x) => x.kind === "HYPOTHESIS" && x.status === "OPEN"));
    check("what wins was written down as well", memory.some((x) => x.key.startsWith("WINS:1h:strategy:TREND")), memory.filter((x) => x.key.startsWith("WINS")).map((x) => x.key));
    check("a strategy that clearly loses was noticed", memory.some((x) => x.key === "LOSING:1h:MACD_SHIFT"));
    check("the study and its decision are two records", memory.some((x) => x.key.startsWith("STUDY:H1-x") && x.kind === "RESULT") && memory.some((x) => x.key.startsWith("VERDICT:H1-x") && x.kind === "DECISION" && x.decision === "KEEP"));
    check("every record says what it is based on", memory.every((x) => x.dataset.length > 5 && x.strategyVersion.length > 1 && x.agent in CREW));

    const weeks = memory.filter((x) => x.key.startsWith("WEEK:")), told1 = await db.select().from(alerts).where(eq(alerts.type, "WEEKLY_REPORT"));
    const frame = (weeks[0]?.results as { digest: ReturnType<typeof buildDigest> } | undefined)?.digest.find((f) => f.tf === "1h");
    const ended = rows.filter((x) => (x.closedAt as Date).getTime() < (weeks[0]?.periodTo?.getTime() ?? 0));
    check("the week holds the report, with the signals that ended before it", weeks.length === 1 && frame?.trades === ended.length && frame.weakest?.id === "MACD_SHIFT" && frame.strongest?.id === "TREND", [frame?.trades, ended.length]);
    check("and was told once", told1.length === 1 && told1[0].title.startsWith("Laporan mingguan"), told1);
    forgetAnswers();
    const shown = await digestNow();
    check("the page reads the stored report", shown.stored && shown.to === weeks[0].periodTo?.getTime() && JSON.stringify(shown.digest) === JSON.stringify((weeks[0].results as { digest: unknown }).digest));
    const old = weeks[0].results as { digest: ReturnType<typeof buildDigest> };
    await db.update(agentMemory).set({ results: { ...old, digest: old.digest.map((f) => (f.tf === "1h" ? { ...f, watched: 1, ready: [{ id: "H1.1", against: "H1.0", forward: null }] } : f)) } }).where(eq(agentMemory.key, weeks[0].key));
    forgetAnswers();
    check("a decision that was made since is no longer asked for", (await digestNow()).digest.every((f) => f.ready.length === 0 && f.watched === (f.tf === "15m" ? 0 : 1)));
    await db.delete(agentMemory).where(eq(agentMemory.key, weeks[0].key));
    forgetAnswers();
    const early = await digestNow();
    check("before the first report it shows the last seven days and says so", !early.stored && early.digest.length === 3 && early.to - early.from === 7 * DAY);
    await db.insert(agentMemory).values(weeks);

    const final = await proposalNow();
    check("the final proposal shows H1 and H4 only, and what is followed for evidence cannot be approved", final.frames.map((f) => `${f.tf} ${f.runningId} ${f.conclusion} ${f.candidate?.id} ${f.candidate?.ready}`).join() === "1h H1.0 WATCHING H1.101 false,4h H4.0 WATCHING H4.101 false" && final.frames.every((f) => f.opinions.length === 12), final.frames.map((f) => f.opinions));
    await db.insert(signalConfigs).values({ id: "H4.99", tf: "4h", patch: { set: { minStop: 4 } }, hash: "test", rules: LAB_RULES, stage: "SHADOW", verdict: "VALIDATED", reason: "made up" });
    forgetAnswers();
    const shadowed = (await proposalNow()).frames[1];
    check("a watched configuration appears with its change, and cannot be approved before its proof", shadowed.conclusion === "WATCHING" && shadowed.candidate?.id === "H4.99" && !shadowed.candidate.ready && shadowed.settings.filter((x) => x.changed).map((x) => x.key).join() === "minStop", shadowed.candidate);
    const { act } = await import("../src/lib/lab/control");
    check("the approval itself refuses it too", await act({ action: "activate", id: "H4.99" }, "").then(() => false, (e: Error) => e.message.includes("no results on new candles")));
    await db.delete(signalConfigs).where(eq(signalConfigs.id, "H4.99"));
    forgetAnswers();

    forgetClock();
    check("a restart in the same period does nothing twice", (await plan(s, now + MIN)) === 0 && (await workOnce(s, now + MIN)) === null);
    const before = memory.length;
    forgetClock();
    await plan(s, now + DAY);
    for (let e = await workOnce(s, now + DAY); e; e = await workOnce(s, now + DAY));
    const after = await db.select().from(agentMemory);
    check("the next day the same ideas are counted, not written again", after.filter((x) => x.kind === "HYPOTHESIS").length === memory.filter((x) => x.kind === "HYPOTHESIS").length && (after.find((x) => x.key === idea?.key)?.seen ?? 0) === 2 && after.length >= before, [before, after.length]);
    check("an idea that was settled stays settled", after.find((x) => x.key === idea?.key)?.status === "REJECTED");
    check("the day after sleeping ten hours, one check was planned and not forty", (await db.select().from(agentTasks).where(eq(agentTasks.job, "CHECK"))).length === 2);
    check("no result of a signal changed on the way", (await db.select({ n: sql<number>`count(*)::int`, r: sql<number>`sum(r)::float8` }).from(signalLedger))[0].r === rows.reduce((a, x) => a + (x.r as number), 0));
    await db.delete(labReports).where(eq(labReports.id, "none"));

    await remember([{ key: idea?.key as string, kind: "HYPOTHESIS", agent: "INVESTIGATOR", taskId: 999, strategyVersion: "v6", subject: "S", text: "another change", dataset: "ledger", config: { patch: { set: { needMomentum: 0.5 } } } }]);
    const changed = (await db.select().from(agentMemory).where(eq(agentMemory.key, idea?.key as string)))[0];
    check("the same cause with another change is a new question", changed.status === "OPEN" && changed.interpretation === null && JSON.stringify(changed.config).includes("0.5"), changed);

    console.log("10. The pages");
    forgetAnswers();
    const o = JSON.parse(JSON.stringify(await operations()));
    const seen = (id: string) => o.agents.find((a: { id: string }) => a.id === id);
    check("twelve agents, and those with stored work have a last success", o.agents.length === 12 && ["CHIEF", "DATA", "REGIME", "SIGNALS", "PERFORMANCE", "INVESTIGATOR", "EVOLUTION", "VALIDATOR", "RELIABILITY", "RESEARCHER", "TECHNICAL"].every((id) => seen(id).lastSuccessAt !== null), o.agents.map((a: { id: string; state: string }) => [a.id, a.state]));
    const told = JSON.parse(JSON.stringify(await crewReport())), job = (r: typeof told, id: string) => r.agents.flatMap((a: { jobs: unknown[] }) => a.jobs).find((j: { job: string }) => j.job === id);
    check("the health report has all twelve and every job, with its result", told.error === null && told.agents.length === 12 && Object.keys(JOBS).every((id) => job(told, id)) && job(told, "CHECK").lastStatus === "DONE" && Array.isArray(job(told, "CHECK").result.problems) && Number.isFinite(Date.parse(job(told, "CHECK").lastFinishedAt)), told);
    const html = renderToStaticMarkup(createElement(Centre, { data: o, error: null }));
    check("the page shows evidence and no fault", html.includes("agents have done their work") && html.includes("Platform Reliability Engineer") && !html.includes("Last task failed"), html.slice(0, 300));
    await db.insert(agentTasks).values({ key: "X", agent: "DATA", job: "DATA", objective: "Broken", periodAt: new Date(now + 2 * DAY), priority: 1, nextAt: new Date(now), strategyVersion: "v6", status: "FAILED", error: "The exchange did not answer", finishedAt: new Date(now + 3 * DAY) });
    forgetAnswers();
    const bad = JSON.parse(JSON.stringify(await operations()));
    check("a failed task is shown with its reason", bad.agents.find((a: { id: string }) => a.id === "DATA").state === "ERROR" && renderToStaticMarkup(createElement(Centre, { data: bad, error: null })).includes("The exchange did not answer"));
    const broken = await crewReport();
    check("the health report names a failed job and its reason", broken.agents.find((a) => a.id === "DATA")?.state === "ERROR" && job(broken, "DATA").lastStatus === "FAILED" && job(broken, "DATA").error === "The exchange did not answer", broken.agents.find((a) => a.id === "DATA"));
    await db.execute(sql`truncate agent_tasks, agent_events, scan_jobs restart identity cascade`);
    await db.execute(sql`truncate signal_ledger`);
    forgetAnswers();
    const idle = await operations();
    check("without a stored run nobody is active", idle.agents.filter((a) => a.id !== "RISK").every((a) => a.lastSuccessAt === null && a.state !== "WORKING"), idle.agents.map((a) => [a.id, a.state]));
    const research = JSON.parse(JSON.stringify(await researchNow()));
    const page = renderToStaticMarkup(createElement(Register, { data: research }));
    check("the register shows every strategy and the kinds of knowledge apart", OPPORTUNITY_STRATEGIES.every((id) => page.includes(`${id}/1`)) && ["Questions waiting", "Test results", "Decisions", "Seen lately"].every((x) => page.includes(x)));
    check("the oldest knowledge is still there", (await knowledge()).counts.length > 0);

    console.log("11. The record of signals");
    await db.insert(signalLedger).values(rows.slice(0, PAGE + 5).map((x) => ({ ...x, confirmedAt: rows[0].confirmedAt })));
    const first = await signalRecords(readRecordFilter(new URLSearchParams("")), now), next = await signalRecords(readRecordFilter(new URLSearchParams({ before: first.next as string })), now);
    check("pages join without a hole or a double, also when the time is the same", first.rows.length === PAGE && next.rows.length === 5 && new Set([...first.rows, ...next.rows].map((x) => x.id)).size === PAGE + 5 && next.next === null);
    check("a record has everything that is asked of a signal", first.rows.every((x) => x.id && x.exchange && x.strategyLabel && x.candleClosedAt && x.expiresAt && x.stage && x.targets.length === 3 && x.regime && x.evaluatedTo && x.configId));
    check("won, lost and pair narrow it", (await signalRecords(readRecordFilter(new URLSearchParams("show=lost")), now)).rows.every((x) => (x.r as number) <= 0) && (await signalRecords(readRecordFilter(new URLSearchParams("symbol=p1")), now)).rows.every((x) => x.symbol === "P1USDT"));
    check("odd filters are harmless", readRecordFilter(new URLSearchParams("tf=5m&show=x&before=~&symbol=%27%3B--")).symbol === null && readRecordFilter(new URLSearchParams("before=~a")).before === null);
    check("an impossible page mark is ignored", ["1e20~x", "-9e15~a", "NaN~a"].every((b) => readRecordFilter(new URLSearchParams({ before: b })).before === null) && readRecordFilter(new URLSearchParams("before=5~%00a")).before?.[1] === "a");
    await db.execute(sql`truncate agent_tasks, agent_memory, agent_events, signal_ledger, scan_jobs, lab_reports, signal_configs, signal_config_events restart identity cascade`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
