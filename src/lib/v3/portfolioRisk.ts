/**
 * Portfolio risk, mark-to-market daily loss and persistent kill switch (V3 P0 §4).
 *
 * - Daily loss uses mark-to-market equity (realised + unrealised PnL, entry/exit
 *   fees, accrued funding, estimated exit costs, open exposure, FX conversion).
 * - Kill-switch state survives process restarts through an injectable store and
 *   can only be cleared by explicit authorised reset once recovery conditions hold.
 * - Exposure uses rolling regression beta, covariance and residual correlation
 *   rather than `correlation × notional`.
 * - Open positions, pending entries, partial fills and reservations all consume
 *   the same risk budget atomically through `reserveRisk`.
 */
import { clamp, finite, type ExchangeId } from "./types";
import type { VenuePin } from "./types";

/** Consistent daily reset boundary: 00:00 UTC. */
export const utcDayStartMs = (ms: number): number => Math.floor(ms / 86_400_000) * 86_400_000;

export type OpenMarkPosition = {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  markPrice: number;
  /** Quote currency of the instrument, default USDT. */
  quoteCurrency?: string;
  entryFee?: number;
  exitFee?: number;
  /** Accrued funding in quote currency; positive = paid. */
  accruedFunding?: number;
  /** Estimated cost to close in quote currency (spread + fees + impact). */
  estimatedExitCost?: number;
  /** Initial risk in account currency at entry. */
  riskCash: number;
  /** Regression beta to BTC and ETH (defaults to directional 1 for crypto majors). */
  betaBtc?: number | null;
  betaEth?: number | null;
  cluster?: "BTC" | "ETH" | "ALT" | "OTHER";
  pin?: VenuePin;
  /** True when the position is a pending/partially filled entry order. */
  pending?: boolean;
  filledFraction?: number;
};

export type MarkToMarketInput = {
  dayStartEquity: number;
  /** Realised PnL since UTC midnight, net of realised costs. */
  realisedPnlUtcDay: number;
  positions: readonly OpenMarkPosition[];
  /** Conversion from instrument quote currency to account currency (e.g. USD/USDT). */
  fxToAccount?: Record<string, number>;
  /** Equity high-water mark since UTC midnight, in account currency. */
  intradayHighWaterMark?: number | null;
};

export type MarkToMarketEquity = {
  equity: number;
  realisedPnl: number;
  unrealisedPnl: number;
  entryFees: number;
  exitFees: number;
  accruedFunding: number;
  estimatedExitCosts: number;
  openNotional: number;
  pendingNotional: number;
  /** Equity drawdown from the intraday high-water mark (positive loss). */
  intradayDrawdown: number;
  highWaterMark: number;
  dayStartEquity: number;
  dayLossPct: number;
  asOfMs: number;
};

export function markToMarket(input: MarkToMarketInput, atMs = Date.now()): MarkToMarketEquity {
  const fx = (c: string | undefined) => {
    const rate = input.fxToAccount?.[c ?? "USDT"] ?? 1;
    return finite(rate) && rate > 0 ? rate : 1;
  };
  let unrealisedPnl = 0, entryFees = 0, exitFees = 0, accruedFunding = 0, estimatedExitCosts = 0;
  let openNotional = 0, pendingNotional = 0;
  for (const p of input.positions) {
    const rate = fx(p.quoteCurrency);
    const sign = p.direction === "LONG" ? 1 : -1;
    const qty = p.quantity * (p.pending ? (p.filledFraction ?? 0) : 1);
    if (!(qty > 0) || !(p.entryPrice > 0) || !(p.markPrice > 0)) continue;
    unrealisedPnl += sign * (p.markPrice - p.entryPrice) * qty * rate;
    entryFees += (p.entryFee ?? 0) * rate;
    exitFees += (p.exitFee ?? 0) * rate;
    accruedFunding += (p.accruedFunding ?? 0) * rate;
    estimatedExitCosts += (p.estimatedExitCost ?? 0) * rate;
    const notional = p.markPrice * qty * rate;
    if (p.pending) pendingNotional += notional;
    else openNotional += notional;
  }
  const equity = input.dayStartEquity + input.realisedPnlUtcDay + unrealisedPnl
    - entryFees - exitFees - accruedFunding - estimatedExitCosts;
  const highWaterMark = Math.max(input.intradayHighWaterMark ?? input.dayStartEquity, equity, input.dayStartEquity);
  const intradayDrawdown = Math.max(0, highWaterMark - equity);
  return {
    equity,
    realisedPnl: input.realisedPnlUtcDay,
    unrealisedPnl, entryFees, exitFees, accruedFunding, estimatedExitCosts,
    openNotional, pendingNotional,
    intradayDrawdown, highWaterMark,
    dayStartEquity: input.dayStartEquity,
    dayLossPct: input.dayStartEquity > 0 ? (Math.max(0, input.dayStartEquity - equity) / input.dayStartEquity) * 100 : 100,
    asOfMs: atMs,
  };
}

export type KillSwitchState = {
  active: boolean;
  dayUtc: number | null;
  reason: string | null;
  activatedAtMs: number | null;
  triggeringEquity: MarkToMarketEquity | null;
  resetAtMs: number | null;
  resetAuthorisedBy: string | null;
};

export type KillSwitchStore = {
  load(): Promise<KillSwitchState | null>;
  save(state: KillSwitchState): Promise<void>;
};

export class MemoryKillSwitchStore implements KillSwitchStore {
  private state: KillSwitchState | null = null;
  async load(): Promise<KillSwitchState | null> { return this.state; }
  async save(state: KillSwitchState): Promise<void> { this.state = { ...state }; }
}

export const initialKillSwitchState = (): KillSwitchState => ({
  active: false, dayUtc: null, reason: null, activatedAtMs: null,
  triggeringEquity: null, resetAtMs: null, resetAuthorisedBy: null,
});

export type DailyLossConfig = {
  dailyLossLimitPct: number;
  /** Optional intraday high-water-mark drawdown limit (percent). */
  intradayDrawdownLimitPct?: number | null;
  /** Minimum equity recovery before an authorised reset is accepted. */
  recoveryEquityPctOfDayStart?: number;
  /** Required to clear an active kill switch. Never automatic on process start. */
  resetAuthorisation?: string | null;
};

export type DailyLossDecision = {
  state: KillSwitchState;
  equity: MarkToMarketEquity;
  veto: string | null;
  newlyActivated: boolean;
};

/**
 * Evaluate MTM daily loss against the persistent kill switch. A new UTC day
 * resets the daily clock but NOT an active kill switch: it still needs explicit
 * authorised reset.
 */
export async function evaluateDailyLoss(
  input: MarkToMarketInput,
  store: KillSwitchStore,
  config: DailyLossConfig,
  atMs = Date.now(),
): Promise<DailyLossDecision> {
  const equity = markToMarket(input, atMs);
  const dayUtc = utcDayStartMs(atMs);
  const stored = await store.load();
  let state: KillSwitchState = stored ? { ...stored } : initialKillSwitchState();
  if (!stored) state.dayUtc = dayUtc;
  let newlyActivated = false;
  const breach = equity.dayLossPct >= config.dailyLossLimitPct
    || (config.intradayDrawdownLimitPct != null && equity.highWaterMark > 0
      && (equity.intradayDrawdown / equity.highWaterMark) * 100 >= config.intradayDrawdownLimitPct);
  if (breach && !state.active) {
    // Duplicate activation protection: persisted state short-circuits.
    state = {
      active: true, dayUtc,
      reason: `Mark-to-market daily loss ${equity.dayLossPct.toFixed(2)}% (limit ${config.dailyLossLimitPct}%) or intraday drawdown limit breached`,
      activatedAtMs: atMs, triggeringEquity: equity,
      resetAtMs: null, resetAuthorisedBy: null,
    };
    await store.save(state);
    newlyActivated = true;
  } else if (breach && state.active) {
    // Preserve original activation and triggering calculation; refresh the day.
    state.dayUtc = dayUtc;
    await store.save(state);
  }
  return {
    state, equity,
    veto: state.active ? `Kill switch active since ${new Date(state.activatedAtMs ?? atMs).toISOString()}: ${state.reason}` : null,
    newlyActivated,
  };
}

/** Explicit recovery: never called automatically by process start or a new day. */
export async function resetKillSwitch(
  store: KillSwitchStore,
  args: { authorisedBy: string; reason: string; currentEquity: number; dayStartEquity: number },
  config: DailyLossConfig,
  atMs = Date.now(),
): Promise<KillSwitchState> {
  const required = config.resetAuthorisation;
  if (required && args.authorisedBy !== required) throw new Error("Kill-switch reset authorisation token mismatch");
  const recoveryPct = config.recoveryEquityPctOfDayStart ?? 100;
  if (args.dayStartEquity > 0 && (args.currentEquity / args.dayStartEquity) * 100 < recoveryPct) {
    throw new Error(`Kill-switch recovery condition not met: equity must reach ${recoveryPct}% of day-start equity`);
  }
  const state: KillSwitchState = {
    ...initialKillSwitchState(), dayUtc: utcDayStartMs(atMs),
    resetAtMs: atMs, resetAuthorisedBy: args.authorisedBy,
  };
  await store.save(state);
  return state;
}

/* -------------------------------------------------------------------------- *
 * Regression beta, covariance and residual correlation
 * -------------------------------------------------------------------------- */

export type ReturnSeries = {
  symbol: string;
  /** Chronologically aligned log or simple returns (same timestamps as factors). */
  returns: number[];
  cluster?: "BTC" | "ETH" | "ALT" | "OTHER";
};

export type FactorSeries = {
  btc: number[];
  eth: number[];
};

export type RegressionEstimate = {
  betaBtc: number;
  betaEth: number;
  alpha: number;
  r2: number;
  residualVol: number;
  samples: number;
};

export type PortfolioExposure = {
  grossNotional: number;
  netNotional: number;
  directionalConcentration: number;
  btcBetaExposure: number;
  ethBetaExposure: number;
  altClusterNotional: number;
  /** Covariance matrix keyed by symbol pair. */
  covariance: Record<string, number>;
  /** Average absolute off-diagonal residual correlation. */
  residualCorrelation: number;
  stressExposure: number;
  regressions: Record<string, RegressionEstimate>;
  warnings: string[];
};

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const covariance = (a: number[], b: number[]) => {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const ma = mean(a.slice(0, n)), mb = mean(b.slice(0, n));
  let s = 0;
  for (let i = 0; i < n; i++) s += (a[i] - ma) * (b[i] - mb);
  return s / (n - 1);
};
const variance = (a: number[]) => covariance(a, a);
const correlation = (a: number[], b: number[]) => {
  const va = variance(a), vb = variance(b);
  return va > 0 && vb > 0 ? covariance(a, b) / Math.sqrt(va * vb) : 0;
};

/** Robust winsorisation at 1%/99% to limit outlier distortion. */
export function winsorize(xs: number[]): number[] {
  if (xs.length < 5) return [...xs];
  const sorted = [...xs].sort((a, b) => a - b);
  const lo = sorted[Math.floor(0.01 * (sorted.length - 1))];
  const hi = sorted[Math.ceil(0.99 * (sorted.length - 1))];
  return xs.map((x) => clamp(x, lo, hi));
}

/** Multivariate OLS against BTC and ETH factors (2x2 normal equations). */
export function regressionBeta(
  asset: readonly number[],
  factors: FactorSeries,
  minSamples = 30,
): RegressionEstimate | null {
  const n = Math.min(asset.length, factors.btc.length, factors.eth.length);
  if (n < minSamples) return null;
  const y = winsorize(asset.slice(0, n));
  const x1 = winsorize(factors.btc.slice(0, n));
  const x2 = winsorize(factors.eth.slice(0, n));
  const v1 = variance(x1), v2 = variance(x2), c12 = covariance(x1, x2);
  const det = v1 * v2 - c12 * c12;
  const cy1 = covariance(y, x1), cy2 = covariance(y, x2);
  if (det <= 1e-14) return null;
  const betaBtc = (cy1 * v2 - cy2 * c12) / det;
  const betaEth = (cy2 * v1 - cy1 * c12) / det;
  const alpha = mean(y) - betaBtc * mean(x1) - betaEth * mean(x2);
  const residuals = y.map((v, i) => v - (alpha + betaBtc * x1[i] + betaEth * x2[i]));
  const vy = variance(y);
  return {
    betaBtc, betaEth, alpha,
    r2: vy > 0 ? clamp(1 - variance(residuals) / vy, 0, 1) : 0,
    residualVol: Math.sqrt(variance(residuals)),
    samples: n,
  };
}

export function portfolioExposure(
  positions: readonly OpenMarkPosition[],
  series: readonly ReturnSeries[],
  factors: FactorSeries,
  opts: { minSamples?: number } = {},
): PortfolioExposure {
  const minSamples = opts.minSamples ?? 30;
  const bySymbol = new Map(series.map((s) => [s.symbol, winsorize(s.returns)]));
  const winBtc = winsorize(factors.btc), winEth = winsorize(factors.eth);
  const warnings: string[] = [];
  const regressions: Record<string, RegressionEstimate> = {};
  const residuals = new Map<string, number[]>();
  let grossNotional = 0, netNotional = 0, btcBetaExposure = 0, ethBetaExposure = 0, altClusterNotional = 0;

  for (const p of positions) {
    const rate = 1; // markToMarket already converts notional; here notional is account currency
    const sign = p.direction === "LONG" ? 1 : -1;
    const notional = p.quantity * p.markPrice * (p.pending ? (p.filledFraction ?? 0) : 1) * rate;
    grossNotional += notional;
    netNotional += sign * notional;
    const ret = bySymbol.get(p.symbol);
    const est = ret ? regressionBeta(ret, factors, minSamples) : null;
    const betaBtc = p.betaBtc ?? est?.betaBtc ?? (p.cluster === "BTC" ? 1 : p.cluster === "ETH" ? 0 : 0.8);
    const betaEth = p.betaEth ?? est?.betaEth ?? (p.cluster === "ETH" ? 1 : p.cluster === "BTC" ? 0 : 0.6);
    if (est) {
      regressions[p.symbol] = est;
      residuals.set(p.symbol, ret!.slice(0, est.samples).map((v, i) =>
        v - (est.alpha + est.betaBtc * winBtc[i] + est.betaEth * winEth[i])));
    } else if (ret) {
      const aligned = Math.min(ret.length, factors.btc.length, factors.eth.length);
      warnings.push(aligned < minSamples
        ? `${p.symbol}: insufficient aligned returns for beta estimation (${aligned} < ${minSamples})`
        : `${p.symbol}: BTC and ETH returns are too alike over ${aligned} bars to estimate beta`);
    }
    btcBetaExposure += sign * notional * betaBtc;
    ethBetaExposure += sign * notional * betaEth;
    if ((p.cluster ?? (p.symbol.startsWith("BTC") ? "BTC" : p.symbol.startsWith("ETH") ? "ETH" : "ALT")) === "ALT") {
      altClusterNotional += notional;
    }
  }

  const keys = [...residuals.keys()];
  const covarianceMatrix: Record<string, number> = {};
  let residualSum = 0, residualPairs = 0;
  for (let i = 0; i < keys.length; i++) {
    for (let j = i; j < keys.length; j++) {
      const cov = covariance(residuals.get(keys[i])!, residuals.get(keys[j])!);
      covarianceMatrix[`${keys[i]}:${keys[j]}`] = Number(cov.toFixed(8));
      if (i !== j) {
        const corr = correlation(residuals.get(keys[i])!, residuals.get(keys[j])!);
        residualSum += Math.abs(corr);
        residualPairs++;
      }
    }
  }
  return {
    grossNotional, netNotional,
    directionalConcentration: grossNotional > 0 ? Math.abs(netNotional) / grossNotional : 0,
    btcBetaExposure, ethBetaExposure, altClusterNotional,
    covariance: covarianceMatrix,
    residualCorrelation: residualPairs ? Number((residualSum / residualPairs).toFixed(4)) : 0,
    stressExposure: Math.max(Math.abs(btcBetaExposure), Math.abs(ethBetaExposure)),
    regressions, warnings,
  };
}

/* -------------------------------------------------------------------------- *
 * BTC/ETH stress scenarios
 * -------------------------------------------------------------------------- */

export type StressScenario = {
  id: string;
  label: string;
  /** Shock to the BTC factor return. */
  btcShockPct: number;
  /** Independent shock to ETH beyond its beta to BTC. */
  ethIndependentShockPct: number;
  /** Additional shock applied to altcoin positions during correlation spikes. */
  altShockPct: number;
  /** Additional funding cost in percent of notional. */
  fundingShockPct: number;
  /** Additional adverse slippage / stop gap in percent of notional. */
  liquidityShockPct: number;
  /** Description of assumptions; never presented as a statistical forecast. */
  assumptions: string;
};

export const DEFAULT_STRESS_SCENARIOS: readonly StressScenario[] = [
  { id: "BTC_DOWN_20", label: "BTC sharp downside", btcShockPct: -20, ethIndependentShockPct: 0, altShockPct: -10, fundingShockPct: 0, liquidityShockPct: 0.3, assumptions: "Hypothetical -20% BTC move with alt beta exaggeration; not a forecast" },
  { id: "BTC_UP_20", label: "BTC sharp upside", btcShockPct: 20, ethIndependentShockPct: 0, altShockPct: 10, fundingShockPct: 0.05, liquidityShockPct: 0.2, assumptions: "Hypothetical +20% BTC squeeze; short adverse selection included" },
  { id: "ETH_DOWN_INDEPENDENT", label: "ETH downside independent of BTC", btcShockPct: 0, ethIndependentShockPct: -25, altShockPct: -8, fundingShockPct: 0, liquidityShockPct: 0.2, assumptions: "Hypothetical -25% ETH move with BTC flat" },
  { id: "ETH_BTC_DIVERGENCE", label: "ETH/BTC divergence", btcShockPct: -10, ethIndependentShockPct: 15, altShockPct: -5, fundingShockPct: 0, liquidityShockPct: 0.25, assumptions: "BTC -10% while ETH +15% idiosyncratically" },
  { id: "ALT_CORRELATION_SPIKE", label: "Broad altcoin correlation spike", btcShockPct: -12, ethIndependentShockPct: -8, altShockPct: -18, fundingShockPct: 0.02, liquidityShockPct: 0.4, assumptions: "Alt betas converge toward 1.5 during liquidation" },
  { id: "VOL_LIQUIDITY_DETERIORATION", label: "High-volatility liquidity deterioration", btcShockPct: -8, ethIndependentShockPct: -5, altShockPct: -10, fundingShockPct: 0.05, liquidityShockPct: 1.2, assumptions: "Spread and impact widen sharply; stop fills slip" },
  { id: "FUNDING_SQUEEZE", label: "Funding squeeze", btcShockPct: 0, ethIndependentShockPct: 0, altShockPct: 0, fundingShockPct: 0.5, liquidityShockPct: 0.1, assumptions: "Positive funding spikes for 3 settlements on longs" },
  { id: "STOP_GAP", label: "Stop-gap scenario", btcShockPct: -15, ethIndependentShockPct: -5, altShockPct: -15, fundingShockPct: 0, liquidityShockPct: 1.5, assumptions: "Stops gap beyond their trigger during a fast cascade" },
];

export type StressResult = {
  scenario: StressScenario;
  projectedLossPctOfEquity: number;
  projectedLossCash: number;
  breachesLimit: boolean;
  contributions: Array<{ symbol: string; cashImpact: number }>;
};

export function stressPortfolio(
  positions: readonly OpenMarkPosition[],
  exposure: PortfolioExposure,
  equity: number,
  limitPct: number,
  scenarios: readonly StressScenario[] = DEFAULT_STRESS_SCENARIOS,
): StressResult[] {
  return scenarios.map((sc) => {
    let total = 0;
    const contributions: Array<{ symbol: string; cashImpact: number }> = [];
    for (const p of positions) {
      const sign = p.direction === "LONG" ? 1 : -1;
      const notional = p.quantity * p.markPrice * (p.pending ? (p.filledFraction ?? 0) : 1);
      const betaBtc = p.betaBtc ?? exposure.regressions[p.symbol]?.betaBtc ?? (p.cluster === "BTC" ? 1 : p.cluster === "ETH" ? 0 : 0.8);
      const betaEth = p.betaEth ?? exposure.regressions[p.symbol]?.betaEth ?? (p.cluster === "ETH" ? 1 : p.cluster === "BTC" ? 0 : 0.6);
      const isAlt = (p.cluster ?? (p.symbol.startsWith("BTC") ? "BTC" : p.symbol.startsWith("ETH") ? "ETH" : "ALT")) === "ALT";
      const priceImpactPct = (betaBtc * sc.btcShockPct)
        + (betaEth * sc.ethIndependentShockPct)
        + (isAlt ? sc.altShockPct : 0);
      const cashImpact = sign * notional * (priceImpactPct / 100)
        - notional * ((sc.fundingShockPct + sc.liquidityShockPct) / 100);
      total += cashImpact;
      contributions.push({ symbol: p.symbol, cashImpact: Number(cashImpact.toFixed(4)) });
    }
    const lossCash = -total; // positive = loss, negative = gain
    const pct = equity > 0 ? (lossCash / equity) * 100 : 100;
    return {
      scenario: sc,
      projectedLossCash: Number(lossCash.toFixed(4)),
      projectedLossPctOfEquity: Number(pct.toFixed(4)),
      breachesLimit: pct > limitPct,
      contributions,
    };
  });
}

/* -------------------------------------------------------------------------- *
 * Explainable risk vetoes and atomic reservations
 * -------------------------------------------------------------------------- */

export type RiskVeto = {
  rule: string;
  measured: number | string | null;
  threshold: number | string | null;
  relevant: string[];
  estimatedImpact: string;
  timestampMs: number;
  pass: boolean;
};

export type PortfolioRiskConfig = {
  equity: number;
  maxConcurrent: number;
  maxTotalRiskPct: number;
  maxSameSide: number;
  costPerTradePct: number;
  dailyLoss: DailyLossConfig;
  maxBtcBetaExposurePct?: number;
  maxGrossExposurePct?: number;
  maxStressLossPct?: number;
  oneSetupPerSymbol?: boolean;
  stressScenarios?: readonly StressScenario[];
};

export type RiskCandidate = {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  riskCash: number;
  notional: number;
  kind: "OPEN" | "PENDING" | "RESERVATION" | "PARTIAL_FILL";
  pin?: VenuePin;
};

/** Concurrency-safe reservation table keyed by candidate id. */
export class RiskReservationTable {
  private readonly reservations = new Map<string, RiskCandidate>();
  reserve(candidate: RiskCandidate): boolean {
    if (this.reservations.has(candidate.id)) return false;
    this.reservations.set(candidate.id, candidate);
    return true;
  }
  release(id: string): void { this.reservations.delete(id); }
  all(): RiskCandidate[] { return [...this.reservations.values()]; }
  clear(): void { this.reservations.clear(); }
}

/** ALLOW is actionable; REJECT is a failed risk limit; UNKNOWN means mandatory inputs were missing/malformed and is never actionable. */
export type PortfolioRiskStatus = "ALLOW" | "REJECT" | "UNKNOWN";

export type PortfolioRiskDecision = {
  allowed: boolean;
  status: PortfolioRiskStatus;
  vetoes: RiskVeto[];
  /** Names of mandatory risk inputs that were unavailable or malformed. */
  missingInputs: string[];
  killSwitch: KillSwitchState;
  equity: MarkToMarketEquity;
  exposure: PortfolioExposure;
  stress: StressResult[];
};

type StressInputValidation = {
  complete: boolean;
  missing: string[];
  malformed: string[];
};

const finiteArray = (xs: unknown): xs is number[] =>
  Array.isArray(xs) && xs.every((x) => typeof x === "number" && Number.isFinite(x));

/**
 * Mandatory stress-test inputs are validated before they can feed an approval.
 * Missing or malformed data produces an UNKNOWN decision, never a passing gate.
 */
function validateStressInputs(args: {
  series?: readonly ReturnSeries[];
  factors?: FactorSeries;
  positions: readonly OpenMarkPosition[];
  scenarios?: readonly StressScenario[];
  minSamples: number;
}): StressInputValidation {
  const missing: string[] = [];
  const malformed: string[] = [];

  if (args.series === undefined || args.series === null) missing.push("series");
  else if (!Array.isArray(args.series)) malformed.push("series (not an array)");
  if (args.factors === undefined || args.factors === null) missing.push("factors");
  else {
    if (!finiteArray(args.factors.btc)) malformed.push("factors.btc");
    if (!finiteArray(args.factors.eth)) malformed.push("factors.eth");
    if (finiteArray(args.factors.btc) && finiteArray(args.factors.eth)) {
      if (args.factors.btc.length !== args.factors.eth.length) malformed.push("factors.btc/eth length mismatch");
      if (args.factors.btc.length < args.minSamples) missing.push(`factors history (${args.factors.btc.length}/${args.minSamples})`);
    }
  }

  if (Array.isArray(args.series)) {
    if (args.series.length === 0) missing.push("series (empty)");
    for (const s of args.series) {
      if (!s || typeof s.symbol !== "string" || !s.symbol) { malformed.push("series entry without symbol"); continue; }
      if (!finiteArray(s.returns)) { malformed.push(`series[${s.symbol}].returns`); continue; }
      if (s.returns.length < args.minSamples) missing.push(`series[${s.symbol}] history (${s.returns.length}/${args.minSamples})`);
    }
    if (finiteArray(args.factors?.btc) && finiteArray(args.factors?.eth) && Array.isArray(args.series)) {
      for (const s of args.series) {
        if (s && finiteArray(s.returns) && s.returns.length > Math.min(args.factors.btc.length, args.factors.eth.length)) {
          malformed.push(`series[${s.symbol}] longer than factor alignment`);
        }
      }
    }
    const supplied = new Set(args.series.filter((s) => s && typeof s.symbol === "string").map((s) => s.symbol));
    for (const p of args.positions) {
      // Explicit betas are a measured/config input; otherwise the symbol's return series is mandatory.
      if (p.betaBtc === undefined || p.betaEth === undefined || p.betaBtc === null || p.betaEth === null) {
        if (!supplied.has(p.symbol)) missing.push(`series for position ${p.symbol}`);
      }
    }
  }

  if (args.scenarios !== undefined) {
    if (!Array.isArray(args.scenarios) || args.scenarios.length === 0) malformed.push("stressScenarios (empty)");
    else {
      for (const sc of args.scenarios) {
        const fields = ["btcShockPct", "ethIndependentShockPct", "altShockPct", "fundingShockPct", "liquidityShockPct"] as const;
        const bad = fields.filter((f) => typeof sc?.[f] !== "number" || !Number.isFinite(sc[f]));
        if (!sc || typeof sc.id !== "string" || !sc.id || bad.length) malformed.push(`stress scenario ${sc?.id ?? "?"} (${bad.join(", ") || "invalid"})`);
      }
    }
  }

  return { complete: missing.length === 0 && malformed.length === 0, missing: [...new Set(missing)], malformed: [...new Set(malformed)] };
}

export async function decidePortfolioRisk(args: {
  config: PortfolioRiskConfig;
  candidate: RiskCandidate;
  positions: readonly OpenMarkPosition[];
  /** All pending/reserved approvals, including the candidate if already reserved. */
  reservations: RiskCandidate[];
  markInput: MarkToMarketInput;
  killSwitchStore: KillSwitchStore;
  series?: readonly ReturnSeries[];
  factors?: FactorSeries;
  atMs?: number;
}): Promise<PortfolioRiskDecision> {
  const atMs = args.atMs ?? Date.now();
  const { config, candidate } = args;
  const daily = await evaluateDailyLoss(args.markInput, args.killSwitchStore, config.dailyLoss, atMs);

  const positionsById = new Map(args.positions.map((p) => [p.id, p]));
  const commitments = new Map(args.reservations.map((r) => [r.id, r]));
  for (const p of positionsById.values()) commitments.set(p.id, {
    id: p.id, symbol: p.symbol, direction: p.direction, riskCash: p.riskCash,
    notional: p.quantity * p.markPrice, kind: p.pending ? "PENDING" : "OPEN",
  });
  commitments.set(candidate.id, candidate);
  const allCommitments = [...commitments.values()];
  // Model all reserved notional as filled for the stress gate, without adding
  // unrealised P&L to the account before actual fills.
  const projected: OpenMarkPosition[] = allCommitments.map((c) => ({
    id: c.id, symbol: c.symbol, direction: c.direction, riskCash: c.riskCash,
    quantity: c.notional, entryPrice: 1, markPrice: 1,
    betaBtc: positionsById.get(c.id)?.betaBtc, betaEth: positionsById.get(c.id)?.betaEth,
    cluster: positionsById.get(c.id)?.cluster ?? args.series?.find((s) => s.symbol === c.symbol)?.cluster,
  }));
  const stressRequired = config.maxStressLossPct !== undefined || args.positions.length > 0 || config.stressScenarios !== undefined;
  const inputCheck: StressInputValidation = stressRequired
    ? validateStressInputs({
      series: args.series, factors: args.factors, positions: projected,
      scenarios: config.stressScenarios, minSamples: 30,
    })
    : { complete: true, missing: [], malformed: [] };
  const configIssues: string[] = [];
  if (!finite(config.equity) || config.equity <= 0) configIssues.push("config.equity");
  if (!finite(config.dailyLoss?.dailyLossLimitPct) || config.dailyLoss.dailyLossLimitPct <= 0) configIssues.push("config.dailyLoss.dailyLossLimitPct");
  if (config.maxStressLossPct !== undefined && (!finite(config.maxStressLossPct) || config.maxStressLossPct < 0)) configIssues.push("config.maxStressLossPct");
  for (const c of allCommitments) {
    if (!finite(c.riskCash) || c.riskCash <= 0 || !finite(c.notional) || c.notional <= 0) configIssues.push(`commitment ${c.id} sizing`);
  }
  const malformed = [...new Set([...inputCheck.malformed, ...configIssues])];
  const missing = inputCheck.missing;
  const riskDataComplete = missing.length === 0 && malformed.length === 0;

  const canComputePortfolio = riskDataComplete && args.series !== undefined && args.factors !== undefined;
  const exposures = canComputePortfolio
    ? portfolioExposure(projected, args.series!, args.factors!)
    : portfolioExposure([], [], { btc: [], eth: [] });
  const stress = canComputePortfolio
    ? stressPortfolio(projected, exposures, daily.equity.equity,
      config.maxStressLossPct ?? config.dailyLoss.dailyLossLimitPct, config.stressScenarios)
    : [];
  const stressResultsFinite = stress.every((s) => finite(s.projectedLossPctOfEquity) && finite(s.projectedLossCash));
  const stressDataUsable = riskDataComplete && (!stressRequired || (stress.length > 0 && stressResultsFinite));
  const inputProblems: string[] = [
    ...missing.map((m) => `missing ${m}`),
    ...malformed.map((m) => `malformed ${m}`),
    ...(riskDataComplete && stressRequired && !stressDataUsable ? ["malformed stress results"] : []),
  ];

  const vetoes: RiskVeto[] = [];
  const veto = (rule: string, pass: boolean, measured: number | string | null, threshold: number | string | null, relevant: string[], estimatedImpact: string) => {
    vetoes.push({ rule, pass, measured, threshold, relevant, estimatedImpact, timestampMs: atMs });
  };
  const grossNotional = allCommitments.reduce((sum, c) => sum + c.notional, 0);
  const totalRiskPct = config.equity > 0
    ? (allCommitments.reduce((a, c) => a + c.riskCash, 0) / config.equity) * 100 : 100;
  const sameSide = allCommitments.filter((c) => c.direction === candidate.direction).length;
  const maxBtcBeta = config.maxBtcBetaExposurePct ?? 25;
  const projectedBetaPct = config.equity > 0
    ? ((canComputePortfolio ? Math.abs(exposures.btcBetaExposure) : grossNotional * 0.8) / config.equity) * 100 : 100;
  const worstStressPct = stress.length ? Math.max(...stress.map((s) => s.projectedLossPctOfEquity)) : 0;
  const stressLimit = config.maxStressLossPct ?? config.dailyLoss.dailyLossLimitPct;
  const exposureImpact = stressDataUsable ? "" : `Cannot verify exposure/stress: ${inputProblems.join("; ")}`;

  veto("Kill switch", !daily.state.active, daily.state.active ? "ACTIVE" : "INACTIVE", "INACTIVE", [], daily.veto ?? "No active daily loss halt");
  veto("Concurrent commitments", allCommitments.length <= config.maxConcurrent, allCommitments.length, config.maxConcurrent, allCommitments.map((c) => c.id), `Including pending entries and reservations`);
  veto("Total open risk", totalRiskPct <= config.maxTotalRiskPct + 1e-9, Number(totalRiskPct.toFixed(3)), config.maxTotalRiskPct, allCommitments.map((c) => c.id), `${candidate.riskCash.toFixed(2)} additional risk cash`);
  veto("Same-side exposure", config.maxSameSide === 0 || sameSide <= config.maxSameSide, sameSide, config.maxSameSide, allCommitments.filter((c) => c.direction === candidate.direction).map((c) => c.id), "Directional concentration");
  if (config.oneSetupPerSymbol) {
    const sameSymbol = allCommitments.filter((c) => c.symbol.trim().toUpperCase() === candidate.symbol.trim().toUpperCase());
    veto("One position per pair", sameSymbol.length === 1, sameSymbol.length, 1, sameSymbol.map((c) => c.id), "Open positions and reservations share the symbol slot");
  }

  if (!stressDataUsable) {
    veto("Mandatory risk inputs", false, inputProblems.join("; "), "complete finite stress/exposure data", args.positions.map((p) => p.symbol), "Risk decision is UNKNOWN: mandatory stress-test inputs unavailable or malformed");
    veto("Regression beta exposure", false, "UNKNOWN", maxBtcBeta, args.positions.map((p) => p.symbol), exposureImpact);
    veto("Gross exposure", false, "UNKNOWN", config.maxGrossExposurePct ?? null, args.positions.map((p) => p.symbol), exposureImpact);
    veto("BTC/ETH stress budget", false, "UNKNOWN", stressLimit, args.positions.map((p) => p.symbol), exposureImpact);
  } else {
    veto("Regression beta exposure", projectedBetaPct <= maxBtcBeta, Number(projectedBetaPct.toFixed(3)), maxBtcBeta, args.positions.map((p) => p.symbol), "BTC beta-weighted gross exposure including candidate");
    veto("Gross exposure", config.maxGrossExposurePct === undefined || (config.equity > 0 ? ((grossNotional) / config.equity) * 100 : 100) <= config.maxGrossExposurePct,
      config.equity > 0 ? Number((((grossNotional) / config.equity) * 100).toFixed(3)) : 100,
      config.maxGrossExposurePct ?? null, args.positions.map((p) => p.symbol), "Gross notional / equity");
    veto("BTC/ETH stress budget", !stressRequired ? true : stressDataUsable && worstStressPct <= stressLimit,
      stressRequired ? Number(worstStressPct.toFixed(3)) : "NOT_APPLICABLE", stressRequired ? stressLimit : null, args.positions.map((p) => p.symbol),
      stress.length ? `Worst scenario: ${stress.reduce((a, b) => a.projectedLossPctOfEquity > b.projectedLossPctOfEquity ? a : b).scenario.id}` : "No open exposure or stress budget configured");
  }

  const hasUnknownInputs = vetoes.some((v) => !v.pass && v.rule === "Mandatory risk inputs");
  const status: PortfolioRiskStatus = hasUnknownInputs ? "UNKNOWN" : vetoes.every((v) => v.pass) ? "ALLOW" : "REJECT";
  return {
    allowed: status === "ALLOW",
    status,
    vetoes,
    missingInputs: inputProblems,
    killSwitch: daily.state,
    equity: daily.equity,
    exposure: exposures,
    stress,
  };
}
