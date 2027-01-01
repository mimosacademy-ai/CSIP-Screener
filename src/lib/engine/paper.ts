/** The simulated account. It records what each approved signal would have done; it never talks to an exchange account. */
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { accountRiskChecks, MAX_RISK_PCT, type AccountState } from "@/lib/agents/risk";
import { db } from "@/db";
import { paperTrades, signals } from "@/db/schema";
import { type AppSettings, OPEN_SIGNAL_STATUSES } from "@/lib/config";
import type { Tx } from "./lifecycle";
import { ACCOUNT_RISK_LOCK_KEY } from "./accountRiskLock";
import { roundTripCostPct, type TradeCostQuote, type TradePlan, type TradeState } from "./trade";

/** The row of a signal that found the account full. It keeps the plan and never becomes a trade. */
export const OVER_LIMIT = "OVER_LIMIT";

const utcMidnight = (now = Date.now()) => new Date(Math.floor(now / 86_400_000) * 86_400_000);

// One global simulated account. Every risk/exposure writer takes this first,
// before any row lock. Existing publishers used this key already.
const ACCOUNT_LOCK = sql`select pg_advisory_xact_lock(${ACCOUNT_RISK_LOCK_KEY}::bigint)`;

export function withPaperAccount<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  // The first read after a lock wait must see the preceding holder's commit.
  return db.transaction(async (tx) => {
    await tx.execute(ACCOUNT_LOCK);
    return work(tx);
  }, { isolationLevel: "read committed" });
}

type AccountReader = Pick<Tx, "select">;

/** Read both sides so broken/legacy rows cannot silently free reserved capacity. */
export function readAccountCommitments(reader: AccountReader = db) {
  return reader.select({
    id: sql<string>`coalesce(${signals.signalId}, ${paperTrades.signalId})`,
    symbol: sql<string>`coalesce(${signals.symbol}, ${paperTrades.symbol})`,
    paperSymbol: paperTrades.symbol,
    direction: sql<string>`coalesce(${signals.direction}, ${paperTrades.direction})`,
    paperDirection: paperTrades.direction,
    tf: sql<string>`coalesce(${signals.entryTf}, ${paperTrades.tf})`,
    signalStatus: signals.status,
    entryZoneHigh: signals.entryZoneHigh,
    provider: signals.provider,
    exchange: signals.exchange,
    paperStatus: paperTrades.status,
    quantity: paperTrades.quantity,
    fillPrice: paperTrades.fillPrice,
    openedAt: paperTrades.openedAt,
    plannedEntry: paperTrades.plannedEntry,
    plannedStop: paperTrades.plannedStop,
    equityBefore: paperTrades.equityBefore,
    riskPct: paperTrades.riskPct,
    v3VenuePin: paperTrades.v3VenuePin,
  }).from(signals)
    .fullJoin(paperTrades, eq(paperTrades.signalId, signals.signalId))
    .where(or(inArray(signals.status, OPEN_SIGNAL_STATUSES), inArray(paperTrades.status, ["PLANNED", "OPEN"])));
}

export type PaperCommitment = Awaited<ReturnType<typeof readAccountCommitments>>[number];

export async function accountState(s: AppSettings, reader: AccountReader = db, atMs = Date.now(), commitments?: readonly PaperCommitment[], excludeSignalId?: string): Promise<AccountState> {
  const [totals] = await reader
    .select({
      net: sql<number>`coalesce(sum(${paperTrades.netPnl}), 0)::float8`,
      today: sql<number>`coalesce(sum(${paperTrades.netPnl}) filter (where ${paperTrades.closedAt} >= ${utcMidnight(atMs).toISOString()}), 0)::float8`,
    })
    .from(paperTrades)
    .where(eq(paperTrades.status, "CLOSED"));
  const open = (commitments ?? await readAccountCommitments(reader)).filter((o) => o.id !== excludeSignalId);
  const equity = s.risk.paperEquity + totals.net;
  return {
    equity, dayStartEquity: equity - totals.today, dayPnl: totals.today,
    open: open.filter((o) => o.paperStatus !== OVER_LIMIT).map(({ symbol, tf, direction, riskPct }) => ({ symbol, tf, direction, riskPct: riskPct ?? s.risk.riskPerTradePct })),
    signalled: open.filter((o) => o.paperStatus === OVER_LIMIT).map((o) => o.symbol),
  };
}

/** Reject broken commitments on new exposure, never as a prerequisite for an exit. */
export function invalidPaperCommitment(row: PaperCommitment): boolean {
  if (row.paperStatus === OVER_LIMIT) return false;
  const directionOk = row.direction === "LONG" || row.direction === "SHORT";
  if (!directionOk || !row.symbol || !row.id || row.signalStatus === null || !OPEN_SIGNAL_STATUSES.some((status) => status === row.signalStatus)) return true;
  if (row.paperStatus === null) return false; // legacy signal still blocks a slot/symbol
  if (row.direction !== row.paperDirection || row.symbol !== row.paperSymbol) return true;
  if (![row.quantity, row.equityBefore, row.riskPct, row.plannedEntry, row.plannedStop].every((n) => n !== null && Number.isFinite(n) && n > 0)) return true;
  if (row.direction === "LONG" ? row.plannedEntry! <= row.plannedStop! : row.plannedEntry! >= row.plannedStop!) return true;
  if (row.paperStatus === "PLANNED") return row.signalStatus !== "SETUP_DETECTED" || row.fillPrice !== null || row.openedAt !== null;
  if (row.paperStatus === "OPEN") return row.signalStatus === "SETUP_DETECTED" || row.fillPrice === null || !Number.isFinite(row.fillPrice) || row.fillPrice <= 0 || !Number.isFinite(row.openedAt?.getTime());
  return true;
}

/** Check a conversion against its existing reservation (the account excludes this one row). */
export function paperFillVeto(row: PaperCommitment, account: AccountState, plan: TradePlan, fill: number, costPct: number, s: AppSettings): string | null {
  const riskPct = row.riskPct ?? NaN;
  const newRiskPct = Math.min(MAX_RISK_PCT, s.risk.riskPerTradePct);
  const notional = (row.quantity ?? NaN) * fill;
  const stopLoss = (row.quantity ?? NaN) * Math.abs(fill - plan.stop) + (notional * costPct) / 100;
  const maxLoss = Math.min((account.equity * newRiskPct) / 100, ((row.equityBefore ?? NaN) * riskPct) / 100);
  if (row.paperStatus !== "PLANNED" || row.direction !== plan.direction || row.plannedStop !== plan.stop ||
      ![fill, notional, stopLoss, maxLoss, account.equity].every((n) => Number.isFinite(n) && n > 0) ||
      fill < plan.zoneLow || fill > plan.zoneHigh || (plan.direction === "LONG" ? fill <= plan.stop : fill >= plan.stop)) {
    return "Fill does not match a valid paper reservation";
  }
  if (notional / account.equity > s.risk.maxLeverage || stopLoss > maxLoss * (1 + 1e-9)) return "Fill exceeds reserved risk or account sizing limits";
  const failed = accountRiskChecks(account, s, row.symbol, row.direction, riskPct).filter((c) => !c.pass);
  return failed.length ? failed.map((c) => c.name).join("; ") : null;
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
