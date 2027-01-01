/** Agent 6. Pure arithmetic and limits; a failed check is a veto that nothing downstream can lift. */
import type { AppSettings } from "@/lib/config";
import { positionSize, roundTripCostPct, type PositionSize } from "@/lib/engine/trade";
import { quoteFromSnapshot } from "@/lib/engine/liveCosting";
import type { Snapshot } from "./types";

/** The directive's floor and ceiling. Settings can be stricter, never looser. */
export const MIN_PLANNED_RR = 1.5;
export const MAX_RISK_PCT = 0.5;

export type AccountState = {
  equity: number;
  dayStartEquity: number;
  /** Closed paper result since 00:00 UTC. */
  dayPnl: number;
  /** Waiting and open positions. */
  open: Array<{ symbol: string; tf: string; direction: string; riskPct: number }>;
  /** Pairs with an open signal that the paper account did not take, because it was full. */
  signalled?: string[];
};

export type RiskCheck = { name: string; pass: boolean; detail: string };

/**
 * Limits of the paper account. They say nothing about the setup: a sound setup that finds the account full is
 * still a signal, but the account does not take it. Every other check is about the setup or its market.
 */
export const ACCOUNT_LIMITS: readonly string[] = ["Daily loss limit", "Positions at once", "Total risk", "Positions on one side"];
/** True when the setup itself passes every check and only the account has no room for it. */
export const onlyOverLimit = (checks: RiskCheck[]) => checks.some((c) => !c.pass) && checks.every((c) => c.pass || ACCOUNT_LIMITS.includes(c.name));

/** `allowed` means the paper account may take it. */
export type RiskDecision = { allowed: boolean; overLimit: boolean; checks: RiskCheck[]; size: PositionSize | null; riskPct: number; account: AccountState };

export function decideRisk(snap: Snapshot, account: AccountState, s: AppSettings): RiskDecision {
  const checks: RiskCheck[] = [];
  const check = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
  const { setup, flow, price } = snap;
  const sign = snap.direction === "LONG" ? 1 : -1;
  let cost = roundTripCostPct(s);
  let costProblem: string | null = null;
  try {
    cost = quoteFromSnapshot(s, snap).quote.totalPct;
  } catch (err) {
    // Never size a position when its original execution basis is unavailable.
    costProblem = (err as Error).message;
  }
  const riskPct = Math.min(MAX_RISK_PCT, s.risk.riskPerTradePct);

  check("Data is fresh and complete", snap.problems.length === 0, snap.problems.length ? snap.problems.join("; ") : "All frames end on their newest closed candle");
  if (costProblem) check("Cost basis", false, costProblem);

  const ordered = setup.stop !== null && sign * (setup.entry - setup.stop) > 0 && sign * (setup.tp1 - setup.entry) > 0 && sign * (setup.tp2 - setup.tp1) > 0;
  check("Stop, entry and targets are in order", ordered, setup.stop === null ? "There is no structural stop" : `Stop ${setup.stop}, entry ${setup.entry}, TP1 ${setup.tp1}`);

  const minRr = Math.max(MIN_PLANNED_RR, s.minRiskReward);
  check("Planned reward to risk", setup.netRr !== null && setup.netRr >= minRr, `${setup.netRr?.toFixed(2) ?? "Unknown"} after costs, at least ${minRr} needed`);

  const reach = setup.stopAtr;
  check("Stop distance", reach !== null && reach <= s.maxStopAtrMultiple, `${reach?.toFixed(2) ?? "Unknown"} ATR, at most ${s.maxStopAtrMultiple}`);
  check("Volatility", setup.atrPct >= s.minAtrPctOfPrice && setup.atrPct <= s.maxAtrPctOfPrice, `ATR is ${setup.atrPct.toFixed(2)}% of price`);

  check("Spread", flow?.spreadPct != null && flow.spreadPct <= s.maxSpreadPct, flow?.spreadPct == null ? "No order book" : `${flow.spreadPct.toFixed(4)}%, at most ${s.maxSpreadPct}%`);
  check("Depth", flow?.depthUsd != null && flow.depthUsd >= s.risk.minDepthUsd, flow?.depthUsd == null ? "No order book" : `${Math.round(flow.depthUsd).toLocaleString("en-US")} USDT near the price, at least ${s.risk.minDepthUsd.toLocaleString("en-US")}`);

  const still = price.last !== null && setup.stop !== null && sign * (price.last - setup.stop) > 0 && sign * (setup.tp1 - price.last) > 0;
  check("Setup still valid at the live price", still, price.last === null ? "No live price" : `Price is ${price.last}`);

  // Sized for the worst fill the entry zone allows, so a fill there still risks no more than planned.
  const worst = sign > 0 ? setup.zoneHigh : setup.zoneLow;
  const size = setup.stop === null || costProblem ? null : positionSize(account.equity, riskPct, worst, setup.stop, cost);
  check("Position size", size !== null && size.leverage <= s.risk.maxLeverage, size === null ? "Cannot be sized" : `${size.leverage.toFixed(1)}x of equity, at most ${s.risk.maxLeverage}x`);

  checks.push(...accountRiskChecks(account, s, snap.symbol, snap.direction, riskPct));
  return { allowed: checks.every((c) => c.pass), overLimit: onlyOverLimit(checks), checks, size, riskPct, account };
}

/** The same account rules apply when reserving capacity and when consuming that reservation. */
export function accountRiskChecks(account: AccountState, s: AppSettings, symbol: string, direction: string, riskPct: number): RiskCheck[] {
  const checks: RiskCheck[] = [];
  const check = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
  const lossPct = account.dayStartEquity > 0 ? (-account.dayPnl / account.dayStartEquity) * 100 : 100;
  check("Daily loss limit", lossPct < s.risk.dailyLossLimitPct, `${Math.max(0, lossPct).toFixed(2)}% lost today, limit ${s.risk.dailyLossLimitPct}%`);
  check("Positions at once", account.open.length < s.risk.maxConcurrent, `${account.open.length} of ${s.risk.maxConcurrent} in use`);
  const total = account.open.reduce((a, p) => a + p.riskPct, 0) + riskPct;
  check("Total risk", total <= s.risk.maxTotalRiskPct + 1e-9, `${total.toFixed(2)}% with this one, limit ${s.risk.maxTotalRiskPct}%`);
  const side = account.open.filter((p) => p.direction === direction).length;
  check("Positions on one side", s.maxOpenPerSide === 0 || side < s.maxOpenPerSide, s.maxOpenPerSide === 0 ? "No limit set" : `${side} of ${s.maxOpenPerSide} ${direction.toLowerCase()}s in use`);
  const sameSymbol = (other: string) => other.trim().toUpperCase() === symbol.trim().toUpperCase();
  check("One position per pair", !account.open.some((p) => sameSymbol(p.symbol)) && !account.signalled?.some(sameSymbol), "Two positions in one pair would be one larger bet");
  return checks;
}
