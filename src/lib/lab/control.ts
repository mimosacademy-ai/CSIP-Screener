/** One answer for the control center. Everything in it was stored by a job that ran; nothing is made up for the page. */
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { signalConfigEvents, signalConfigs } from "@/db/schema";
import { type AppSettings, SIGNAL_TIMEFRAMES, type SignalTimeframe } from "@/lib/config";
import { getSettings } from "@/lib/settings";
import { operatorBlock } from "@/lib/operator";
import type { Finding } from "./diagnose";
import { activateConfig, compareForward, type ConfigRow, ensureBaselines, promotionProblem, rejectConfig, rollBack, runningConfigs } from "./registry";
import { FRAME_NAME, type LabConfig, type LabRun, LAB_RULES } from "./report";
import { baseSettings, describe, readPatch } from "./space";
import { summary } from "./tally";
import { labClock, labState, latestLedger, SEED_AT, STATE_URL } from "./sync";
import { roundTripCostPct } from "@/lib/engine/trade";

const DAY = 86_400_000;
const short = (f: Finding) => ({ cause: f.cause, group: f.group, trades: f.trades, share: f.share, average: f.average, rest: f.rest, cost: f.cost, hypothesis: f.hypothesis, tested: f.patch !== null });

/** The name of a configuration with its exclusions counted instead of listed. */
const brief = (key: string) => key.replace(/skip (.+)$/, (_, list: string) => `${list.split(" ").length} exclusion${list.includes(" ") ? "s" : ""}`);

/** The parts of a study that a page shows. The whole of it stays in the database. */
function studyView(r: LabRun) {
  const s = r.result;
  return {
    id: r.id, at: r.at, minutes: r.minutes, pairs: r.pairs, verdict: s.verdict, reason: s.reason, compared: s.compared, origins: s.origins, span: s.span, seal: s.seal, opened: s.sealed !== null,
    candidate: s.candidate && { key: brief(s.candidate.key), origin: s.candidate.origin, reason: brief(s.candidate.reason), changes: s.candidate.changes, skip: s.candidate.patch.skip ?? [], only: s.candidate.patch.only ?? [] },
    before: s.before, sealed: s.sealed && { running: s.sealed.running, candidate: s.sealed.candidate, regimes: s.sealed.regimes }, checks: s.checks, walkForward: s.walkForward,
    folds: s.folds.map((f) => ({ from: f.test.fromMs, to: f.test.toMs, compared: f.compared, chosen: f.chosen ? brief(f.chosen.key) : null, why: f.why, after: f.after, carriesOver: f.carriesOver })),
    families: s.families, suited: s.diagnosis.suited, findings: s.diagnosis.findings.map(short), total: s.diagnosis.total, anatomy: s.diagnosis.anatomy, regimes: s.diagnosis.groups.regime ?? [], strategies: s.diagnosis.groups.strategy ?? [], scores: s.diagnosis.groups.score ?? [],
    runnersUp: s.runnersUp.slice(0, 5).map((x) => ({ key: brief(x.key), origin: x.origin, searched: x.searched, ahead: x.ahead })), calibration: s.calibration, past: s.past ?? null,
  };
}

const configView = (c: ConfigRow) => {
  const { patch, error } = readPatch(c.patch), tf = c.tf as SignalTimeframe;
  return {
    id: c.id, tf, stage: c.stage, verdict: c.verdict, reason: c.reason, createdAt: c.createdAt, activatedAt: c.activatedAt, retiredAt: c.retiredAt, runId: c.runId, replacedId: c.replacedId, readable: !error && c.rules === LAB_RULES,
    patch, changes: describe(patch, baseSettings(tf)), only: patch.only ?? [], skip: patch.skip ?? [], evidence: c.evidence as LabConfig["evidence"],
  };
};

/** Should fewer signals be given here? Said in words, from what was measured. */
export function adviceFor(study: LabRun | undefined, watched: number): { level: "KEEP" | "REDUCE" | "WATCH" | "UNKNOWN"; text: string } {
  if (!study) return { level: "UNKNOWN", text: "No study has been made with the present rules yet." };
  const s = study.result, total = s.diagnosis.total;
  if (watched) return { level: "WATCH", text: `${watched} configuration${watched === 1 ? " is" : "s are"} being watched on new candles. The running one stays until one of them has proved itself.` };
  if (total.high !== null && total.high < 0) return { level: "REDUCE", text: "The running rules lost money after costs over the whole searched history, and no tested change made them profitable on unseen data. Treat these signals as information, not as something to trade." };
  return { level: "KEEP", text: "The running rules neither clearly make nor clearly lose money. No tested change was better on unseen data, so nothing is changed." };
}

export async function control(now = Date.now()) {
  await ensureBaselines();
  const [settings, state, running, configs, events, ledger] = await Promise.all([
    getSettings(), labState(), runningConfigs(), db.select().from(signalConfigs).orderBy(desc(signalConfigs.createdAt)).limit(100), db.select().from(signalConfigEvents).orderBy(desc(signalConfigEvents.id)).limit(30), latestLedger(),
  ]);
  const by = state.shadow?.by ?? {};
  const clock = labClock();
  const age = now - Date.parse(state.updatedAt);
  return {
    at: now, rules: LAB_RULES,
    lab: settings.lab,
    canOperate: operatorBlock(),
    activity: {
      source: STATE_URL, stateAt: state.updatedAt, dataToMs: state.shadow?.dataToMs ?? null, lastDiagnosis: state.shadow?.at ?? null, lastStudy: state.runs.map((r) => r.at).sort().at(-1) ?? null, readAt: clock.readAt, triedAt: clock.triedAt, error: clock.error,
      // The job runs every day. Two missed days mean it has stopped, whatever the settings say.
      state: !settings.lab.enabled ? ("PAUSED" as const) : Date.parse(state.updatedAt) <= Date.parse(SEED_AT) ? ("WAITING" as const) : age > 3 * DAY ? ("STOPPED" as const) : ("RUNNING" as const),
      studies: state.history.length, compared: state.history.reduce((a, h) => a + h.compared, 0), adopted: state.history.filter((h) => h.config).length,
    },
    frames: SIGNAL_TIMEFRAMES.map((tf) => {
      const costPct = roundTripCostPct(baseSettings(tf)), id = running[tf].id;
      const study = state.runs.find((r) => r.tf === tf), pulse = state.pulse.find((p) => p.tf === tf), own = ledger.find((l) => l.tf === tf);
      const mine = configs.filter((c) => c.tf === tf), active = mine.find((c) => c.id === id);
      const watched = mine.filter((c) => c.stage === "SHADOW");
      return {
        tf, name: FRAME_NAME[tf], active: active ? configView(active) : null,
        advice: adviceFor(study, watched.length),
        /** Measured by the job on the newest ninety days of the archive. */
        pulse: pulse ? { fromMs: pulse.fromMs, toMs: pulse.toMs, pairs: pulse.pairs, total: pulse.diagnosis.total, anatomy: pulse.diagnosis.anatomy, findings: pulse.diagnosis.findings.map(short)} : null,
        /** Recorded by this server while it was awake. */
        ledger: own ? { at: own.at, counts: own.counts, all: own.all, settled: own.settled, findings: own.diagnosis.findings.map(short) } : null,
        study: study ? studyView(study) : null,
        watched: watched.map((c) => {
          const f = compareForward(by, c.id, id);
          return { ...configView(c), forward: f, results: by[c.id] ? summary(by[c.id].tally, costPct) : null, problem: promotionProblem(c, f, settings.lab, "USER") };
        }),
        earlier: mine.filter((c) => c.id !== id && c.stage !== "SHADOW").map(configView),
      };
    }),
    history: state.history.slice(-30).reverse(),
    events: events.map((e) => ({ id: e.id, configId: e.configId, from: e.fromStage, to: e.toStage, actor: e.actor, note: e.note, at: e.at })),
  };
}
export type Control = Awaited<ReturnType<typeof control>>;

export type LabAction = { action: "activate" | "reject"; id: string } | { action: "rollback"; tf: SignalTimeframe } | { action: "set"; lab: Partial<AppSettings["lab"]> };
/** What the operator can do. Every one of these is recorded, and none can skip the checks. */
export async function act(a: LabAction, note: string): Promise<string> {
  const s = await getSettings();
  switch (a.action) {
    case "activate": {
      await activateConfig(a.id, "USER", note || "Approved by the operator", s.lab, (await labState()).shadow?.by ?? {});
      return `${a.id} is running.`;
    }
    case "reject":
      await rejectConfig(a.id, note || "Rejected by the operator");
      return `${a.id} is no longer watched.`;
    case "rollback":
      return `${await rollBack(a.tf, "USER", note || "Rolled back by the operator")} is running again.`;
    case "set": {
      const { saveSettings } = await import("@/lib/settings");
      const { sanitizeSettingsPatch } = await import("@/lib/settings-validator");
      const { patch } = sanitizeSettingsPatch({ lab: { ...s.lab, ...a.lab } });
      if (!patch.lab) throw new Error("These settings cannot be read");
      await saveSettings({ lab: patch.lab });
      return "Saved.";
    }
  }
}
