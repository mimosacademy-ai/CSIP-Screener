/** The simulated account. It records what each approved signal would have done; it never talks to an exchange account. */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { AccountState } from "@/lib/agents/risk";
import { db } from "@/db";
import { paperTrades, signals } from "@/db/schema";
import { type AppSettings, OPEN_SIGNAL_STATUSES } from "@/lib/config";
import type { Tx } from "./lifecycle";
import { roundTripCostPct, type TradeCostQuote, type TradePlan, type TradeState } from "./trade";

/** The row of a signal that found the account full. It keeps the plan and never becomes a trade. */
export const OVER_LIMIT = "OVER_LIMIT";

const utcMidnight = (now = Date.now()) => new Date(Math.floor(now / 86_400_000) * 86_400_000);

export async function accountState(s: AppSettings): Promise<AccountState> {
  const [totals] = await db
    .select({
      net: sql<number>`coalesce(sum(${paperTrades.netPnl}), 0)::float8`,
      today: sql<number>`coalesce(sum(${paperTrades.netPnl}) filter (where ${paperTrades.closedAt} >= ${utcMidnight().toISOString()}), 0)::float8`,
    })
    .from(paperTrades)
    .where(eq(paperTrades.status, "CLOSED"));
  // Signals from before the paper account existed still occupy a place.
  const open = await db
    .select({ symbol: signals.symbol, tf: signals.entryTf, direction: signals.direction, riskPct: paperTrades.riskPct, paper: paperTrades.status })
    .from(signals)
    .leftJoin(paperTrades, eq(paperTrades.signalId, signals.signalId))
    .where(inArray(signals.status, OPEN_SIGNAL_STATUSES));
  const equity = s.risk.paperEquity + totals.net;
  return {
    equity, dayStartEquity: equity - totals.today, dayPnl: totals.today,
    open: open.filter((o) => o.paper !== OVER_LIMIT).map(({ paper: _paper, ...o }) => ({ ...o, riskPct: o.riskPct ?? s.risk.riskPerTradePct })),
    signalled: open.filter((o) => o.paper === OVER_LIMIT).map((o) => o.symbol),
  };
}

export type PaperResult = { gross: number; fees: number; slippage: number; funding: number; net: number };

/**
 * Money result of a closed trade. `r` is already net of costs; the parts are split out
 * so the report can show what costs took.
 */
export function paperResult(fill: number, stop: number, quantity: number, r: number, s: AppSettings, cost?: TradeCostQuote): PaperResult {
  const notional = fill * quantity;
  const part = (pct: number) => (notional * pct) / 100;
  const totalPct = cost?.totalPct ?? roundTripCostPct(s);
  const feePct = cost?.feePct ?? 2 * s.feeRatePct;
  const slippagePct = cost?.slippagePct ?? 2 * s.slippagePct;
  const fundingPct = cost?.fundingPct ?? totalPct - feePct - slippagePct;
  const fees = part(feePct);
  const slippage = part(slippagePct);
  const funding = part(fundingPct);
  const net = r * Math.abs(fill - stop) * quantity;
  return { gross: net + (notional * totalPct) / 100, fees, slippage, funding, net };
}

/** Brings the paper row in line with the trade. A closed row is never touched again. */
export async function syncPaper(tx: Tx, signalId: string, plan: TradePlan, st: TradeState, s: AppSettings): Promise<void> {
  if (st.phase === "PENDING") return;
  const [row] = await tx.select().from(paperTrades).where(eq(paperTrades.signalId, signalId)).for("update");
  if (!row || ["CLOSED", "NOT_FILLED", OVER_LIMIT].includes(row.status)) return;
  const mine = and(eq(paperTrades.id, row.id), ne(paperTrades.status, "CLOSED"));
  if (st.fill === null) {
    // Never traded, so there is no result to record.
    await tx.update(paperTrades).set({ status: "NOT_FILLED", outcome: st.status, closedAt: new Date(st.closedMs ?? Date.now()) }).where(mine);
    return;
  }
  const opened = { fillPrice: st.fill, openedAt: new Date(st.filledMs as number), mfeR: st.mfe, maeR: st.mae, ambiguous: row.ambiguous || st.ambiguous };
  if (st.phase === "OPEN") {
    await tx.update(paperTrades).set({ status: "OPEN", ...opened }).where(mine);
    return;
  }
  const r = st.r as number;
  const { gross, fees, slippage, funding, net } = paperResult(st.fill, plan.stop, row.quantity, r, s, st.cost);
  await tx
    .update(paperTrades)
    .set({ status: "CLOSED", ...opened, exitPrice: st.exit, closedAt: new Date(st.closedMs as number), outcome: st.status, grossPnl: gross, fees, slippage, funding, netPnl: net, realizedR: r })
    .where(mine);
}
