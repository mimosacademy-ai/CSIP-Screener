import type { AppSettings } from "@/lib/config";
import type { ApprovalInput } from "./approval";
import type { FactorSeries, PortfolioRiskConfig, ReturnSeries, RiskCandidate } from "./portfolioRisk";

export type RiskPolicy = Omit<PortfolioRiskConfig, "equity">;
export type RiskHistory = { asOfMs: number; series?: readonly ReturnSeries[]; factors?: FactorSeries };
type Account = { equity: number; dayStartEquity: number; dayPnl: number };

export function riskPolicyFromSettings(settings: AppSettings, costPerTradePct: number): RiskPolicy {
  return {
    maxConcurrent: settings.risk.maxConcurrent,
    maxTotalRiskPct: settings.risk.maxTotalRiskPct,
    maxSameSide: settings.maxOpenPerSide > 0 ? settings.maxOpenPerSide : 0,
    costPerTradePct,
    dailyLoss: { dailyLossLimitPct: settings.risk.dailyLossLimitPct },
    maxStressLossPct: settings.risk.dailyLossLimitPct,
  };
}

/** Both callers supply observations available at the decision time. Never fill in absent history. */
export function buildCanonicalRiskInput(args: {
  atMs: number;
  policy: RiskPolicy;
  account: Account;
  candidate: Omit<RiskCandidate, "notional" | "riskCash"> & { entry: number; stop: number | null; quantity: number; notional?: number };
  positions: ApprovalInput["risk"]["positions"];
  reservations: readonly RiskCandidate[];
  killSwitchStore: ApprovalInput["risk"]["killSwitchStore"];
  history?: RiskHistory;
}): ApprovalInput["risk"] {
  const { atMs, policy, account, positions, reservations, killSwitchStore, history } = args;
  const { entry, stop, quantity, notional, ...identity } = args.candidate;
  const measured = history && Number.isSafeInteger(history.asOfMs) && history.asOfMs > 0 && history.asOfMs <= atMs ? history : undefined;
  const sized = Number.isFinite(entry) && entry > 0 && Number.isFinite(quantity) && quantity > 0;
  return {
    config: { ...policy, equity: account.equity, oneSetupPerSymbol: true, maxStressLossPct: policy.maxStressLossPct ?? policy.dailyLoss.dailyLossLimitPct },
    candidate: {
      ...identity,
      riskCash: sized && stop !== null && Number.isFinite(stop) && stop > 0 && stop !== entry ? Math.abs(entry - stop) * quantity : NaN,
      notional: sized ? (notional ?? entry * quantity) : NaN,
    },
    positions,
    reservations: reservations.filter((r) => r.id !== identity.id),
    markInput: { dayStartEquity: account.dayStartEquity, realisedPnlUtcDay: account.dayPnl, positions },
    killSwitchStore,
    series: measured?.series,
    factors: measured?.factors,
  };
}
