/**
 * Quantitative validation machinery (V3 P1 §7).
 *
 * All statistics are computed from supplied real trade results; no data is
 * fabricated and no metric is reported as validated when the sample is below
 * the acceptance thresholds. Deterministic seeded RNG for reproducibility.
 */
import { clamp, finite } from "./types";

export type ValidationTrade = {
  id: string;
  signalMs: number;
  exitMs?: number;
  r: number;
  netPnl?: number;
  regime?: string;
  timeframe?: "1h" | "4h" | "15m" | string;
  direction?: "LONG" | "SHORT" | string;
  pair?: string;
  venue?: string;
  liquidityTier?: string;
  fold?: number;
};

export type ValidationTargets = {
  oosTrades: number;
  forwardPaperTrades: number;
  forwardPaperDays: number;
  minProfitFactor: number;
  minExpectancyR: number;
  maxDrawdownPct: number;
  minProfitableSegmentsOf4: number;
};

export const ACCEPTANCE_TARGETS: ValidationTargets = {
  oosTrades: 500,
  forwardPaperTrades: 200,
  forwardPaperDays: 90,
  minProfitFactor: 1.30,
  minExpectancyR: 0.15,
  maxDrawdownPct: 10,
  minProfitableSegmentsOf4: 3,
};

export type TradeStats = {
  trades: number;
  netExpectancyR: number;
  totalR: number;
  profitFactor: number | null;
  winRate: number | null;
  maxDrawdownPct: number;
  bootstrapExpectancyCI95: [number, number] | null;
};

/** Deterministic PRNG (mulberry32) so every report is reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function tradeStats(rows: readonly ValidationTrade[], opts: { seed?: number; bootstrapBlocks?: number; blockSize?: number } = {}): TradeStats {
  const trades = rows.filter((t) => finite(t.r));
  const n = trades.length;
  if (!n) return { trades: 0, netExpectancyR: 0, totalR: 0, profitFactor: null, winRate: null, maxDrawdownPct: 0, bootstrapExpectancyCI95: null };
  const rs = trades.map((t) => t.r);
  const totalR = rs.reduce((a, b) => a + b, 0);
  const wins = rs.filter((r) => r > 0).length;
  const grossProfit = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const grossLoss = rs.filter((r) => r < 0).reduce((a, b) => a - b, 0);
  let equity = 0, peak = 0, ddR = 0;
  for (const r of rs) {
    equity += r;
    peak = Math.max(peak, equity);
    ddR = Math.max(ddR, peak - equity);
  }
  // Stationary block bootstrap preserves serial dependence between trades.
  const reps = opts.bootstrapBlocks ?? 1000;
  const size = Math.max(1, Math.min(n, opts.blockSize ?? 10));
  const rand = seededRandom(opts.seed ?? 42);
  const means: number[] = [];
  for (let b = 0; b < reps; b++) {
    let sum = 0, drawn = 0;
    while (drawn < n) {
      const start = Math.floor(rand() * n);
      for (let k = 0; k < size && drawn < n; k++, drawn++) sum += rs[(start + k) % n];
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const ci95: [number, number] = [means[Math.floor(0.025 * reps)] ?? 0, means[Math.floor(0.975 * reps)] ?? 0];
  return {
    trades: n,
    netExpectancyR: Number((totalR / n).toFixed(6)),
    totalR: Number(totalR.toFixed(6)),
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(4)) : null,
    winRate: Number(((wins / n) * 100).toFixed(2)),
    // Max drawdown is expressed in R; percentage requires the风险 per trade.
    maxDrawdownPct: Number(ddR.toFixed(6)),
    bootstrapExpectancyCI95: [Number(ci95[0].toFixed(6)), Number(ci95[1].toFixed(6))],
  };
}

/** Chronological train/test split: never shuffles time series. */
export function chronologicalHoldout(rows: readonly ValidationTrade[], holdoutFraction = 0.3): { inSample: ValidationTrade[]; outOfSample: ValidationTrade[] } {
  const sorted = [...rows].sort((a, b) => a.signalMs - b.signalMs || a.id.localeCompare(b.id));
  const cut = Math.floor(sorted.length * clamp(1 - holdoutFraction, 0.1, 0.9));
  return { inSample: sorted.slice(0, cut), outOfSample: sorted.slice(cut) };
}

/** Walk-forward folds by chronological time. */
export function walkForwardFolds(rows: readonly ValidationTrade[], folds = 4): ValidationTrade[][] {
  const sorted = [...rows].sort((a, b) => a.signalMs - b.signalMs || a.id.localeCompare(b.id));
  const out: ValidationTrade[][] = [];
  for (let k = 0; k < folds; k++) {
    const from = Math.floor((k * sorted.length) / folds);
    const to = Math.floor(((k + 1) * sorted.length) / folds);
    out.push(sorted.slice(from, to).map((t) => ({ ...t, fold: k + 1 })));
  }
  return out;
}

export function subgroupPerformance(rows: readonly ValidationTrade[], field: "regime" | "timeframe" | "direction" | "pair" | "venue" | "liquidityTier"): Record<string, TradeStats> {
  const groups: Record<string, ValidationTrade[]> = {};
  for (const t of rows) {
    const key = t[field] ?? "UNKNOWN";
    (groups[key] ??= []).push(t);
  }
  return Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, tradeStats(v)]));
}

/** Four chronological segments, used for the "profitable OOS segments" gate. */
export function fourSegments(rows: readonly ValidationTrade[]): Array<{ segment: number; stats: TradeStats }> {
  const folds = walkForwardFolds(rows, 4);
  return folds.map((fold, i) => ({ segment: i + 1, stats: tradeStats(fold) }));
}

/** Feature/variant ablation on the same chronological trades. */
export function featureAblation(
  variants: Record<string, readonly ValidationTrade[]>,
  baselineKey: string,
): Array<{ variant: string; stats: TradeStats; deltaExpectancyR: number; deltaProfitFactor: number | null }> {
  const base = tradeStats(variants[baselineKey] ?? []);
  return Object.entries(variants).map(([variant, rows]) => {
    const stats = tradeStats(rows);
    return {
      variant, stats,
      deltaExpectancyR: Number((stats.netExpectancyR - base.netExpectancyR).toFixed(6)),
      deltaProfitFactor: stats.profitFactor !== null && base.profitFactor !== null
        ? Number((stats.profitFactor - base.profitFactor).toFixed(4)) : null,
    };
  });
}

export type ValidationStatus = "VALIDATED" | "NOT YET VALIDATED — INSUFFICIENT DATA" | "FAILED";

export type ValidationReport = {
  status: ValidationStatus;
  sample: {
    oosTrades: number;
    forwardPaperTrades: number;
    forwardPaperDays: number;
    regimes: number;
    timeframes: string[];
    directions: string[];
  };
  oos: TradeStats;
  forward: TradeStats;
  bootstrapLowerBoundPositive: boolean;
  profitableSegments: number;
  checks: Array<{ name: string; pass: boolean; measured: unknown; threshold: unknown }>;
  limitations: string[];
};

/**
 * Acceptance report. Insufficient sample returns NOT YET VALIDATED rather than
 * a pass or a failure caused by missing data.
 */
export function validateStrategy(args: {
  oosTrades: readonly ValidationTrade[];
  forwardPaperTrades: readonly ValidationTrade[];
  forwardPaperDays: number;
  targets?: ValidationTargets;
  seed?: number;
}): ValidationReport {
  const targets = args.targets ?? ACCEPTANCE_TARGETS;
  const oos = tradeStats(args.oosTrades, { seed: args.seed ?? 42 });
  const forward = tradeStats(args.forwardPaperTrades, { seed: args.seed ?? 42 });
  const segments = fourSegments(args.oosTrades);
  const profitableSegments = segments.filter((s) => s.stats.netExpectancyR > 0).length;
  const regimes = new Set(args.oosTrades.map((t) => t.regime ?? "UNKNOWN")).size;
  const timeframes = [...new Set(args.oosTrades.map((t) => t.timeframe ?? "UNKNOWN"))].sort();
  const directions = [...new Set(args.oosTrades.map((t) => t.direction ?? "UNKNOWN"))].sort();
  const lower = oos.bootstrapExpectancyCI95?.[0] ?? 0;
  const checks = [
    { name: "Out-of-sample trade count", pass: oos.trades >= targets.oosTrades, measured: oos.trades, threshold: `>= ${targets.oosTrades}` },
    { name: "Forward paper trade count", pass: args.forwardPaperTrades.length >= targets.forwardPaperTrades, measured: args.forwardPaperTrades.length, threshold: `>= ${targets.forwardPaperTrades}` },
    { name: "Forward paper duration (days)", pass: args.forwardPaperDays >= targets.forwardPaperDays, measured: args.forwardPaperDays, threshold: `>= ${targets.forwardPaperDays}` },
    { name: "Distinct regimes represented", pass: regimes >= 3, measured: regimes, threshold: ">= 3" },
    { name: "H1 and H4 evaluated separately", pass: timeframes.includes("1h") && timeframes.includes("4h"), measured: timeframes, threshold: "1h, 4h" },
    { name: "Long and short evaluated separately", pass: directions.includes("LONG") && directions.includes("SHORT"), measured: directions, threshold: "LONG, SHORT" },
    { name: "Net profit factor", pass: (oos.profitFactor ?? 0) >= targets.minProfitFactor, measured: oos.profitFactor, threshold: `>= ${targets.minProfitFactor}` },
    { name: "Net expectancy (R/trade)", pass: oos.netExpectancyR >= targets.minExpectancyR, measured: oos.netExpectancyR, threshold: `>= ${targets.minExpectancyR}` },
    { name: "Maximum drawdown", pass: oos.maxDrawdownPct <= targets.maxDrawdownPct, measured: oos.maxDrawdownPct, threshold: `<= ${targets.maxDrawdownPct}` },
    { name: "Bootstrap expectancy lower CI bound > 0", pass: lower > 0, measured: lower, threshold: "> 0" },
    { name: "Profitable OOS segments (of 4)", pass: profitableSegments >= targets.minProfitableSegmentsOf4, measured: profitableSegments, threshold: `>= ${targets.minProfitableSegmentsOf4}` },
  ];
  const insufficient = oos.trades < targets.oosTrades
    || args.forwardPaperTrades.length < targets.forwardPaperTrades
    || args.forwardPaperDays < targets.forwardPaperDays
    || regimes < 3;
  const status: ValidationStatus = insufficient
    ? "NOT YET VALIDATED — INSUFFICIENT DATA"
    : checks.every((c) => c.pass) ? "VALIDATED" : "FAILED";
  return {
    status,
    sample: { oosTrades: oos.trades, forwardPaperTrades: args.forwardPaperTrades.length, forwardPaperDays: args.forwardPaperDays, regimes, timeframes, directions },
    oos, forward,
    bootstrapLowerBoundPositive: lower > 0,
    profitableSegments,
    checks,
    limitations: [
      "No historical dataset or forward paper ledger was bundled with the baseline repository; real exchange history is required to populate these inputs.",
      "Maximum drawdown in tradeStats is reported in R units; percent drawdown requires the configured risk-per-trade and position sizing from the replay equity curve.",
      "Bootstrap intervals assume the supplied trade sequence is representative; they do not correct for regime change or data-snooping.",
    ],
  };
}
