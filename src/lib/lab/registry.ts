/**
 * The configurations of the graded signals on this server: which one runs on each timeframe, which ones are watched
 * beside it, and every change there has been.
 *
 * The research job can only add configurations to be watched. Making one run needs the operator, unless the operator
 * has turned automatic promotion on, and needs the same proof either way. Going back never needs proof.
 * Nothing here can place an order: a configuration decides which signals are shown and followed, nothing else.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { signalConfigEvents, signalConfigs } from "@/db/schema";
import { type AppSettings, isSignalTimeframe, SIGNAL_TIMEFRAMES, type SignalTimeframe } from "@/lib/config";
import type { Tx } from "@/lib/engine/lifecycle";
import { log } from "@/lib/health";
import { baselineId, LAB_RULES, type LabConfig, type ShadowRow } from "./report";
import { applyPatch, type Patch, readPatch } from "./space";
import { average, belief, count, cut } from "./tally";

export const CONFIG_STAGES = ["SHADOW", "ACTIVE", "RETIRED", "REJECTED"] as const;
export type ConfigStage = (typeof CONFIG_STAGES)[number];
export type ConfigActor = "LAB" | "SYSTEM" | "USER";
export type ConfigRow = typeof signalConfigs.$inferSelect;
export type Running = Record<SignalTimeframe, { id: string; patch: Patch }>;

const LOCK = sql`select pg_advisory_xact_lock(724002)`;
const TTL_MS = 60_000;
const g = globalThis as typeof globalThis & { __labConfigs?: { at: number; running: Running } | null };
export const forgetConfigs = () => { g.__labConfigs = null; };

async function setStage(tx: Tx, row: ConfigRow, to: ConfigStage, actor: ConfigActor, note: string, more: Partial<ConfigRow> = {}) {
  const now = new Date();
  await tx.update(signalConfigs).set({ stage: to, ...(to === "ACTIVE" ? { activatedAt: now, retiredAt: null } : to === "RETIRED" ? { retiredAt: now } : {}), ...more }).where(eq(signalConfigs.id, row.id));
  await tx.insert(signalConfigEvents).values({ configId: row.id, fromStage: row.stage, toStage: to, actor, note: note.slice(0, 1000) });
}

/** The rules in the code are the first configuration of each timeframe, and the one to fall back on. */
export async function ensureBaselines(): Promise<void> {
  const known = await db.select({ id: signalConfigs.id }).from(signalConfigs).where(inArray(signalConfigs.id, SIGNAL_TIMEFRAMES.map(baselineId)));
  if (known.length === SIGNAL_TIMEFRAMES.length) return;
  await db.transaction(async (tx) => {
    await tx.execute(LOCK);
    for (const tf of SIGNAL_TIMEFRAMES) {
      const [made] = await tx.insert(signalConfigs).values({ id: baselineId(tf), tf, patch: {}, hash: "", rules: LAB_RULES, stage: "ACTIVE", verdict: "BASELINE", reason: "The rules in the code", activatedAt: new Date() }).onConflictDoNothing().returning();
      if (made) await tx.insert(signalConfigEvents).values({ configId: made.id, toStage: "ACTIVE", actor: "SYSTEM", note: "Installed with the application" });
    }
  });
}

/** The configuration of each timeframe that may run now. One that cannot be read, or was measured with older rules, gives way to the rules in the code. */
export async function runningConfigs(): Promise<Running> {
  if (g.__labConfigs && Date.now() - g.__labConfigs.at < TTL_MS) return g.__labConfigs.running;
  await ensureBaselines();
  const rows = await db.select().from(signalConfigs).where(eq(signalConfigs.stage, "ACTIVE")).orderBy(asc(signalConfigs.activatedAt));
  const running = Object.fromEntries(SIGNAL_TIMEFRAMES.map((tf) => [tf, { id: baselineId(tf), patch: {} }])) as Running;
  for (const r of rows) {
    if (!isSignalTimeframe(r.tf)) continue;
    const { patch, error } = readPatch(r.patch);
    if (r.id !== baselineId(r.tf) && (error || r.rules !== LAB_RULES)) {
      log("warn", "lab-config", { id: r.id, error: error ?? `measured with rules ${r.rules}` });
      continue;
    }
    running[r.tf] = { id: r.id, patch };
  }
  g.__labConfigs = { at: Date.now(), running };
  return running;
}

/** The settings the graded signals of a timeframe run with. The strict strategy never sees them. */
export const signalSettings = (s: AppSettings, running: { patch: Patch }): AppSettings => (Object.keys(running.patch).length ? applyPatch(s, running.patch) : s);

/** Adds what the research job found. A configuration that is known already keeps its values, whatever the file says. */
export async function takeIn(configs: LabConfig[]): Promise<{ added: string[]; dropped: string[] }> {
  await ensureBaselines();
  const added: string[] = [], dropped: string[] = [];
  await db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const known = new Map((await tx.select().from(signalConfigs)).map((r) => [r.id, r]));
    for (const c of configs) {
      if (c.status === "BASELINE" || c.rules !== LAB_RULES) continue;
      const row = known.get(c.id);
      if (!row) {
        const stage: ConfigStage = c.status === "SHADOW" ? "SHADOW" : "REJECTED";
        await tx.insert(signalConfigs).values({ id: c.id, tf: c.tf, parentId: c.parent, patch: c.patch, hash: c.hash, rules: c.rules, stage, verdict: c.verdict, reason: c.reason, evidence: c.evidence, runId: c.run, createdAt: new Date(c.createdAt) });
        await tx.insert(signalConfigEvents).values({ configId: c.id, toStage: stage, actor: "LAB", note: c.reason });
        added.push(c.id);
      } else if (c.status !== "SHADOW" && row.stage === "SHADOW") {
        await setStage(tx, row, "REJECTED", "LAB", c.reason);
        dropped.push(c.id);
      }
    }
  });
  return { added, dropped };
}

export type Forward = { days: number; trades: number; average: number | null; running: number | null; ahead: number | null };
/** Two configurations over the same weeks of new candles. Null when one of them is not followed. */
export function compareForward(by: Record<string, ShadowRow>, id: string, runningId: string, sinceMs = 0): Forward | null {
  const [a, b] = [by[id], by[runningId]];
  if (!a || !b) return null;
  const span = { fromMs: Math.max(a.fromMs, b.fromMs, sinceMs), toMs: Math.min(a.toMs, b.toMs) };
  const [x, y] = [cut(a.tally, span), cut(b.tally, span)];
  return { days: Math.max(0, (span.toMs - span.fromMs) / 86_400_000), trades: count(x), average: count(x) ? average(x) : null, running: count(y) ? average(y) : null, ahead: belief(x, y) ?? (Object.keys(x).length >= 4 && count(y) ? share(x, y) : null) };
}
/** With fewer than eight weeks a bootstrap says little; the share of weeks in which one was ahead is the plain answer. */
const share = (x: ShadowRow["tally"], y: ShadowRow["tally"]) => {
  const weeks = Object.keys(x).filter((w) => y[+w]);
  return weeks.length ? weeks.filter((w) => x[+w][1] / x[+w][0] > y[+w][1] / y[+w][0]).length / weeks.length : null;
};

export type Guards = Pick<AppSettings["lab"], "minShadowDays" | "minShadowTrades" | "minAhead">;
/** Why a configuration may not run yet, or null. The same for the operator and for automatic promotion. */
export function promotionProblem(c: Pick<ConfigRow, "stage" | "rules" | "verdict">, f: Forward | null, guard: Guards, actor: ConfigActor): string | null {
  if (c.stage !== "SHADOW") return `Only a configuration that is being watched can be activated; this one is ${c.stage.toLowerCase()}`;
  if (c.rules !== LAB_RULES) return "It was measured with older rules";
  if (c.verdict === "WATCH_ONLY") return "It is followed to collect evidence only; it has not passed a study on sealed data";
  if (c.verdict !== "VALIDATED" && !(c.verdict === "LOSES_LESS" && actor === "USER")) return "Its study did not find it good enough";
  if (!f) return "It has no results on new candles yet";
  if (f.days < guard.minShadowDays) return `Watched for ${Math.floor(f.days)} of ${guard.minShadowDays} days`;
  if (f.trades < guard.minShadowTrades) return `${f.trades} of ${guard.minShadowTrades} trades on new candles`;
  if ((f.ahead ?? 0) < guard.minAhead) return `Ahead of the running one in ${Math.round((f.ahead ?? 0) * 100)}% of weeks on new candles, ${Math.round(guard.minAhead * 100)}% needed`;
  return null;
}

/** Makes a configuration run. The one before it is kept, and is what a rollback goes to. */
export async function activateConfig(id: string, actor: ConfigActor, note: string, guard: Guards, by: Record<string, ShadowRow>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const [row] = await tx.select().from(signalConfigs).where(eq(signalConfigs.id, id));
    if (!row) throw new Error(`There is no configuration ${id}`);
    const old = await tx.select().from(signalConfigs).where(and(eq(signalConfigs.tf, row.tf), eq(signalConfigs.stage, "ACTIVE")));
    const problem = promotionProblem(row, compareForward(by, id, old[0]?.id ?? baselineId(row.tf as SignalTimeframe)), guard, actor);
    if (problem) throw new Error(problem);
    const { error } = readPatch(row.patch);
    if (error) throw new Error(error);
    for (const o of old) await setStage(tx, o, "RETIRED", actor, `Replaced by ${id}`);
    await setStage(tx, row, "ACTIVE", actor, note, { replacedId: old[0]?.id ?? null });
  });
  forgetConfigs();
}

/** Back to the configuration before, or to the rules in the code. Returns the one that runs now. */
export async function rollBack(tf: SignalTimeframe, actor: ConfigActor, note: string): Promise<string> {
  const to = await db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const [now] = await tx.select().from(signalConfigs).where(and(eq(signalConfigs.tf, tf), eq(signalConfigs.stage, "ACTIVE"))).orderBy(desc(signalConfigs.activatedAt));
    if (!now || now.id === baselineId(tf)) throw new Error("The rules in the code are running; there is nothing to go back to");
    const [before] = now.replacedId ? await tx.select().from(signalConfigs).where(eq(signalConfigs.id, now.replacedId)) : [];
    // One that was measured with older rules is not a safe place to go.
    const target = before && (before.id === baselineId(tf) || before.rules === LAB_RULES) ? before : (await tx.select().from(signalConfigs).where(eq(signalConfigs.id, baselineId(tf))))[0];
    await setStage(tx, now, "RETIRED", actor, note);
    await setStage(tx, target, "ACTIVE", actor, `Back from ${now.id}. ${note}`);
    return target.id;
  });
  forgetConfigs();
  return to;
}

export async function rejectConfig(id: string, note: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(LOCK);
    const [row] = await tx.select().from(signalConfigs).where(eq(signalConfigs.id, id));
    if (row?.stage !== "SHADOW") throw new Error("Only a configuration that is being watched can be rejected");
    await setStage(tx, row, "REJECTED", "USER", note);
  });
}

/** Is the running configuration clearly worse than the one before it, on the same candles since it was activated? */
export function rollbackReason(by: Record<string, ShadowRow>, row: Pick<ConfigRow, "id" | "replacedId" | "activatedAt">, guard: Guards): string | null {
  if (!row.replacedId || !row.activatedAt) return null;
  const f = compareForward(by, row.replacedId, row.id, row.activatedAt.getTime());
  if (!f || f.days < guard.minShadowDays || f.trades < guard.minShadowTrades || (f.ahead ?? 0) < 0.9 || f.average === null || f.running === null) return null;
  return `${row.id} made ${f.running.toFixed(3)}R per trade since it was activated, against ${f.average.toFixed(3)}R for ${row.replacedId} on the same candles, which was ahead in ${Math.round((f.ahead ?? 0) * 100)}% of weeks`;
}
