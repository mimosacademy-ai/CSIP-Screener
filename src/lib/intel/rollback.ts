/** Says when a tuned version should go back to its parent. It only advises: the button is the operator's. */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { paperTrades, strategyVersions } from "@/db/schema";
import { emit } from "./orchestrator";

export const SAFEGUARD = { minTrades: 15, streak: 8, fallR: 8 } as const;
export type Advice = { version: string; parent: string; trades: number; averageR: number; reasons: string[] };

/** `mine` and `parent` are results in R, oldest first. Null while there is no reason to go back. */
export function rollbackReasons(mine: number[], parent: number[]): string[] {
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const reasons: string[] = [];
  let total = 0, peak = 0, fall = 0, streak = 0, worst = 0;
  for (const r of mine) {
    total += r;
    peak = Math.max(peak, total);
    fall = Math.max(fall, peak - total);
    streak = r <= 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  if (worst >= SAFEGUARD.streak) reasons.push(`${worst} losses in a row`);
  if (fall >= SAFEGUARD.fallR) reasons.push(`A fall of ${fall.toFixed(1)}R from its best`);
  if (mine.length >= SAFEGUARD.minTrades && mean(mine) < 0 && (!parent.length || mean(mine) < mean(parent))) reasons.push(`${mean(mine).toFixed(2)}R per trade over ${mine.length} trades${parent.length ? `, against ${mean(parent).toFixed(2)}R before it` : ""}`);
  return reasons;
}

export async function rollbackAdvice(): Promise<Advice | null> {
  const [active] = await db.select().from(strategyVersions).where(eq(strategyVersions.stage, "ACTIVE")).limit(1);
  if (!active?.parentId) return null;
  const results = async (version: string) => (await db.select({ r: paperTrades.realizedR }).from(paperTrades).where(and(eq(paperTrades.status, "CLOSED"), eq(paperTrades.strategyVersion, version))).orderBy(paperTrades.closedAt)).map((t) => t.r ?? 0);
  const [mine, before] = await Promise.all([results(active.id), results(active.parentId)]);
  const reasons = rollbackReasons(mine, before);
  return reasons.length ? { version: active.id, parent: active.parentId, trades: mine.length, averageR: mine.reduce((a, b) => a + b, 0) / mine.length, reasons } : null;
}

/** Runs after every review. The operator is told once for each ten trades. */
export async function adviseRollback(): Promise<void> {
  const advice = await rollbackAdvice();
  if (!advice) return;
  if (!emit("ROLLBACK_ADVISED", `${advice.version}:${Math.floor(advice.trades / 10)}`, advice.version, advice)) return;
  const { createAlert } = await import("@/lib/engine/alerts");
  await createAlert({ type: "ROLLBACK_ADVISED", severity: "warning", symbol: advice.version, title: `${advice.version} is doing badly`, message: `${advice.reasons.join(". ")}. Going back to ${advice.parent} is advised. Do it in the Learning Lab; nothing changes by itself.` });
}
