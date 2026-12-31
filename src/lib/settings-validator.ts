/**
 * Strict allowlist validator for the settings API.
 *
 * The settings endpoint previously accepted arbitrary JSON and deep-merged it,
 * which allowed a client to inject unexpected keys or out-of-range values into
 * the engine configuration. This validator only permits known keys, coerces
 * types, and clamps numeric ranges.
 */
import { DEFAULT_SETTINGS, FORWARD_GATE_TRADES, OPPORTUNITY_STRATEGIES, isActiveSignalTimeframe, type AppSettings, type Timeframe } from "./config";

const TIMEFRAMES: Timeframe[] = ["5m", "15m", "1h", "4h", "1d"];

function num(v: unknown, min: number, max: number, def: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

function bool(v: unknown, def: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return ["1", "true", "yes", "on"].includes(v.toLowerCase());
  return def;
}

function tf(v: unknown, def: Timeframe): Timeframe {
  return TIMEFRAMES.includes(v as Timeframe) ? (v as Timeframe) : def;
}

function tfArray(v: unknown, def: Timeframe[]): Timeframe[] {
  if (!Array.isArray(v)) return def;
  const out = v.filter((x): x is Timeframe => TIMEFRAMES.includes(x as Timeframe));
  return out.length ? out : def;
}

function numArray(v: unknown, def: [number, number, number]): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) return def;
  const n = v.map((x) => Number(x));
  if (!n.every(Number.isFinite)) return def;
  return [Math.max(0.1, n[0]), Math.max(0.1, n[1]), Math.max(0.1, n[2])];
}

export type SettingsPatch = Partial<AppSettings>;

export function sanitizeSettingsPatch(input: unknown): { patch: SettingsPatch; rejected: string[] } {
  const rejected: string[] = [];
  if (typeof input !== "object" || input === null) return { patch: {}, rejected: ["body must be a JSON object"] };
  const src = input as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const patch: SettingsPatch = {};

  const allow = (key: string) => {
    if (!(key in src)) return false;
    return true;
  };

  if (allow("universeSize")) patch.universeSize = Math.round(num(src.universeSize, 10, 300, d.universeSize));
  if (allow("minTurnover24hUsd")) patch.minTurnover24hUsd = num(src.minTurnover24hUsd, 0, 500_000_000, d.minTurnover24hUsd);
  if (allow("markets") && typeof src.markets === "object" && src.markets !== null) {
    const m = src.markets as Record<string, unknown>;
    const markets = { crypto: bool(m.crypto, d.markets.crypto), stock: bool(m.stock, d.markets.stock), commodity: bool(m.commodity, d.markets.commodity) };
    if (Object.values(markets).some(Boolean)) patch.markets = markets;
    else rejected.push("choose at least one market to scan");
  }
  if (allow("maxMove24hPct")) patch.maxMove24hPct = num(src.maxMove24hPct, 0, 1000, d.maxMove24hPct);
  if (allow("minListingDays")) patch.minListingDays = Math.round(num(src.minListingDays, 0, 365, d.minListingDays));
  if (allow("trailAtr")) patch.trailAtr = num(src.trailAtr, 0, 20, d.trailAtr);
  if (allow("maxOpenPerSide")) patch.maxOpenPerSide = Math.round(num(src.maxOpenPerSide, 0, 100, d.maxOpenPerSide));
  if (allow("scanIntervalSeconds")) patch.scanIntervalSeconds = Math.round(num(src.scanIntervalSeconds, 30, 3600, d.scanIntervalSeconds));
  if (allow("maxPairsPerScan")) patch.maxPairsPerScan = Math.round(num(src.maxPairsPerScan, 1, 500, d.maxPairsPerScan));
  if (allow("scanConcurrency")) patch.scanConcurrency = Math.round(num(src.scanConcurrency, 1, 24, d.scanConcurrency));
  if (allow("universeRefreshSeconds")) patch.universeRefreshSeconds = Math.round(num(src.universeRefreshSeconds, 60, 86400, d.universeRefreshSeconds));
  if (allow("tickIntervalSeconds")) patch.tickIntervalSeconds = Math.round(num(src.tickIntervalSeconds, 5, 3600, d.tickIntervalSeconds));
  if (allow("preferredTimeframe")) {
    const requested = tf(src.preferredTimeframe, d.preferredTimeframe);
    if (!isActiveSignalTimeframe(requested)) rejected.push("The production preferred timeframe must be H1 or H4; use research opt-in for M15");
    patch.preferredTimeframe = isActiveSignalTimeframe(requested) ? requested : d.preferredTimeframe;
  }
  if (allow("signalTimeframes")) {
    const requested = tfArray(src.signalTimeframes, d.signalTimeframes);
    const active = requested.filter(isActiveSignalTimeframe);
    if (active.length !== requested.length) rejected.push("M15 and other research timeframes are not production signal timeframes; use research opt-in instead");
    patch.signalTimeframes = active.length ? active : [...d.signalTimeframes];
  }
  if (allow("emaPeriod")) patch.emaPeriod = Math.round(num(src.emaPeriod, 10, 500, d.emaPeriod));
  if (allow("atrPeriod")) patch.atrPeriod = Math.round(num(src.atrPeriod, 2, 100, d.atrPeriod));
  if (allow("minScore")) patch.minScore = Math.round(num(src.minScore, 0, 100, d.minScore));
  if (allow("minRiskReward")) patch.minRiskReward = num(src.minRiskReward, 0.5, 10, d.minRiskReward);
  if (allow("slAtrBuffer")) patch.slAtrBuffer = num(src.slAtrBuffer, 0, 3, d.slAtrBuffer);
  if (allow("tpR")) patch.tpR = numArray(src.tpR, d.tpR);
  if (allow("maxAtrPctOfPrice")) patch.maxAtrPctOfPrice = num(src.maxAtrPctOfPrice, 0.1, 50, d.maxAtrPctOfPrice);
  if (allow("minAtrPctOfPrice")) patch.minAtrPctOfPrice = num(src.minAtrPctOfPrice, 0, 5, d.minAtrPctOfPrice);
  if (allow("maxStopAtrMultiple")) patch.maxStopAtrMultiple = num(src.maxStopAtrMultiple, 0.5, 20, d.maxStopAtrMultiple);
  if (allow("minStopAtrMultiple")) patch.minStopAtrMultiple = num(src.minStopAtrMultiple, 0, 5, d.minStopAtrMultiple);
  if (allow("maxHoldBars")) patch.maxHoldBars = Math.round(num(src.maxHoldBars, 4, 1000, d.maxHoldBars));
  if (allow("feeRatePct")) patch.feeRatePct = num(src.feeRatePct, 0, 1, d.feeRatePct);
  if (allow("slippagePct")) patch.slippagePct = num(src.slippagePct, 0, 1, d.slippagePct);
  if (allow("fundingReservePct")) patch.fundingReservePct = num(src.fundingReservePct, 0, 1, d.fundingReservePct);
  if (allow("execution") && typeof src.execution === "object" && src.execution !== null) {
    const e = src.execution as Record<string, unknown>;
    const b = d.execution;
    const fees: Record<string, { makerPct: number; takerPct: number }> = {};
    if (e.feesByExchange && typeof e.feesByExchange === "object" && !Array.isArray(e.feesByExchange)) {
      for (const [exchange, value] of Object.entries(e.feesByExchange as Record<string, unknown>)) {
        if (!/^[A-Z0-9_-]{1,40}$/.test(exchange) || typeof value !== "object" || value === null) continue;
        const fee = value as Record<string, unknown>;
        fees[exchange] = {
          makerPct: num(fee.makerPct, 0, 5, b.defaultMakerFeePct),
          takerPct: num(fee.takerPct, 0, 5, b.defaultTakerFeePct),
        };
      }
    }
    patch.execution = {
      feesByExchange: fees,
      defaultMakerFeePct: num(e.defaultMakerFeePct, 0, 5, b.defaultMakerFeePct),
      defaultTakerFeePct: num(e.defaultTakerFeePct, 0, 5, b.defaultTakerFeePct),
      slippageVolatilityMultiplier: num(e.slippageVolatilityMultiplier, 0, 20, b.slippageVolatilityMultiplier),
      slippageSpreadMultiplier: num(e.slippageSpreadMultiplier, 0, 20, b.slippageSpreadMultiplier),
      slippageReferenceVolatilityPct: num(e.slippageReferenceVolatilityPct, 0.001, 100, b.slippageReferenceVolatilityPct),
      slippageReferenceSpreadPct: num(e.slippageReferenceSpreadPct, 0.0001, 10, b.slippageReferenceSpreadPct),
      limitSlippageFactor: num(e.limitSlippageFactor, 0, 10, b.limitSlippageFactor),
      fundingMode: (["HYBRID", "HISTORICAL", "ESTIMATED"].includes(String(e.fundingMode)) ? String(e.fundingMode) : b.fundingMode) as AppSettings["execution"]["fundingMode"],
      missingFundingWindowPct: num(e.missingFundingWindowPct, 0, 5, b.missingFundingWindowPct),
    };
  }
  if (allow("confluence") && typeof src.confluence === "object" && src.confluence !== null) {
    const c = src.confluence as Record<string, unknown>;
    const b = d.confluence;
    patch.confluence = {
      smcWindowBars: Math.round(num(c.smcWindowBars, 0, 20, b.smcWindowBars)),
      vmcWindowBars: Math.round(num(c.vmcWindowBars, 0, 50, b.vmcWindowBars)),
      opposingDivergenceBars: Math.round(num(c.opposingDivergenceBars, 0, 20, b.opposingDivergenceBars)),
      minConfirmations: Math.round(num(c.minConfirmations, 0, 3, b.minConfirmations)),
      emaWarmupBars: Math.round(num(c.emaWarmupBars, 200, 499, b.emaWarmupBars)),
    };
  }
  if (allow("backtestPeriodDays")) patch.backtestPeriodDays = Math.round(num(src.backtestPeriodDays, 7, 365, d.backtestPeriodDays));
  if (allow("backtestEntryTf")) {
    const requested = tf(src.backtestEntryTf, d.backtestEntryTf);
    if (!isActiveSignalTimeframe(requested)) rejected.push("The default backtest timeframe must be H1 or H4; start M15 only as explicit research");
    patch.backtestEntryTf = isActiveSignalTimeframe(requested) ? requested : d.backtestEntryTf;
  }
  if (allow("backtestConcurrency")) patch.backtestConcurrency = Math.round(num(src.backtestConcurrency, 1, 8, d.backtestConcurrency));

  if (allow("scoreWeights") && typeof src.scoreWeights === "object" && src.scoreWeights !== null) {
    const w = src.scoreWeights as Record<string, unknown>;
    const scoreWeights = { ...d.scoreWeights };
    for (const k of Object.keys(scoreWeights) as Array<keyof typeof scoreWeights>) if (k in w) scoreWeights[k] = num(w[k], 0, 100, d.scoreWeights[k]);
    const total = Object.values(scoreWeights).reduce((a, b) => a + b, 0);
    if (Math.abs(total - 100) > 0.01) rejected.push(`score weights must sum to 100 (got ${total.toFixed(1)})`);
    else patch.scoreWeights = scoreWeights;
  }
  if (allow("opportunities") && typeof src.opportunities === "object" && src.opportunities !== null) {
    const o = src.opportunities as Record<string, unknown>;
    const b = d.opportunities;
    const part = (v: unknown) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
    const w = part(o.weights), c = part(o.grades), on = part(o.strategies);
    const weights = Object.fromEntries(Object.entries(b.weights).map(([k, v]) => [k, num(w[k], 0, 100, v)])) as typeof b.weights;
    const grades = { A: Math.round(num(c.A, 0, 100, b.grades.A)), B: Math.round(num(c.B, 0, 100, b.grades.B)), C: Math.round(num(c.C, 0, 100, b.grades.C)) };
    const minStopAtr = num(o.minStopAtr, 0.5, 10, b.minStopAtr);
    const total = Object.values(weights).reduce((a, v) => a + v, 0);
    if (Math.abs(total - 100) > 0.01) rejected.push(`opportunity weights must sum to 100 (got ${total.toFixed(1)})`);
    else if (!(grades.A > grades.B && grades.B > grades.C)) rejected.push("the grades must go down from A to C");
    else patch.opportunities = {
      enabled: bool(o.enabled, b.enabled),
      weights, grades, minStopAtr,
      strategies: Object.fromEntries(OPPORTUNITY_STRATEGIES.map((k) => [k, bool(on[k], b.strategies[k])])) as typeof b.strategies,
      entry: o.entry === "CLOSE" || o.entry === "BREAK" ? o.entry : b.entry,
      entryToleranceAtr: num(o.entryToleranceAtr, 0.05, 2, b.entryToleranceAtr),
      validityCandles: Math.round(num(o.validityCandles, 1, 50, b.validityCandles)),
      cooldownCandles: Math.round(num(o.cooldownCandles, 0, 100, b.cooldownCandles)),
      breakoutBars: Math.round(num(o.breakoutBars, 5, 100, b.breakoutBars)),
      breakoutVolume: num(o.breakoutVolume, 1, 5, b.breakoutVolume),
      stopLookback: Math.round(num(o.stopLookback, 2, 50, b.stopLookback)),
      stopBufferAtr: num(o.stopBufferAtr, 0, 3, b.stopBufferAtr),
      maxStopAtr: Math.max(minStopAtr, num(o.maxStopAtr, 1, 20, b.maxStopAtr)),
      // Without a ceiling on costs a tight stop turns every trade into a fee.
      maxCostShare: num(o.maxCostShare, 0.02, 0.3, b.maxCostShare),
      tpR: numArray(o.tpR, b.tpR),
      trailAtr: num(o.trailAtr, 0, 20, b.trailAtr),
      maxHoldBars: Math.round(num(o.maxHoldBars, 4, 1000, b.maxHoldBars)),
      rsiLow: num(o.rsiLow, 10, 45, b.rsiLow),
      // These come from an approved configuration only.
      skip: b.skip, needs: b.needs, reach: b.reach,
    };
  }
  if (allow("maxSpreadPct")) patch.maxSpreadPct = num(src.maxSpreadPct, 0.005, 1, d.maxSpreadPct);
  if (allow("risk") && typeof src.risk === "object" && src.risk !== null) {
    const r = src.risk as Record<string, unknown>;
    const b = d.risk;
    patch.risk = {
      paperEquity: num(r.paperEquity, 100, 1e8, b.paperEquity),
      // Hard ceiling from the directive: half a percent of simulated equity per position.
      riskPerTradePct: num(r.riskPerTradePct, 0.05, 0.5, b.riskPerTradePct),
      dailyLossLimitPct: num(r.dailyLossLimitPct, 0.5, 20, b.dailyLossLimitPct),
      maxConcurrent: Math.round(num(r.maxConcurrent, 1, 50, b.maxConcurrent)),
      maxTotalRiskPct: num(r.maxTotalRiskPct, 0.5, 20, b.maxTotalRiskPct),
      maxLeverage: num(r.maxLeverage, 1, 50, b.maxLeverage),
      minDepthUsd: num(r.minDepthUsd, 0, 1e8, b.minDepthUsd),
      btcCorrelation: {
        enabled: bool(r.btcCorrelation && typeof r.btcCorrelation === "object" ? (r.btcCorrelation as Record<string, unknown>).enabled : undefined, b.btcCorrelation.enabled),
        lookbackBars: Math.round(num(r.btcCorrelation && typeof r.btcCorrelation === "object" ? (r.btcCorrelation as Record<string, unknown>).lookbackBars : undefined, 10, 1000, b.btcCorrelation.lookbackBars)),
        minSamples: Math.round(num(r.btcCorrelation && typeof r.btcCorrelation === "object" ? (r.btcCorrelation as Record<string, unknown>).minSamples : undefined, 5, 1000, b.btcCorrelation.minSamples)),
        minCorrelation: num(r.btcCorrelation && typeof r.btcCorrelation === "object" ? (r.btcCorrelation as Record<string, unknown>).minCorrelation : undefined, -1, 1, b.btcCorrelation.minCorrelation),
        maxCorrelatedExposurePct: num(r.btcCorrelation && typeof r.btcCorrelation === "object" ? (r.btcCorrelation as Record<string, unknown>).maxCorrelatedExposurePct : undefined, 1, 100, b.btcCorrelation.maxCorrelatedExposurePct),
      },
    };
  }
  if (allow("trader") && typeof src.trader === "object" && src.trader !== null) {
    const t = src.trader as Record<string, unknown>;
    const b = d.trader;
    patch.trader = {
      enabled: bool(t.enabled, b.enabled),
      startEquity: num(t.startEquity, 100, 1e8, b.startEquity),
      riskPct: num(t.riskPct, 0.05, 2, b.riskPct),
      maxOpen: Math.round(num(t.maxOpen, 1, 50, b.maxOpen)),
      dailyLossPct: num(t.dailyLossPct, 0.5, 20, b.dailyLossPct),
      maxDelayMinutes: Math.round(num(t.maxDelayMinutes, 1, 15, b.maxDelayMinutes)),
      minTargetCosts: num(t.minTargetCosts, 0, 100, b.minTargetCosts),
    };
  }
  if (allow("agents") && typeof src.agents === "object" && src.agents !== null) {
    const a = src.agents as Record<string, unknown>;
    const b = d.agents;
    patch.agents = {
      useClaude: bool(a.useClaude, b.useClaude),
      maxDebateRounds: Math.round(num(a.maxDebateRounds, 1, 3, b.maxDebateRounds)),
      callTimeoutMs: Math.round(num(a.callTimeoutMs, 5_000, 120_000, b.callTimeoutMs)),
      dailyBudgetUsd: num(a.dailyBudgetUsd, 0, 100, b.dailyBudgetUsd),
      maxCandidates: Math.round(num(a.maxCandidates, 1, 30, b.maxCandidates)),
    };
  }
  if (allow("lab") && typeof src.lab === "object" && src.lab !== null) {
    const l = src.lab as Record<string, unknown>;
    const b = d.lab;
    patch.lab = {
      enabled: bool(l.enabled, b.enabled), shadow: bool(l.shadow, b.shadow), autoPromote: bool(l.autoPromote, b.autoPromote), autoRollback: bool(l.autoRollback, b.autoRollback),
      // A configuration that has not been watched for four weeks cannot be made to run by lowering a number.
      minShadowDays: Math.round(num(l.minShadowDays, 28, 365, b.minShadowDays)), minShadowTrades: Math.round(num(l.minShadowTrades, 50, 10_000, b.minShadowTrades)), minAhead: num(l.minAhead, 0.7, 0.99, b.minAhead),
    };
  }
  if (allow("operations") && typeof src.operations === "object" && src.operations !== null) {
    const o = src.operations as Record<string, unknown>;
    const b = d.operations;
    patch.operations = { enabled: bool(o.enabled, b.enabled), checkMinutes: Math.round(num(o.checkMinutes, 5, 60, b.checkMinutes)), summaryMinutes: Math.round(num(o.summaryMinutes, 15, 720, b.summaryMinutes)) };
  }
  if (allow("research") && typeof src.research === "object" && src.research !== null) {
    const r = src.research as Record<string, unknown>;
    const b = d.research;
    patch.research = {
      enabled: bool(r.enabled, b.enabled),
      allowM15: bool(r.allowM15, b.allowM15),
      pairs: Math.round(num(r.pairs, 5, 100, b.pairs)),
      unitSeconds: Math.round(num(r.unitSeconds, 15, 3600, b.unitSeconds)),
      unitsPerDay: Math.round(num(r.unitsPerDay, 10, 5000, b.unitsPerDay)),
      dutyPct: Math.round(num(r.dutyPct, 5, 60, b.dutyPct)),
      cooldownDays: Math.round(num(r.cooldownDays, 7, 365, b.cooldownDays)),
    };
  }
  if (allow("learning") && typeof src.learning === "object" && src.learning !== null) {
    const l = src.learning as Record<string, unknown>;
    const b = d.learning;
    patch.learning = {
      minTradesForProposal: Math.round(num(l.minTradesForProposal, 10, 1000, b.minTradesForProposal)),
      minOosTrades: Math.round(num(l.minOosTrades, 10, 1000, b.minOosTrades)),
      // Kept only so older clients can send the field; it cannot weaken the locked gate.
      minForwardTrades: FORWARD_GATE_TRADES,
    };
  }

  if (allow("asi") && typeof src.asi === "object" && src.asi !== null) {
    const a = src.asi as Record<string, unknown>;
    patch.asi = {
      period: Math.round(num(a.period, 2, 100, d.asi.period)),
      smoothing: (["sma", "ema", "rolling_sum"].includes(String(a.smoothing)) ? String(a.smoothing) : d.asi.smoothing) as AppSettings["asi"]["smoothing"],
      limitMoveMode: (["percent", "fixed", "none"].includes(String(a.limitMoveMode)) ? String(a.limitMoveMode) : d.asi.limitMoveMode) as AppSettings["asi"]["limitMoveMode"],
      limitMovePercent: num(a.limitMovePercent, 0.1, 50, d.asi.limitMovePercent),
      limitMoveValue: num(a.limitMoveValue, 0.001, 1000, d.asi.limitMoveValue),
    };
  }

  if (allow("macd") && typeof src.macd === "object" && src.macd !== null) {
    const m = src.macd as Record<string, unknown>;
    patch.macd = {
      fast: Math.round(num(m.fast, 2, 100, d.macd.fast)),
      slow: Math.round(num(m.slow, 3, 200, d.macd.slow)),
      signal: Math.round(num(m.signal, 2, 50, d.macd.signal)),
    };
  }

  if (allow("smc") && typeof src.smc === "object" && src.smc !== null) {
    const s = src.smc as Record<string, unknown>;
    patch.smc = {
      swingLen: Math.round(num(s.swingLen, 2, 20, d.smc.swingLen)),
      sweepWindow: Math.round(num(s.sweepWindow, 1, 100, d.smc.sweepWindow)),
      obLookback: Math.round(num(s.obLookback, 2, 50, d.smc.obLookback)),
      requireFVG: bool(s.requireFVG, d.smc.requireFVG),
      fvgWindow: Math.round(num(s.fvgWindow, 1, 50, d.smc.fvgWindow)),
      minBodyATR: num(s.minBodyATR, 0.1, 5, d.smc.minBodyATR),
      minBodyRatio: num(s.minBodyRatio, 0.1, 1, d.smc.minBodyRatio),
      useEMAFilter: bool(s.useEMAFilter, d.smc.useEMAFilter),
      cooldownBars: Math.round(num(s.cooldownBars, 0, 100, d.smc.cooldownBars)),
      atrLength: Math.round(num(s.atrLength, 2, 50, d.smc.atrLength)),
    };
  }

  if (allow("alerts") && typeof src.alerts === "object" && src.alerts !== null) {
    const a = src.alerts as Record<string, unknown>;
    patch.alerts = {
      enabled: bool(a.enabled, d.alerts.enabled),
      minAlertScore: Math.round(num(a.minAlertScore, 0, 100, d.alerts.minAlertScore)),
      notifyTp1: bool(a.notifyTp1, d.alerts.notifyTp1),
      notifyTp2: bool(a.notifyTp2, d.alerts.notifyTp2),
      notifyTp3: bool(a.notifyTp3, d.alerts.notifyTp3),
      notifySl: bool(a.notifySl, d.alerts.notifySl),
      notifyInvalidation: bool(a.notifyInvalidation, d.alerts.notifyInvalidation),
      telegram: bool(a.telegram, d.alerts.telegram),
      staleScanMinutes: Math.round(num(a.staleScanMinutes, 0, 1440, d.alerts.staleScanMinutes)),
      dailyBackup: bool(a.dailyBackup, d.alerts.dailyBackup),
    };
  }

  // Anything else is rejected and reported, never silently merged.
  const known = new Set([
    "exchange", "allowProviderFailover", // no longer used; older backups still hold them
    "universeSize", "minTurnover24hUsd", "scanIntervalSeconds", "maxPairsPerScan",
    "scanConcurrency", "universeRefreshSeconds", "tickIntervalSeconds", "preferredTimeframe", "signalTimeframes",
    "emaPeriod", "atrPeriod", "minScore", "minRiskReward", "slAtrBuffer", "tpR", "maxAtrPctOfPrice", "minAtrPctOfPrice",
    "maxStopAtrMultiple", "minStopAtrMultiple", "maxHoldBars", "feeRatePct", "slippagePct", "fundingReservePct", "execution", "confluence", "backtestPeriodDays", "backtestEntryTf", "backtestConcurrency",
    "scoreWeights", "opportunities", "maxSpreadPct", "risk", "trader", "agents", "learning", "research", "operations", "asi", "macd", "smc", "alerts", "markets", "maxMove24hPct", "minListingDays", "trailAtr", "maxOpenPerSide",
  ]);
  for (const k of Object.keys(src)) {
    if (!known.has(k)) rejected.push(`unknown setting rejected: ${k}`);
  }

  return { patch, rejected };
}
