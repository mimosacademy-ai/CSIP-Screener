/** The two jobs of scripts/lab.mts. Everything that decides something is in study.ts; this gives it data and keeps its records. */
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { SIGNAL_TIMEFRAMES, type SignalTimeframe, TF_MS } from "@/lib/config";
import { roundTripCostPct } from "@/lib/engine/trade";
import { archiveCandles, inParallel, monthlyUniverse, monthsBetween, monthStart } from "./archive";
import { diagnose } from "./diagnose";
import { type Job, type JobResult, TAIL_BARS } from "./evaluate";
import { loadPair, type Unit, unitsOf } from "./history";
import { emptyState, FRAME_NAME, LAB_RULES, type LabConfig, type LabState, stateSchema } from "./report";
import { applyPatch, baseSettings, patchHash, patchKey, readPatch } from "./space";
import { type Evaluate, study, type StudyResult } from "./study";
import { belief, count, cut, mergeTally, weekFloor } from "./tally";

const DAY = 86_400_000;
/** Followed at once on each timeframe, beside the rules in the code. */
const MAX_SHADOWS = 6;
/** A shadow is given up only after this long, and only when it is clearly behind. */
export const SHADOW = { minDays: 28, minTrades: 100 } as const;

/** Hands units to the workers and joins what comes back. The order does not matter: results are sums. */
export function pool(children: ChildProcess[]) {
  return async (units: Unit[], job: Job): Promise<JobResult> => {
    const out: JobResult = {};
    for (const p of job.patches) out[patchKey(p)] = { tally: {}, signals: 0, ...(job.detail ? { list: [] } : {}) };
    let next = 0;
    await Promise.all(children.map((child) => new Promise<void>((done, fail) => {
      const give = () => {
        if (next >= units.length) { child.off("message", take); child.off("exit", died); return done(); }
        child.send({ id: next, load: units[next++], job });
      };
      const died = () => fail(new Error("a worker stopped"));
      const take = (m: { result?: JobResult | null; error?: string }) => {
        if (m.error) return fail(new Error(m.error));
        for (const [k, r] of Object.entries(m.result ?? {})) {
          mergeTally(out[k].tally, r.tally);
          out[k].signals += r.signals;
          if (r.list) out[k].list?.push(...r.list);
        }
        give();
      };
      child.on("message", take);
      child.on("exit", died);
      give();
    })));
    for (const r of Object.values(out)) r.list?.sort((a, b) => a.at - b.at || a.symbol.localeCompare(b.symbol));
    return out;
  };
}

/** Last midnight for which the archive has candles. Files of a day appear some hours after it ends. */
async function dataEnd(cache: string): Promise<number> {
  const today = Math.floor(Date.now() / DAY) * DAY;
  const last = (await archiveCandles(cache, "BTCUSDT", "15m", today - 5 * DAY, today)).at(-1);
  if (!last) throw new Error("the archive has no recent candles");
  return Math.floor((last.closeTimeMs + 1) / DAY) * DAY;
}

const say = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);

export async function main(argv: string[], fork: () => ChildProcess[]): Promise<void> {
  const [command] = argv;
  const arg = (name: string, fallback: string) => { const i = argv.indexOf(`--${name}`); return i < 0 ? fallback : argv[i + 1]; };
  if (command !== "study" && command !== "shadow") throw new Error("Say study or shadow");
  const out = arg("out", "lab"), cache = arg("cache", ".lab-cache"), size = Number(arg("pairs", "50"));
  const frames = arg("tf", SIGNAL_TIMEFRAMES.join(",")).split(",").filter((t): t is SignalTimeframe => (SIGNAL_TIMEFRAMES as readonly string[]).includes(t));
  mkdirSync(`${out}/runs`, { recursive: true });
  const file = `${out}/state.json`;
  let state: LabState = existsSync(file) ? stateSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : emptyState(new Date().toISOString());
  // Results of older rules say nothing about the rules in this copy of the code. The files of the runs keep them.
  if (state.rules !== LAB_RULES) state = { ...emptyState(new Date().toISOString()), history: state.history };
  const save = () => {
    state.updatedAt = new Date().toISOString();
    writeFileSync(file, `${JSON.stringify(stateSchema.parse(state))}\n`);
  };
  const children = fork();
  const work = pool(children);
  try {
    const endMs = arg("to", "") ? Date.parse(`${arg("to", "")}T00:00:00Z`) : await dataEnd(cache);
    say(`Candles up to ${new Date(endMs).toISOString().slice(0, 10)}, rules ${LAB_RULES}`);
    if (command === "study") {
      const startMs = monthStart(arg("from", "2023-01")), sealMonths = Number(arg("seal", "6"));
      const months = monthsBetween(startMs, endMs);
      const universe = await monthlyUniverse(cache, months, size);
      // Fetched once, side by side. After this the workers only read from disk.
      await inParallel(unitsOf(cache, universe, endMs), 12, loadPair);
      say("The history is on disk");
      const sealMs = monthStart(months[months.length - sealMonths]);
      for (const tf of frames) {
        const began = Date.now(), id = `${FRAME_NAME[tf]}-${new Date(endMs).toISOString().slice(0, 10)}`;
        const units = unitsOf(cache, universe, endMs), base = baseSettings(tf), costPct = roundTripCostPct(base);
        const evaluate: Evaluate = (patches, span, borders, detail) => work(units.filter((u) => monthStart(u.months[0]) < span.toMs && monthStart(u.months[u.months.length - 1]) + 31 * DAY > span.fromMs), { tf, patches, fromMs: span.fromMs, toMs: span.toMs, borders, detail });
        const lastMs = endMs - TAIL_BARS * TF_MS[tf];
        const looks = state.history.filter((h) => h.tf === tf && h.opened && h.sealToMs > sealMs).length;
        const result = await study({ startMs, sealMs, endMs: lastMs, firstTrainMs: 365 * DAY, foldMs: 182 * DAY, random: Number(arg("random", "60")), refine: 10, seed: Math.floor(endMs / DAY), costPct, base }, evaluate, (t) => say(`${FRAME_NAME[tf]}: ${t}`), looks);
        const minutes = Math.round((Date.now() - began) / 60_000);
        record(state, tf, id, result, { minutes, pairs: new Set(units.map((u) => u.symbol)).size, costPct });
        writeFileSync(`${out}/runs/${id}.json`, `${JSON.stringify({ id, tf, rules: LAB_RULES, universe: Object.fromEntries(Object.entries(universe).map(([m, l]) => [m, l.length])), result })}\n`);
        save();
        say(`${FRAME_NAME[tf]}: ${result.verdict}. ${result.reason} (${minutes} minutes)`);
      }
    }
    await follow(state, work, cache, size, endMs);
    save();
  } finally {
    for (const c of children) { c.removeAllListeners(); c.kill(); }
  }
}

/** Numbers one more configuration when a study found one worth following, and never forgets a study. */
export function record(state: LabState, tf: SignalTimeframe, id: string, result: StudyResult, about: { minutes: number; pairs: number; costPct: number }) {
  const at = new Date().toISOString();
  let config: string | null = null;
  const c = result.candidate;
  if (c && result.sealed && (result.verdict === "VALIDATED" || result.verdict === "LOSES_LESS")) {
    const known = state.configs.find((x) => x.tf === tf && x.hash === patchHash(c.patch));
    if (known) config = known.id;
    else {
      const n = Math.max(0, ...state.configs.filter((x) => x.tf === tf).map((x) => Number(x.id.split(".")[1])));
      config = `${FRAME_NAME[tf]}.${n + 1}`;
      state.configs.push({
        id: config, tf, parent: `${FRAME_NAME[tf]}.0`, patch: readPatch(c.patch).patch, hash: patchHash(c.patch), rules: LAB_RULES, status: "SHADOW", verdict: result.verdict, reason: `${c.reason}. ${result.reason}`.slice(0, 1000), createdAt: at, run: id,
        evidence: { before: result.before.candidate, sealed: result.sealed.candidate, sealedRunning: result.sealed.running, walkForward: result.walkForward.learned, checks: result.checks },
      });
      // Only the newest few are followed. The oldest makes room; what it did stays in the record.
      const shadows = state.configs.filter((x) => x.tf === tf && x.status === "SHADOW");
      for (const old of shadows.slice(0, Math.max(0, shadows.length - MAX_SHADOWS))) Object.assign(old, { status: "RETIRED", reason: `${old.reason} Made room for a newer one.`.slice(0, 1000) });
    }
  }
  state.runs = [...state.runs.filter((r) => r.tf !== tf), { id, tf, at, ...about, rules: LAB_RULES, verdict: result.verdict, result }];
  state.history.push({ id, tf, at, compared: result.compared, verdict: result.verdict, reason: result.reason.slice(0, 1000), config, sealFromMs: result.seal.fromMs, sealToMs: result.seal.toMs, opened: result.sealed !== null });
}

/** Every followed configuration on the same new candles, and a fresh diagnosis of the rules in the code. */
async function follow(state: LabState, work: ReturnType<typeof pool>, cache: string, size: number, endMs: number) {
  const PULSE = 90 * DAY;
  const by: NonNullable<LabState["shadow"]>["by"] = {};
  state.pulse = [];
  for (const tf of SIGNAL_TIMEFRAMES) {
    const followed = state.configs.filter((c) => c.tf === tf && (c.status === "BASELINE" || c.status === "SHADOW"));
    const tail = Math.max(...followed.map((c) => { const o = applyPatch(baseSettings(tf), c.patch).opportunities; return o.maxHoldBars + o.validityCandles + 1; })) * TF_MS[tf];
    const toMs = endMs - tail;
    // Half a year back at most. Whole weeks, so that two configurations are compared week by week.
    const since = (c: LabConfig) => Math.max(weekFloor(endMs - 182 * DAY), weekFloor(Date.parse(c.createdAt)));
    const fromMs = Math.min(toMs - PULSE, ...followed.filter((c) => c.status === "SHADOW").map(since));
    const universe = await monthlyUniverse(cache, monthsBetween(fromMs, endMs), size);
    const units = unitsOf(cache, universe, endMs);
    const got = await work(units, { tf, patches: followed.map((c) => c.patch), fromMs, toMs, borders: [], detail: true });
    const costPct = roundTripCostPct(baseSettings(tf));
    for (const c of followed) {
      const r = got[patchKey(c.patch)];
      const start = c.status === "BASELINE" ? fromMs : since(c);
      by[c.id] = { tf, fromMs: start, toMs, tally: cut(r.tally, { fromMs: start, toMs }), signals: (r.list ?? []).filter((o) => o.at >= start).length };
    }
    state.pulse.push({ tf, fromMs: toMs - PULSE, toMs, pairs: new Set(units.map((u) => u.symbol)).size, diagnosis: diagnose((got.unchanged.list ?? []).filter((o) => o.at >= toMs - PULSE), costPct, baseSettings(tf).opportunities.tpR[0]) });
    for (const c of followed.filter((x) => x.status === "SHADOW")) {
      const own = by[c.id].tally, base = cut(got.unchanged.tally, { fromMs: by[c.id].fromMs, toMs });
      const behind = belief(base, own);
      if (toMs - by[c.id].fromMs >= SHADOW.minDays * DAY && count(own) >= SHADOW.minTrades && behind !== null && behind >= 0.95) Object.assign(c, { status: "DROPPED", reason: `${c.reason} On new candles it did worse than the running rules.`.slice(0, 1000) });
    }
    say(`${FRAME_NAME[tf]}: followed ${followed.length} on candles up to ${new Date(toMs).toISOString().slice(0, 16)}`);
  }
  state.shadow = { at: new Date().toISOString(), dataToMs: endMs, by };
}
