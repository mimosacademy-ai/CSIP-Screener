/**
 * Runs experiments a small piece at a time. Everything it knows is in the database, so a restart or a server that
 * slept loses at most one pair of work. One lease lets one process work, a stored piece is never computed again,
 * and it stands back whenever a scan runs or the server is busy. It reads history and writes only its own tables,
 * apart from a proposal, which waits for the operator like any other.
 */
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { instruments, researchExperiments, researchUnits } from "@/db/schema";
import { isActiveSignalTimeframe, type AppSettings, STRATEGY_VERSION, type Timeframe, TF_MS } from "@/lib/config";
import { getHistoricalCandles } from "@/lib/engine/candles";
import { mergeDraws, type ChanceDraws } from "@/lib/engine/chance";
import { HTF_CONTEXT } from "@/lib/engine/confluence";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { roundTripCostPct } from "@/lib/engine/trade";
import { log, recordHealth } from "@/lib/health";
import { emit, serverLoad, track } from "@/lib/intel/orchestrator";
import { REGIMES } from "@/lib/intel/regime";
import type { Candle } from "@/lib/providers/types";
import { getProvider } from "@/lib/providers/registry";
import { regimeProfiles } from "./adaptive";
import { choose, judge, rank } from "./judge";
import { applyPoint, around, asVersionParams, coarse, describePoint, type Point, pointKey, pointProblem } from "./space";
import { splitPeriod, type Split } from "./split";
import { beats, believe, metrics, type T } from "./stats";
import { type Bench, comboKey, COMBOS, type Part, PARTS, prepareInSteps, runCombo, runRules, seriesInSteps } from "./variants";

export const KINDS = ["ABLATION", "OPTIMIZE", "SHADOW"] as const;
export type Kind = (typeof KINDS)[number];
export type Variant = { key: string; combo?: Part[]; point?: Point };
type Spec = {
  tf: Timeframe; symbols: string[]; exchange: string; fromMs: number; toMs: number; split: Split;
  /** Settings at the time the question was asked. Later changes do not reach a running experiment. */
  settings: AppSettings;
  variants: Variant[]; fine?: Variant[]; chosen?: Variant | null; neighbours?: Variant[];
  /** Shadow only: nothing before this moment counts. */
  sinceMs?: number; source?: number;
};
export type Experiment = typeof researchExperiments.$inferSelect;
const BASE = "BASE";
const COARSE = 20;
const DAY = 86_400_000;
/** History asked for, by timeframe. Four-hour candles need years to give a hundred trades. */
const DAYS: Record<Timeframe, number> = { "5m": 60, "15m": 180, "1h": 540, "4h": 1_000, "1d": 1_500 };
const LEASE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
export const SHADOW = { minDays: 28, minTrades: 30, maxDays: 120 } as const;
const SHIFTS = Array.from({ length: 40 }, (_, k) => 0.02 + (0.96 * (k + 0.5)) / 40);

/* ------------------------------ asking a question ------------------------------ */

function hash(v: unknown): string {
  let a = 0x811c9dc5;
  for (const c of JSON.stringify(v)) a = Math.imul(a ^ c.charCodeAt(0), 0x01000193);
  return (a >>> 0).toString(36);
}
/** Only what changes a trade. Alerts or the number of pairs do not make it a new question. */
export const rulesHash = (s: AppSettings) =>
  hash([s.smc, s.vuManChu, s.macd, s.asi, s.emaPeriod, s.atrPeriod, s.confluence, s.scoreWeights, s.minScore, s.minRiskReward, s.slAtrBuffer, s.tpR, s.trailAtr, s.entryToleranceAtr, s.entryExpiryCandles, s.maxHoldBars, s.maxStopAtrMultiple, s.minStopAtrMultiple,
    s.minAtrPctOfPrice, s.maxAtrPctOfPrice, s.idealAtrMinPct, s.idealAtrMaxPct, s.feeRatePct, s.slippagePct, s.fundingReservePct, s.execution]);

type Ask = {
  kind: Kind; tf: Timeframe; by: "SYSTEM" | "USER"; variant?: Variant; source?: number;
  settings?: AppSettings; now?: number; /** Explicit research context; never inferred from a chart URL. */
  research?: boolean;
};

/** Stores a question, unless the same one has been asked. */
export async function enqueue(a: Ask): Promise<{ id: number | null; reason: string | null }> {
  if (a.tf === "15m" && a.research !== true) throw new Error("M15 research requires an explicit research request");
  const s = a.settings ?? (await getEffectiveSettings(a.tf, { research: a.tf === "15m" && a.research === true }));
  // A chart or a preset can address M15 without granting permission to run it.
  // Both the research context and the persisted opt-in are required here, so
  // direct callers cannot bypass the route's check.
  if (a.tf === "15m" && s.research.allowM15 !== true) throw new Error("M15 research requires research.allowM15 opt-in");
  const now = a.now ?? Date.now();
  const provider = await getProvider();
  const symbols = (await db.select({ symbol: instruments.symbol }).from(instruments).where(lt(instruments.rank, 9999)).orderBy(asc(instruments.rank)).limit(s.research.pairs)).map((r) => r.symbol);
  if (!symbols.length) return { id: null, reason: "There are no pairs yet. Wait for the first scan." };
  const toMs = Math.floor(now / TF_MS[a.tf]) * TF_MS[a.tf];
  const fromMs = toMs - DAYS[a.tf] * DAY;
  const rules = rulesHash(s);
  const spec: Spec = { tf: a.tf, symbols, exchange: provider.id, fromMs, toMs, split: splitPeriod(fromMs, toMs), settings: s, variants: [] };
  let key = `${a.kind}:${a.tf}:${STRATEGY_VERSION}:${rules}`;
  let hypothesis: string;
  if (a.kind === "ABLATION") {
    spec.variants = COMBOS.map((c) => ({ key: comboKey(c), combo: [...c] }));
    key += `:${Math.floor(now / DAY / s.research.cooldownDays)}`;
    hypothesis = `Some combination of ${PARTS.length} parts on ${a.tf} earns more than it costs, and more than the running rules.`;
  } else if (a.kind === "OPTIMIZE") {
    const tried = await triedPoints(a.tf, rules);
    const seed = 7 + tried.size;
    spec.variants = coarse(s, COARSE + tried.size, seed).filter((p) => !tried.has(pointKey(p))).slice(0, COARSE).map((p) => ({ key: pointKey(p), point: p }));
    if (!spec.variants.length) return { id: null, reason: "Every point of the search has been tried on these rules." };
    key += `:${hash(spec.variants.map((v) => v.key))}`;
    hypothesis = `Values near the running ones exist that raise the average result on ${a.tf} and hold on data that did not choose them.`;
  } else {
    if (!a.variant) return { id: null, reason: "A shadow test needs a variant." };
    spec.variants = [a.variant];
    spec.chosen = a.variant;
    spec.sinceMs = toMs;
    spec.source = a.source;
    key += `:${a.variant.key}`;
    hypothesis = `${a.variant.key} does better than the running rules on ${a.tf} candles that did not exist when it was chosen.`;
  }
  const [made] = await db.insert(researchExperiments).values({
    hypothesisKey: key, kind: a.kind, hypothesis, phase: a.kind === "SHADOW" ? "DAY1" : "SEARCH", priority: a.by === "USER" ? 1 : a.kind === "SHADOW" ? 2 : 5, strategyVersion: s.strategyVersion, spec,
    unitsTotal: symbols.length, requestedBy: a.by, nextAt: a.kind === "SHADOW" ? new Date(now + DAY) : null,
    ...(a.kind === "SHADOW" ? { verdict: "WATCHING" } : {}),
  }).onConflictDoNothing().returning({ id: researchExperiments.id });
  if (!made) return { id: null, reason: "This question has been asked before, and its result is kept." };
  emit("RESEARCH_QUEUED", String(made.id), `${a.kind} ${a.tf}`, { hypothesis, by: a.by });
  return { id: made.id, reason: null };
}

/** Points already judged on these rules. A failed one is not tried again. */
async function triedPoints(tf: Timeframe, rules: string): Promise<Set<string>> {
  const rows = await db.select({ spec: researchExperiments.spec }).from(researchExperiments).where(and(eq(researchExperiments.kind, "OPTIMIZE"), sql`${researchExperiments.hypothesisKey} like ${`OPTIMIZE:${tf}:${STRATEGY_VERSION}:${rules}:%`}`));
  return new Set(rows.flatMap(({ spec }) => [...(spec as Spec).variants, ...((spec as Spec).fine ?? [])].map((v) => v.key)));
}

/** The next question worth asking, when nothing is open. Each kind rests for the cooldown on each timeframe. */
export async function plan(s: AppSettings, now = Date.now()): Promise<number | null> {
  const open = await db.select({ id: researchExperiments.id }).from(researchExperiments).where(and(inArray(researchExperiments.status, ["QUEUED", "RUNNING", "PAUSED"]), sql`${researchExperiments.kind} <> 'SHADOW'`)).limit(1);
  if (open.length) return null;
  const since = new Date(now - s.research.cooldownDays * DAY);
  const recent = await db.select({ kind: researchExperiments.kind, tf: sql<string>`${researchExperiments.spec} ->> 'tf'` }).from(researchExperiments).where(gte(researchExperiments.createdAt, since));
  const researchTimeframes = [
    ...s.signalTimeframes.filter(isActiveSignalTimeframe),
    ...(s.research.allowM15 ? ["15m" as const] : []),
  ];
  for (const kind of ["ABLATION", "OPTIMIZE"] as const) {
    for (const tf of researchTimeframes) {
      if (recent.some((r) => r.kind === kind && r.tf === tf)) continue;
      // M15 is included only by the explicit research opt-in, never by the production scan list.
      const effective = await getEffectiveSettings(tf, { research: tf === "15m" });
      const { id } = await enqueue({ kind, tf, by: "SYSTEM", settings: { ...effective, research: s.research }, now, research: tf === "15m" });
      if (id) return id;
    }
  }
  return null;
}

/* ------------------------------ one piece of work ------------------------------ */

type Packed = Array<number | null>;
const REGIME_AT = new Map(REGIMES.map((r, i) => [r, i]));
export const pack = (t: T): Packed => [t.long ? 1 : 0, t.at, t.exit, Number(t.r.toFixed(4)), Number(t.risk.toFixed(4)), t.hold, REGIME_AT.get(t.regime) as number, t.score ?? null];
export const unpack = (symbol: string, p: Packed): T => ({ symbol, long: p[0] === 1, at: p[1] as number, exit: p[2] as number, r: p[3] as number, risk: p[4] as number, hold: p[5] as number, regime: REGIMES[p[6] as number], ...(p[7] === null ? {} : { score: p[7] }) });

type Unit = { runs: Array<[string, Packed[]]>; chance?: ChanceDraws | null; candles: number };
/** Lets everything else on the server go first for as long as the last step took, several times over. */
export type Rest = (tookMs: number) => Promise<void>;

async function walk<R>(work: Generator<void, R>, rest: Rest): Promise<R> {
  for (;;) {
    const started = performance.now();
    const step = work.next();
    if (step.done) return step.value;
    await rest(performance.now() - started);
  }
}

type Series = Pick<Bench, "series" | "regimes">;
const indicatorKey = (s: AppSettings) => JSON.stringify([s.smc, s.vuManChu, s.macd, s.asi, s.emaPeriod, s.atrPeriod]);

/** Trades of the wanted variants on one pair. `endMs` keeps the final part out of sight until one candidate is chosen. */
export async function runUnit(symbol: string, spec: Spec, variants: Variant[], load: (tf: Timeframe) => Promise<Candle[]>, endMs: number, fromMs: number, rest: Rest, luck?: { variant: Variant; fromMs: number }): Promise<Unit> {
  const { tf, settings: s } = spec;
  const cut = (l: Candle[]) => l.filter((c) => c.closeTimeMs < endMs);
  const [own, ...higher] = await Promise.all([load(tf), ...HTF_CONTEXT[tf].map(load)]);
  const candles = cut(own);
  if (candles.length < s.confluence.emaWarmupBars + 50) return { runs: [], candles: candles.length };
  const htf = Object.fromEntries(HTF_CONTEXT[tf].map((t, i) => [t, cut(higher[i])]));
  const bench = await walk(prepareInSteps(symbol, tf, candles, htf, s), rest);
  // Points that leave the indicators alone read the same series.
  let last: { key: string; ready: Series } = { key: indicatorKey(s), ready: bench };
  const readyFor = async (q: AppSettings): Promise<Series> => {
    const key = indicatorKey(q);
    if (key === indicatorKey(s)) return bench;
    if (last.key !== key) {
      const series = await walk(seriesInSteps(candles, q), rest);
      last = { key, ready: { series, regimes: bench.regimes } };
    }
    return last.ready;
  };
  const run = async (v: Variant, from: number, shifts?: number[]) => {
    const q = v.point ? applyPoint(s, v.point) : s;
    const ready = v.combo ? bench : await readyFor(q);
    const started = performance.now();
    const out = v.combo ? runCombo(bench, v.combo, q, from, shifts) : runRules(symbol, tf, candles, htf, q, from, shifts, ready);
    await rest(performance.now() - started);
    return out;
  };
  const runs: Unit["runs"] = [[BASE, (await run({ key: BASE }, fromMs)).trades.map(pack)]];
  for (const v of variants) runs.push([v.key, (await run(v, fromMs)).trades.map(pack)]);
  const chance = luck ? (await run(luck.variant, luck.fromMs, SHIFTS)).chance : undefined;
  return { runs, candles: candles.length, ...(luck ? { chance } : {}) };
}

/** A variant that cannot be read back is refused, so a damaged row cannot run something else. */
function readVariants(list: Variant[]): Variant[] {
  for (const v of list) {
    const wrong = v.point ? pointProblem(v.point) : v.combo ? (v.combo.every((p) => PARTS.includes(p)) ? null : "Unknown part") : "A variant needs a combination or a point";
    if (wrong) throw new Error(wrong);
  }
  return list;
}

/* ------------------------------ from pieces to a verdict ------------------------------ */

async function gather(id: number, phases: string[]): Promise<{ runs: Map<string, T[]>; chance: ChanceDraws | null; pairs: number; candles: number }> {
  const units = await db.select().from(researchUnits).where(and(eq(researchUnits.experimentId, id), inArray(researchUnits.phase, phases)));
  const runs = new Map<string, T[]>();
  const draws: Array<ChanceDraws | null> = [];
  let candles = 0;
  const seen = new Set<string>();
  for (const u of units) {
    const data = u.data as Unit;
    if (data.chance) draws.push(data.chance);
    candles += data.candles;
    for (const [key, list] of data.runs) {
      // The running rules are measured in every phase and must count once.
      const once = `${key}|${u.symbol}`;
      if (seen.has(once)) continue;
      seen.add(once);
      runs.set(key, [...(runs.get(key) ?? []), ...list.map((p) => unpack(u.symbol, p))]);
    }
  }
  return { runs, chance: mergeDraws(draws), pairs: new Set(units.filter((u) => (u.data as Unit).runs.length).map((u) => u.symbol)).size, candles };
}



/** How the running rules did on the part that may be looked at. The signal list shows it beside each signal. */
function runningOf(list: T[], cost: number) {
  const m = metrics(list, cost);
  return { trades: m.trades, expectancy: m.trades ? m.expectancy : null, low: believe(list)?.low ?? null };
}

/** Moves an experiment on when every pair of its phase is done. */
async function nextPhase(e: Experiment, now: number): Promise<Partial<typeof researchExperiments.$inferInsert>> {
  const spec = e.spec as Spec;
  const cost = roundTripCostPct(spec.settings);
  if (e.kind === "SHADOW") return shadowDay(e, spec, cost, now);
  if (e.phase === "FINAL") {
    const search = await gather(e.id, ["SEARCH", "FINE"]);
    const last = await gather(e.id, ["FINAL"]);
    const chosen = spec.chosen as Variant;
    const verdict = judge({
      trades: last.runs.get(chosen.key) ?? [], baseline: last.runs.get(BASE) ?? [], split: spec.split, costPct: cost, looks: search.runs.size - 1, chance: last.chance,
      neighbours: (spec.neighbours ?? []).map((n) => last.runs.get(n.key) ?? []),
    });
    return { status: "DONE", verdict: verdict.verdict, finishedAt: new Date(now), result: { ...(e.result as object), judgement: verdict } };
  }
  const { runs, pairs, candles } = await gather(e.id, ["SEARCH", "FINE"]);
  const ranked = rank(runs, spec.split, cost);
  const own = ranked.filter((r) => r.key !== BASE);
  if (e.kind === "OPTIMIZE" && e.phase === "SEARCH") {
    const known = new Set(spec.variants.map((v) => v.key));
    const best = own.filter((r) => Number.isFinite(r.strength)).slice(0, 3).map((r) => spec.variants.find((v) => v.key === r.key)?.point as Point);
    const fine = [...new Map(best.flatMap((p) => around(p, spec.settings)).map((p) => [pointKey(p), p])).entries()].filter(([k]) => !known.has(k)).slice(0, COARSE).map(([key, point]) => ({ key, point }));
    if (fine.length) return { phase: "FINE", spec: { ...spec, fine }, unitsDone: 0, unitsTotal: spec.symbols.length };
  }
  const choice = choose(own);
  const result = {
    running: runningOf(runs.get(BASE) ?? [], cost),
    choice, pairs, candles, exchange: spec.exchange,
    ranked: ranked.map((r) => ({ key: r.key, strength: Number.isFinite(r.strength) ? r.strength : null, train: r.train, validation: r.validation })),
    regimes: regimeProfiles(runs, BASE, spec.split, cost),
  };
  if (!choice.key) {
    const few = own.every((r) => r.strength === -Infinity) || (own[0].train.expectancy > 0 && own[0].validation.trades < 40);
    return { status: "DONE", verdict: few ? "INSUFFICIENT" : "REJECTED", finishedAt: new Date(now), result: { ...result, finalPart: "Not opened: no candidate earned a look at it" } };
  }
  const chosen = [...spec.variants, ...(spec.fine ?? [])].find((v) => v.key === choice.key) as Variant;
  const neighbours = chosen.point ? around(chosen.point, spec.settings).slice(0, 8).map((point) => ({ key: pointKey(point), point })) : [];
  return { phase: "FINAL", spec: { ...spec, chosen, neighbours }, result, unitsDone: 0, unitsTotal: spec.symbols.length };
}

/** One more day of a shadow test. It only compares; the operator decides. */
async function shadowDay(e: Experiment, spec: Spec, cost: number, now: number): Promise<Partial<typeof researchExperiments.$inferInsert>> {
  const { runs } = await gather(e.id, [e.phase]);
  const [mine, base] = [runs.get((spec.chosen as Variant).key) ?? [], runs.get(BASE) ?? []];
  const days = Math.round((now - (spec.sinceMs as number)) / DAY);
  const [m, b] = [metrics(mine, cost), metrics(base, cost)];
  const ahead = beats(mine, base);
  const regimes = [...new Set([...mine, ...base].map((t) => t.regime))].map((regime) => {
    const of = (l: T[]) => { const x = metrics(l.filter((t) => t.regime === regime), cost); return { trades: x.trades, expectancy: x.expectancy }; };
    return { regime, candidate: of(mine), running: of(base) };
  });
  const before = (e.result as { days?: unknown[] } | null)?.days ?? [];
  const result = { candidate: m, running: b, ahead, regimes, sinceMs: spec.sinceMs, days: [...before, { at: now, trades: m.trades, expectancy: m.expectancy, running: b.expectancy }].slice(-SHADOW.maxDays) };
  const enough = days >= SHADOW.minDays && m.trades >= SHADOW.minTrades;
  if (enough && m.expectancy > 0 && (ahead ?? 0) >= 0.9) return { status: "DONE", verdict: "CANDIDATE", finishedAt: new Date(now), result };
  if (days >= SHADOW.maxDays) return { status: "DONE", verdict: enough ? "REJECTED" : "INSUFFICIENT", finishedAt: new Date(now), result };
  const day = Number(e.phase.slice(3)) + 1;
  // A server that slept for days goes on with today, not with every day it missed.
  return { status: "QUEUED", phase: `DAY${day}`, unitsDone: 0, nextAt: new Date(now + DAY), result, verdict: "WATCHING" };
}

/* ------------------------------ the loop ------------------------------ */

type Clock = { lastUnitAt: number; busy: boolean; day: number; units: number; plannedAt: number };
const g = globalThis as typeof globalThis & { __research?: Clock };
const clock: Clock = (g.__research ??= { lastUnitAt: 0, busy: false, day: 0, units: 0, plannedAt: 0 });

/** Why research does not run now, or null when it may. */
export function holdReason(s: AppSettings, live: { scanning: boolean; nextScanAt: number | null }, now = Date.now()): string | null {
  if (!s.research.enabled) return "Research is turned off";
  if (serverLoad().overloaded) return "The server is busy";
  if (live.scanning) return "A scan is running";
  if (live.nextScanAt !== null && live.nextScanAt - now < 15_000) return "A scan is about to start";
  if (clock.busy) return "A piece of research is running";
  if (now - clock.lastUnitAt < s.research.unitSeconds * 1000) return "Resting between two pieces";
  if (clock.day === Math.floor(now / DAY) && clock.units >= s.research.unitsPerDay) return "Today's budget is used up";
  return null;
}

/** Takes the most urgent experiment that may run. The lease is what stops two processes from doing the same work. */
async function claim(now: number): Promise<Experiment | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(researchExperiments)
      .where(and(inArray(researchExperiments.status, ["QUEUED", "RUNNING"]), or(isNull(researchExperiments.lockedUntil), lt(researchExperiments.lockedUntil, new Date(now))), or(isNull(researchExperiments.nextAt), lt(researchExperiments.nextAt, new Date(now)))))
      .orderBy(asc(researchExperiments.priority), asc(researchExperiments.id)).limit(1).for("update", { skipLocked: true });
    if (!row) return null;
    const [mine] = await tx.update(researchExperiments).set({ status: "RUNNING", lockedUntil: new Date(now + LEASE_MS), startedAt: row.startedAt ?? new Date(now) }).where(eq(researchExperiments.id, row.id)).returning();
    return mine;
  });
}

/** Loads only what the piece needs, from the exchange the experiment began with. */
function loader(symbol: string, spec: Spec, fromMs: number, toMs: number): (tf: Timeframe) => Promise<Candle[]> {
  return async (tf) => {
    const provider = await getProvider();
    if (provider.id !== spec.exchange) throw new WrongExchange(`This experiment uses candles of ${spec.exchange}, and ${provider.id} is active`);
    return getHistoricalCandles(symbol, tf, Math.ceil((toMs - fromMs) / TF_MS[tf]) + spec.settings.confluence.emaWarmupBars + 40, toMs);
  };
}
class WrongExchange extends Error {}

/** Does one piece of work, or nothing. Safe to call at any time, from any number of processes. */
export async function step(o: { now?: number; rest?: Rest; load?: (symbol: string, tf: Timeframe) => Promise<Candle[]> } = {}): Promise<{ id: number; did: string } | null> {
  const now = o.now ?? Date.now();
  const e = await claim(now);
  if (!e) return null;
  const spec = e.spec as Spec;
  const rest: Rest = o.rest ?? (async (ms) => { await new Promise((r) => setTimeout(r, Math.min(5_000, ms * (100 / spec.settings.research.dutyPct - 1)))); });
  // Nobody may have paused or cancelled it in the meantime.
  const save = (set: Partial<typeof researchExperiments.$inferInsert>) => db.update(researchExperiments).set({ lockedUntil: null, ...set }).where(and(eq(researchExperiments.id, e.id), eq(researchExperiments.status, "RUNNING"))).returning({ id: researchExperiments.id });
  try {
    const done = new Set((await db.select({ symbol: researchUnits.symbol }).from(researchUnits).where(and(eq(researchUnits.experimentId, e.id), eq(researchUnits.phase, e.phase)))).map((r) => r.symbol));
    const symbol = spec.symbols.find((x) => !done.has(x));
    if (symbol) {
      const started = Date.now();
      const final = e.phase === "FINAL";
      const shadow = e.kind === "SHADOW";
      const variants = readVariants(shadow || final ? [spec.chosen as Variant, ...(spec.neighbours ?? [])] : e.phase === "FINE" ? (spec.fine as Variant[]) : spec.variants);
      const toMs = shadow ? Math.floor(now / TF_MS[spec.tf]) * TF_MS[spec.tf] : spec.toMs;
      const fromMs = shadow ? (spec.sinceMs as number) : spec.fromMs;
      // The search never loads a candle of the final part.
      const endMs = shadow || final ? toMs : spec.split.final.fromMs;
      const load = o.load ? (tf: Timeframe) => (o.load as (symbol: string, tf: Timeframe) => Promise<Candle[]>)(symbol, tf) : loader(symbol, spec, fromMs, endMs);
      const role = e.kind === "ABLATION" ? "RESEARCHER" : e.kind === "OPTIMIZE" && !final ? "EVOLUTION" : "VALIDATOR";
      const unit = await track(role, `${e.kind.toLowerCase()} on ${symbol} ${spec.tf}`, () => runUnit(symbol, spec, variants, load, endMs, fromMs, rest, final ? { variant: spec.chosen as Variant, fromMs: spec.split.final.fromMs } : undefined));
      await db.insert(researchUnits).values({ experimentId: e.id, phase: e.phase, symbol, data: unit, durationMs: Date.now() - started }).onConflictDoNothing();
      done.add(symbol);
      await save({ unitsDone: done.size, unitsTotal: spec.symbols.length, attempts: 0, error: null, nextAt: null });
      if (done.size < spec.symbols.length) return { id: e.id, did: `${e.phase} ${symbol}` };
    }
    // Every pair of the phase is there. The row may have been saved without the lease, which is taken again here.
    const [held] = await db.update(researchExperiments).set({ lockedUntil: new Date(Date.now() + LEASE_MS) }).where(and(eq(researchExperiments.id, e.id), eq(researchExperiments.status, "RUNNING"))).returning();
    if (!held) return { id: e.id, did: "stopped" };
    const set = await track("VALIDATOR", `judging ${e.kind.toLowerCase()} ${e.id}`, () => nextPhase(held, now));
    const [saved] = await save(set);
    if (saved && set.status === "DONE") await ended(held, set.verdict as string);
    return { id: e.id, did: set.status === "DONE" ? `verdict ${set.verdict}` : `phase ${set.phase}` };
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    // Another exchange is not a fault of the experiment; it waits until its own is back.
    const waits = err instanceof WrongExchange;
    const attempts = waits ? e.attempts : e.attempts + 1;
    const failed = attempts >= MAX_ATTEMPTS;
    log("warn", "research-step-failed", { id: e.id, attempts, error: message });
    await save({ status: failed ? "FAILED" : "QUEUED", attempts, error: message, nextAt: failed ? null : new Date(now + (waits ? 60 : 2 ** attempts * 5) * 60_000), ...(failed ? { finishedAt: new Date(now) } : {}) });
    if (failed) await tell("RESEARCH_FAILED", e.id, "A research job stopped", `${e.kind} ${spec.tf} failed ${MAX_ATTEMPTS} times: ${message}. It can be tried again from the Intelligence page.`);
    return { id: e.id, did: `error: ${message}` };
  }
}

async function tell(type: "RESEARCH_FAILED" | "RESEARCH_CANDIDATE", id: number, title: string, message: string): Promise<void> {
  const { createAlert } = await import("@/lib/engine/alerts");
  await createAlert({ type, title, message, symbol: `research-${id}`, severity: type === "RESEARCH_FAILED" ? "warning" : "success" }).catch((err) => log("error", "alert-failed", { error: (err as Error).message }));
}

/** A candidate starts a shadow test, and a proposal when a version may carry its values. Neither changes what is running. */
async function ended(e: Experiment, verdict: string): Promise<void> {
  const spec = e.spec as Spec;
  emit("RESEARCH_ENDED", `${e.id}:${e.phase}`, `${e.kind} ${spec.tf}`, { id: e.id, verdict });
  if (verdict !== "CANDIDATE") return;
  if (e.kind !== "SHADOW") await enqueue({ kind: "SHADOW", tf: spec.tf, by: "SYSTEM", variant: spec.chosen as Variant, source: e.id, settings: spec.settings, research: spec.tf === "15m" });
  const proposed = e.kind === "SHADOW" ? null : await proposeCandidate(e).catch((err) => { log("warn", "research-proposal", { id: e.id, error: (err as Error).message }); return null; });
  await tell("RESEARCH_CANDIDATE", e.id, e.kind === "SHADOW" ? "A shadow test needs your decision" : "Research found a candidate", `${spec.chosen?.key} on ${spec.tf} passed every check of experiment ${e.id}.${proposed ? ` It is proposed as ${proposed}.` : ""} Nothing changes until you approve it.`);
}

async function proposeCandidate(e: Experiment): Promise<string | null> {
  const spec = e.spec as Spec;
  const point = spec.chosen?.point;
  const params = point ? asVersionParams(point) : null;
  if (!point || !params) return null;
  const [{ propose }, { activeVersion }] = await Promise.all([import("@/lib/learning/review"), import("@/lib/learning/versions")]);
  const running = await activeVersion();
  // The question was about other rules than the ones running now, so the answer does not apply to them.
  if (running.id !== e.strategyVersion) return null;
  const changes = describePoint(point, spec.settings);
  return propose({
    source: "AGENT", params: { ...running.params, ...params }, hypothesis: e.hypothesis, evidence: { experiment: e.id }, ruleChange: changes.map(({ label, from, to }) => ({ label, from, to })),
    affected: [...new Set(changes.map((c) => c.group))].join(", "), benefit: "Passed every check of the research, including the part of the history nothing was chosen on", cost: "History does not repeat; the shadow test decides",
  }, running.id);
}

/** Called every second. Research comes last: it only starts when nothing else needs the server. */
export function tickResearch(s: AppSettings, live: { scanning: boolean; nextScanAt: number | null }, now = Date.now()): void {
  if (holdReason(s, live, now)) return;
  clock.busy = true;
  clock.lastUnitAt = now;
  void (async () => {
    try {
      const did = await step();
      if (did) {
        const day = Math.floor(now / DAY);
        clock.units = clock.day === day ? clock.units + 1 : 1;
        clock.day = day;
        void recordHealth("research", did.did.startsWith("error") ? "DEGRADED" : "OK", did.did.startsWith("error") ? did.did : "Research is making progress");
      } else if (now - clock.plannedAt > 10 * 60_000) {
        clock.plannedAt = now;
        await plan(s, now);
      }
    } catch (err) {
      log("error", "research", { error: (err as Error).message });
    } finally {
      clock.lastUnitAt = Date.now();
      clock.busy = false;
    }
  })();
}
export const researchClock = () => ({ busy: clock.busy, unitsToday: clock.day === Math.floor(Date.now() / DAY) ? clock.units : 0, lastUnitAt: clock.lastUnitAt || null });

/* ------------------------------ the operator's side ------------------------------ */

const MOVES = {
  pause: { from: ["QUEUED", "RUNNING"], set: { status: "PAUSED" } },
  resume: { from: ["PAUSED"], set: { status: "QUEUED", nextAt: null } },
  cancel: { from: ["QUEUED", "RUNNING", "PAUSED"], set: { status: "CANCELLED" } },
  retry: { from: ["FAILED"], set: { status: "QUEUED", attempts: 0, nextAt: null, error: null, finishedAt: null } },
} as const;
export type Move = keyof typeof MOVES;
export const isMove = (v: unknown): v is Move => typeof v === "string" && Object.hasOwn(MOVES, v);

/** A piece that is running when this is called finishes, but its result no longer moves the experiment on. */
export async function moveExperiment(id: number, move: Move): Promise<void> {
  const { from, set } = MOVES[move];
  const [row] = await db.update(researchExperiments).set({ ...set, lockedUntil: null, ...(move === "cancel" ? { finishedAt: new Date() } : {}) }).where(and(eq(researchExperiments.id, id), inArray(researchExperiments.status, [...from]))).returning({ id: researchExperiments.id });
  if (!row) throw new Error(`Experiment ${id} cannot be changed that way now`);
}

/** Watches a variant of a finished experiment on new candles, whatever its verdict was. */
export async function shadowOf(id: number, key: string): Promise<{ id: number | null; reason: string | null }> {
  const [e] = await db.select().from(researchExperiments).where(eq(researchExperiments.id, id));
  if (!e || e.kind === "SHADOW") throw new Error("Choose a finished search");
  const spec = e.spec as Spec;
  const variant = [...spec.variants, ...(spec.fine ?? [])].find((v) => v.key === key);
  if (!variant) throw new Error("That variant is not part of the experiment");
  return enqueue({ kind: "SHADOW", tf: spec.tf, by: "USER", variant, source: id, settings: spec.settings, research: spec.tf === "15m" });
}

export async function experiments(limit = 30) {
  const rows = await db.select({
    id: researchExperiments.id, kind: researchExperiments.kind, hypothesis: researchExperiments.hypothesis, status: researchExperiments.status, phase: researchExperiments.phase, strategyVersion: researchExperiments.strategyVersion,
    tf: sql<string>`${researchExperiments.spec} ->> 'tf'`, pairs: sql<number>`jsonb_array_length(${researchExperiments.spec} -> 'symbols')`, fromMs: sql<number>`(${researchExperiments.spec} ->> 'fromMs')::float8`, toMs: sql<number>`(${researchExperiments.spec} ->> 'toMs')::float8`,
    chosen: sql<string | null>`${researchExperiments.spec} -> 'chosen' ->> 'key'`, unitsDone: researchExperiments.unitsDone, unitsTotal: researchExperiments.unitsTotal, verdict: researchExperiments.verdict, result: researchExperiments.result, error: researchExperiments.error, requestedBy: researchExperiments.requestedBy,
    createdAt: researchExperiments.createdAt, finishedAt: researchExperiments.finishedAt, nextAt: researchExperiments.nextAt,
  }).from(researchExperiments).orderBy(desc(researchExperiments.id)).limit(limit);
  return rows;
}
