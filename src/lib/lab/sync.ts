/**
 * The server's side of the lab: reads what the scheduled research wrote, keeps it, and follows the running configuration.
 * It can also explain the signals this server recorded itself, which an agent asks for once a day (lib/ops).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { labReports, signalConfigs, signalLedger } from "@/db/schema";
import { type AppSettings, SIGNAL_TIMEFRAMES, type SignalTimeframe, TF_MS } from "@/lib/config";
import type { TradePlan, TradeState } from "@/lib/engine/trade";
import { log } from "@/lib/health";
import { type Diagnosis, diagnose, type Trade } from "./diagnose";
import { activateConfig, compareForward, promotionProblem, rollBack, rollbackReason, runningConfigs, takeIn } from "./registry";
import { FRAME_NAME, LAB_RULES, type LabRun, type LabState, stateSchema } from "./report";
import seed from "./seed.json";
import { OWN_WATCHED, withOwnTrials } from "./trials";

/** Written by .github/workflows/lab.yml. Public, like the repository, so the server needs no key to read it. */
export const STATE_URL = process.env.LAB_STATE_URL ?? "https://raw.githubusercontent.com/mimosacademy-ai/csip-screener/lab/lab/state.json";
const EVERY_MS = 3 * 3_600_000;
const DAY = 86_400_000;
const MAX_BYTES = 4_000_000;

type Mind = { state: LabState | null; readAt: number; triedAt: number; error: string | null; busy: boolean };
const g = globalThis as typeof globalThis & { __lab?: Mind };
const mind = (): Mind => (g.__lab ??= { state: null, readAt: 0, triedAt: 0, error: null, busy: false });
export const forgetLab = () => { g.__lab = undefined; };

/** When the report that came with the code was made. Only a newer one can be the work of the scheduled job. */
export const SEED_AT: string = seed.updatedAt;

/** The newest report this server has: from memory, from the database, or the one that came with the code. */
export async function labState(): Promise<LabState> {
  const m = mind();
  if (m.state) return m.state;
  const [row] = await db.select().from(labReports).where(eq(labReports.kind, "STATE")).orderBy(desc(labReports.at)).limit(1);
  const [stored, own] = [stateSchema.safeParse(row?.body), stateSchema.parse(seed)];
  // After an update of the rules the stored report may be about older ones.
  m.state = withOwnTrials(stored.success && stored.data.rules === LAB_RULES && (own.rules !== LAB_RULES || stored.data.updatedAt >= own.updatedAt) ? stored.data : own);
  return m.state;
}

async function keep(state: LabState) {
  for (const r of state.runs) await db.insert(labReports).values({ id: `STUDY:${r.id}:${r.rules}`, kind: "STUDY", tf: r.tf, at: new Date(r.at), body: r }).onConflictDoNothing();
  // Only the newest state is needed whole; the studies in it are kept one by one above.
  await db.insert(labReports).values({ id: "STATE", kind: "STATE", at: new Date(state.updatedAt), body: state }).onConflictDoUpdate({ target: labReports.id, set: { at: new Date(state.updatedAt), body: state, storedAt: new Date() } });
}

/** Reads a state from anywhere, checks it, and takes in what is new. */
export async function accept(raw: unknown, watchNew = true): Promise<{ added: string[]; dropped: string[] }> {
  const state = stateSchema.parse(raw);
  if (state.rules !== LAB_RULES) throw new Error(`The research was made with rules ${state.rules}; this server runs ${LAB_RULES}`);
  const now = await labState();
  if (state.updatedAt < now.updatedAt) return { added: [], dropped: [] };
  await keep(state);
  const { configs } = (mind().state = withOwnTrials(state));
  return takeIn(watchNew ? configs : configs.filter((c) => c.status !== "SHADOW"));
}

async function fetchState(): Promise<unknown> {
  const res = await fetch(STATE_URL, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The research results answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("The research results are too large");
  return JSON.parse(text);
}

const tell = async (type: "LAB_RESULT" | "CONFIG_CHANGED", key: string, title: string, message: string, severity: "info" | "warning" = "info") => {
  const { createAlert } = await import("@/lib/engine/alerts");
  await createAlert({ type, symbol: key, title, message, severity }).catch(() => undefined);
};

/** One round. Everything in it may fail without touching the scanner. */
export async function labRound(s: AppSettings, load: () => Promise<unknown> = fetchState, now = Date.now()): Promise<void> {
  const m = mind();
  m.triedAt = now;
  if (s.lab.enabled) {
    try {
      const raw = await load();
      const { added } = raw === null ? await takeIn((await labState()).configs.filter((c) => s.lab.shadow || c.status !== "SHADOW")) : await accept(raw, s.lab.shadow);
      // Nothing there yet is not an error, but it is not a result either.
      if (raw !== null) m.readAt = now;
      m.error = null;
      const ideas = added.filter((id) => OWN_WATCHED.some((c) => c.id === id)), studied = added.filter((id) => !ideas.includes(id));
      if (added.length) await tell("LAB_RESULT", added.join(", "), `${added.length} new configuration${added.length === 1 ? "" : "s"} to watch`, `${[...studied.length ? [`${studied.join(", ")} did better than the running rules on data it was not chosen with.`] : [], ...ideas.length ? [`${ideas.join(", ")} is followed to collect evidence only and cannot be approved.`] : []].join(" ")} Watched beside the running rules on new candles. Nothing changes until you approve it on the Intelligence page.`);
    } catch (err) {
      m.error = (err as Error).message.slice(0, 300);
      log("warn", "lab-sync", { error: m.error });
    }
    await watch(s);
  }
}

/** Goes back from a configuration that is doing clearly worse, and activates a proven one if the operator allowed that. */
async function watch(s: AppSettings) {
  const state = await labState();
  const by = state.shadow?.by ?? {};
  const active = await db.select().from(signalConfigs).where(eq(signalConfigs.stage, "ACTIVE"));
  for (const row of active) {
    // The research job follows it too, and stops when it is clearly behind the rules in the code.
    const dropped = state.configs.find((c) => c.id === row.id && c.status === "DROPPED");
    const why = rollbackReason(by, row, s.lab) ?? (dropped ? `${row.id} did worse than the rules in the code on new candles` : null);
    if (!why) continue;
    if (s.lab.autoRollback) {
      const to = await rollBack(row.tf as SignalTimeframe, "SYSTEM", why);
      await tell("CONFIG_CHANGED", `${row.id} to ${to}`, `Back to ${to}`, `${why}. The server went back to ${to} by itself.`, "warning");
    } else await tell("CONFIG_CHANGED", row.id, `${row.id} is doing worse`, `${why}. Going back is advised.`, "warning");
  }
  if (!s.lab.autoPromote || !s.lab.shadow) return;
  const running = await runningConfigs();
  for (const c of await db.select().from(signalConfigs).where(and(eq(signalConfigs.stage, "SHADOW"), eq(signalConfigs.verdict, "VALIDATED")))) {
    const tf = c.tf as SignalTimeframe;
    if (promotionProblem(c, compareForward(by, c.id, running[tf].id), s.lab, "SYSTEM")) continue;
    await activateConfig(c.id, "SYSTEM", "It passed every check and automatic promotion is on", s.lab, by);
    await tell("CONFIG_CHANGED", c.id, `${c.id} is running on ${FRAME_NAME[tf]}`, `It replaced ${running[tf].id} after passing every check. You can go back on the Intelligence page.`);
    return; // one change at a time, so that its effect can be seen
  }
}

export type LedgerReport = {
  at: number; tf: SignalTimeframe;
  counts: { found: number; ended: number; neverFilled: number; running: number; late: number; lost: number; withoutContext: number };
  /** Every ended signal, and only those old enough that all their neighbours have ended too. Early on the first is too dark: losers end sooner. */
  all: { trades: number; average: number | null; winRate: number | null };
  settled: { trades: number; average: number | null; winRate: number | null; untilMs: number };
  diagnosis: Diagnosis;
};

type Row = typeof signalLedger.$inferSelect;
type Context = { stopAtr?: number; costShare?: number; side?: "WITH" | "AGAINST" | "NONE"; parts?: Record<string, number>; readings?: { stretch: number | null; atrRank: number | null } };
/** A recorded signal as the diagnosis reads it. What was not recorded stays unknown. */
export function tradeOf(r: Row): Omit<Trade, "r"> & { r: number | null } {
  const plan = r.plan as TradePlan, st = r.state as TradeState, c = (r.context ?? {}) as Context;
  const risk = (Math.abs(plan.entry - plan.stop) / plan.entry) * 100;
  const part = (k: string) => c.parts?.[k] ?? null;
  return {
    symbol: r.symbol, long: r.direction === "LONG", at: r.confirmedAt.getTime(), exit: r.closedAt?.getTime() ?? 0, r: r.r, status: r.status, tpHit: r.tpHit, mfe: st.mfe, mae: st.mae,
    hold: st.filledMs && st.closedMs ? (st.closedMs - st.filledMs) / TF_MS[r.tf as SignalTimeframe] : 0, strategy: r.strategy, regime: (r.regime ?? "NOT_RECORDED") as Trade["regime"], side: c.side ?? "NONE", grade: r.grade, score: r.score,
    risk, stopAtr: c.stopAtr ?? null, costShare: c.costShare ?? r.costPct / risk, htf: part("htf"), structure: part("structure"), momentum: part("momentum"),
    stretch: c.readings?.stretch == null ? null : (r.direction === "LONG" ? 1 : -1) * c.readings.stretch, atrRank: c.readings?.atrRank ?? null,
  };
}

/** At most this many recorded signals of a timeframe are read at once: about two weeks of M15. */
const LEDGER_ROWS = 8_000;
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** Why the signals this server recorded won or lost. Written once a day, and it changes nothing by itself. */
export async function explainLedger(now = Date.now()): Promise<LedgerReport[]> {
  const out: LedgerReport[] = [];
  for (const tf of SIGNAL_TIMEFRAMES) {
    const rows = await db.select().from(signalLedger).where(eq(signalLedger.tf, tf)).orderBy(desc(signalLedger.confirmedAt)).limit(LEDGER_ROWS);
    if (!rows.length) continue;
    const life = (r: Row) => { const p = r.plan as TradePlan; return p.entryExpiresMs + p.maxHoldMs; };
    const closed = rows.filter((r) => r.closedAt), filled = closed.filter((r) => r.r !== null);
    const ripe = filled.filter((r) => life(r) <= now);
    const sum = (l: Row[]) => ({ trades: l.length, average: mean(l.map((r) => r.r as number)), winRate: l.length ? l.filter((r) => (r.r as number) > 0).length / l.length : null });
    const report: LedgerReport = {
      at: now, tf,
      counts: { found: rows.length, ended: filled.length, neverFilled: closed.length - filled.length, running: rows.filter((r) => !r.closedAt && life(r) + 2 * DAY >= now).length, late: rows.filter((r) => r.late).length, lost: rows.filter((r) => !r.closedAt && life(r) + 2 * DAY < now).length, withoutContext: rows.filter((r) => !r.context).length },
      all: sum(filled), settled: { ...sum(ripe), untilMs: Math.max(0, ...ripe.map((r) => r.confirmedAt.getTime())) },
      diagnosis: diagnose(closed.map(tradeOf), rows[0].costPct, 1),
    };
    out.push(report);
    await db.insert(labReports).values({ id: `LEDGER:${tf}:${new Date(now).toISOString().slice(0, 10)}`, kind: "LEDGER", tf, at: new Date(now), body: report }).onConflictDoNothing();
  }
  return out;
}

/** Called every second by the scheduler; does something every few hours. */
export function tickLab(s: AppSettings, now = Date.now()): void {
  const m = mind();
  if (m.busy || now - m.triedAt < EVERY_MS) return;
  m.busy = true;
  void labRound(s, undefined, now).catch((err) => log("warn", "lab-round", { error: (err as Error).message })).finally(() => { m.busy = false; });
}
export const labClock = () => { const m = mind(); return { readAt: m.readAt || null, triedAt: m.triedAt || null, error: m.error, everyMs: EVERY_MS }; };

/** The studies this server has kept, newest first, without the ones in `state`. */
export const pastStudies = async (limit = 20): Promise<LabRun[]> => (await db.select({ body: labReports.body }).from(labReports).where(eq(labReports.kind, "STUDY")).orderBy(desc(labReports.at)).limit(limit)).map((r) => r.body as LabRun);
export async function latestLedger(): Promise<LedgerReport[]> {
  const rows = await db.execute(sql`select distinct on (tf) body from ${labReports} where ${inArray(labReports.kind, ["LEDGER"])} order by tf, at desc`);
  return (rows.rows as Array<{ body: LedgerReport }>).map((r) => r.body);
}
