/**
 * Strategy versions. A version is the rules in the code plus a few whitelisted
 * parameters. It moves one stage at a time; tests move it up to PAPER_VALIDATED, and
 * only the operator can approve, activate or roll back.
 */
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { strategyEvents, strategyVersions } from "@/db/schema";
import { type AppSettings, STRATEGY_VERSION } from "@/lib/config";
import type { Tx } from "@/lib/engine/lifecycle";
import { forwardGateProblem, loadForwardGateEvidence } from "./forwardGate";

export type TunableKey =
  | "minScore" | "minRiskReward" | "slAtrBuffer" | "trailAtr" | "entryToleranceAtr" | "entryExpiryCandles" | "maxStopAtrMultiple" | "maxHoldBars"
  | "smcWindowBars" | "vmcWindowBars" | "minConfirmations";
export type Params = Partial<Record<TunableKey, number>>;

/** The only parameters a version may change, with their limits and one step for the sensitivity test. */
export const TUNABLE: Record<TunableKey, { label: string; affected: string; min: number; max: number; step: number }> = {
  minScore: { label: "Minimum score", affected: "Score", min: 50, max: 95, step: 5 },
  minRiskReward: { label: "Minimum reward to risk", affected: "Risk", min: 1.5, max: 5, step: 0.25 },
  slAtrBuffer: { label: "Stop room in ATR", affected: "ATR, Ultimate SMC", min: 0.1, max: 2, step: 0.25 },
  trailAtr: { label: "Trailing stop in ATR", affected: "ATR", min: 1, max: 8, step: 0.5 },
  entryToleranceAtr: { label: "Entry zone in ATR", affected: "ATR", min: 0.05, max: 1, step: 0.05 },
  entryExpiryCandles: { label: "Entry window in candles", affected: "Entry", min: 1, max: 20, step: 1 },
  maxStopAtrMultiple: { label: "Widest stop in ATR", affected: "ATR, Ultimate SMC", min: 1, max: 8, step: 0.5 },
  maxHoldBars: { label: "Longest holding time in candles", affected: "Exit", min: 8, max: 300, step: 12 },
  smcWindowBars: { label: "Candles an SMC signal stays valid", affected: "Ultimate SMC", min: 0, max: 10, step: 1 },
  vmcWindowBars: { label: "Candles a Cipher B trigger stays valid", affected: "VuManChu Cipher B", min: 1, max: 30, step: 2 },
  minConfirmations: { label: "Confirmations required", affected: "EMA200, MACD, ASI", min: 1, max: 3, step: 1 },
};
const inConfluence = (k: TunableKey): k is "smcWindowBars" | "vmcWindowBars" | "minConfirmations" => k === "smcWindowBars" || k === "vmcWindowBars" || k === "minConfirmations";

export const readParam = (s: AppSettings, k: TunableKey): number => (inConfluence(k) ? s.confluence[k] : s[k]);

/** Rejects anything that is not a known parameter inside its limits. */
export function checkParams(input: unknown): { params: Params; error: string | null } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { params: {}, error: "Parameters must be an object" };
  const params: Params = {};
  for (const [k, v] of Object.entries(input)) {
    const spec = Object.hasOwn(TUNABLE, k) ? TUNABLE[k as TunableKey] : undefined;
    if (!spec) return { params: {}, error: `${k} cannot be changed by a version` };
    if (typeof v !== "number" || !(v >= spec.min && v <= spec.max)) return { params: {}, error: `${spec.label} must be between ${spec.min} and ${spec.max}` };
    params[k as TunableKey] = v;
  }
  return { params, error: null };
}

/** Settings as this version would run them. Never changes the settings it is given. */
export function withVersion(s: AppSettings, id: string, params: Params): AppSettings {
  const out: AppSettings = { ...s, confluence: { ...s.confluence }, strategyVersion: id };
  for (const [k, v] of Object.entries(params) as Array<[TunableKey, number]>) {
    if (inConfluence(k)) out.confluence[k] = v;
    else out[k] = v;
  }
  return out;
}

export const STAGES = ["RESEARCH", "PROPOSED", "BACKTESTED", "PAPER_VALIDATED", "APPROVED", "ACTIVE", "RETIRED", "REJECTED"] as const;
export type Stage = (typeof STAGES)[number];
export type Actor = "SYSTEM" | "USER";

const MOVES: Record<Stage, readonly Stage[]> = {
  RESEARCH: ["PROPOSED", "REJECTED"],
  PROPOSED: ["BACKTESTED", "REJECTED"],
  BACKTESTED: ["PAPER_VALIDATED", "REJECTED"],
  PAPER_VALIDATED: ["APPROVED", "REJECTED"],
  APPROVED: ["ACTIVE", "REJECTED"],
  ACTIVE: ["RETIRED"],
  // Only by a rollback: this version was active before.
  RETIRED: ["ACTIVE"],
  REJECTED: [],
};
const USER_ONLY: readonly Stage[] = ["APPROVED", "ACTIVE"];

/** Null when the move is allowed, otherwise the reason it is not. */
export function moveProblem(from: Stage, to: Stage, actor: Actor): string | null {
  if (!MOVES[from].includes(to)) return `A version cannot go from ${from} to ${to}`;
  if (USER_ONLY.includes(to) && actor !== "USER") return `Only the operator can set a version to ${to}`;
  return null;
}

export type VersionRow = typeof strategyVersions.$inferSelect;
const g = globalThis as typeof globalThis & { __activeVersion?: { id: string; params: Params; at: number } | null };

async function setStage(tx: Tx, id: string, to: Stage, actor: Actor, note: string): Promise<VersionRow> {
  const [row] = await tx.select().from(strategyVersions).where(eq(strategyVersions.id, id)).for("update");
  if (!row) throw new Error(`Unknown version ${id}`);
  const problem = moveProblem(row.stage as Stage, to, actor);
  if (problem) throw new Error(problem);
  if (to === "PAPER_VALIDATED" || to === "APPROVED") {
    // Recheck at every transition. Replay is never treated as paper evidence.
    const evidence = await loadForwardGateEvidence(id, undefined, Date.now(), tx);
    const gateProblem = forwardGateProblem(evidence);
    if (gateProblem) throw new Error(`${id} cannot become ${to}: ${gateProblem}`);
    note = `${note || `Forward paper gate passed: ${evidence.candidate.length} closed post-proposal trades`}`;
  }
  const now = new Date();
  await tx.update(strategyVersions).set({ stage: to, ...(to === "ACTIVE" ? { activatedAt: now, retiredAt: null } : {}), ...(to === "RETIRED" ? { retiredAt: now } : {}) }).where(eq(strategyVersions.id, id));
  await tx.insert(strategyEvents).values({ versionId: id, fromStage: row.stage, toStage: to, actor, note });
  return row;
}

/** Makes sure the rules in this build have a version row. New rules replace whatever ran before the update. */
export async function ensureBaseVersion(): Promise<void> {
  const [known] = await db.select({ id: strategyVersions.id }).from(strategyVersions).where(eq(strategyVersions.id, STRATEGY_VERSION)).limit(1);
  if (known) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
    const [made] = await tx
      .insert(strategyVersions)
      .values({ id: STRATEGY_VERSION, stage: "ACTIVE", params: {}, note: "The rules in the code, without changes", activatedAt: new Date() })
      .onConflictDoNothing()
      .returning();
    if (!made) return;
    const old = await tx.select().from(strategyVersions).where(and(eq(strategyVersions.stage, "ACTIVE"), ne(strategyVersions.id, STRATEGY_VERSION)));
    for (const v of old) await setStage(tx, v.id, "RETIRED", "SYSTEM", `Replaced by an update of the rules to ${STRATEGY_VERSION}`);
    await tx.insert(strategyEvents).values({ versionId: STRATEGY_VERSION, toStage: "ACTIVE", actor: "SYSTEM", note: "Installed with the application" });
  });
}

export async function activeVersion(): Promise<{ id: string; params: Params }> {
  if (g.__activeVersion && Date.now() - g.__activeVersion.at < 60_000) return g.__activeVersion;
  await ensureBaseVersion();
  const [row] = await db.select().from(strategyVersions).where(eq(strategyVersions.stage, "ACTIVE")).orderBy(desc(strategyVersions.activatedAt)).limit(1);
  g.__activeVersion = { id: row?.id ?? STRATEGY_VERSION, params: checkParams(row?.params ?? {}).params, at: Date.now() };
  return g.__activeVersion;
}

export async function promote(id: string, to: Stage, actor: Actor, note: string): Promise<void> {
  if (to === "ACTIVE") return activate(id, actor, note);
  await db.transaction((tx) => setStage(tx, id, to, actor, note));
}

/** Switches the running version. Also the rollback: a RETIRED version may become ACTIVE again. */
async function activate(id: string, actor: Actor, note: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
    const [target] = await tx.select().from(strategyVersions).where(eq(strategyVersions.id, id));
    if (!target) throw new Error(`Unknown version ${id}`);
    const mine = id === STRATEGY_VERSION || id.startsWith(`${STRATEGY_VERSION}.`);
    const problem = mine ? moveProblem(target.stage as Stage, "ACTIVE", actor) : `${id} was tested on older rules and cannot run on ${STRATEGY_VERSION}`;
    if (problem) throw new Error(problem);
    if (target.stage === "APPROVED") {
      // An APPROVED candidate can activate only after the same evidence recheck.
      const evidence = await loadForwardGateEvidence(id, undefined, Date.now(), tx);
      const gateProblem = forwardGateProblem(evidence);
      if (gateProblem) throw new Error(`${id} cannot become ACTIVE: ${gateProblem}`);
    }
    const running = await tx.select().from(strategyVersions).where(eq(strategyVersions.stage, "ACTIVE"));
    for (const v of running) await setStage(tx, v.id, "RETIRED", actor, `Replaced by ${id}`);
    await setStage(tx, id, "ACTIVE", actor, note);
  });
  g.__activeVersion = null;
}

/** A new version below the running one. Version ids count up: v6.1, v6.2 and so on. */
export async function createVersion(tx: Tx, params: Params, parentId: string, actor: Actor, note: string): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
  const rows = await tx.select({ id: strategyVersions.id }).from(strategyVersions);
  const n = Math.max(0, ...rows.map((r) => (r.id.startsWith(`${STRATEGY_VERSION}.`) ? Number(r.id.slice(STRATEGY_VERSION.length + 1)) || 0 : 0)));
  const id = `${STRATEGY_VERSION}.${n + 1}`;
  await tx.insert(strategyVersions).values({ id, parentId, stage: "RESEARCH", params, note });
  await tx.insert(strategyEvents).values({ versionId: id, toStage: "RESEARCH", actor, note });
  await setStage(tx, id, "PROPOSED", actor, note);
  return id;
}

export const resetVersionCache = () => { g.__activeVersion = null; };
