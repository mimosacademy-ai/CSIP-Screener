/** V3 mark-to-market kill switch, regression beta, pending orders and stress tests. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import {
  markToMarket, evaluateDailyLoss, resetKillSwitch, MemoryKillSwitchStore,
  regressionBeta, portfolioExposure, stressPortfolio, decidePortfolioRisk,
  RiskReservationTable, utcDayStartMs, type OpenMarkPosition,
} from "../src/lib/v3/portfolioRisk";

const t = suite("V3 portfolio risk and mark-to-market kill switch");

const position = (over: Partial<OpenMarkPosition> = {}): OpenMarkPosition => ({
  id: "p1", symbol: "BTCUSDT", direction: "LONG", quantity: 1, entryPrice: 100, markPrice: 95,
  entryFee: 2, exitFee: 2, accruedFunding: 1, estimatedExitCost: 1.5, riskCash: 100,
  cluster: "BTC", ...over,
});

const mtm = markToMarket({
  dayStartEquity: 10_000, realisedPnlUtcDay: -50,
  positions: [position()],
});
t.check("MTM includes realised + unrealised PnL, fees, funding and estimated exit costs",
  near(mtm.unrealisedPnl, -5) && near(mtm.entryFees, 2) && near(mtm.exitFees, 2)
  && near(mtm.accruedFunding, 1) && near(mtm.estimatedExitCosts, 1.5)
  && near(mtm.equity, 10_000 - 50 - 5 - 2 - 2 - 1 - 1.5), mtm);
t.check("MTM applies FX conversion", markToMarket({ dayStartEquity: 1000, realisedPnlUtcDay: 0, positions: [position({ quoteCurrency: "USD" })], fxToAccount: { USD: 2 } }).equity === 1000 - 2 * (5 + 2 + 2 + 1 + 1.5));
t.check("pending orders contribute notional but no unrealised PnL", markToMarket({ dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [position({ pending: true, filledFraction: 0 })] }).unrealisedPnl === 0);
t.check("daily boundary is 00:00 UTC", utcDayStartMs(Date.UTC(2027, 4, 6, 13, 45)) === Date.UTC(2027, 4, 6));

// Persistent kill switch
const store = new MemoryKillSwitchStore();
const config = { dailyLossLimitPct: 2, intradayDrawdownLimitPct: 3, resetAuthorisation: "ops-token", recoveryEquityPctOfDayStart: 99 };
const at = Date.UTC(2027, 4, 6, 12);
const first = await evaluateDailyLoss({
  dayStartEquity: 10_000, realisedPnlUtcDay: 0,
  positions: [position({ markPrice: 70, quantity: 10, riskCash: 300 })],
}, store, config, at);
t.check("unrealised mark-to-market loss activates kill switch", first.newlyActivated && first.state.active && first.veto !== null, first);
const second = await evaluateDailyLoss({ dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] }, store, config, at + 1000);
t.check("duplicate activation protection preserves original event", !second.newlyActivated && second.state.activatedAtMs === first.state.activatedAtMs);
const nextDay = await evaluateDailyLoss({ dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] }, store, config, at + 86_400_000);
t.check("new UTC day does NOT auto-disable kill switch", nextDay.state.active);
let refused = false;
try { await resetKillSwitch(store, { authorisedBy: "wrong", reason: "test", currentEquity: 10_000, dayStartEquity: 10_000 }, config); } catch { refused = true; }
t.check("reset requires exact authorisation", refused);
refused = false;
try { await resetKillSwitch(store, { authorisedBy: "ops-token", reason: "test", currentEquity: 9_000, dayStartEquity: 10_000 }, config); } catch { refused = true; }
t.check("reset requires equity recovery condition", refused);
const cleared = await resetKillSwitch(store, { authorisedBy: "ops-token", reason: "restarted with fresh round", currentEquity: 10_000, dayStartEquity: 10_000 }, config);
t.check("explicit authorised reset clears state and records audit fields", !cleared.active && cleared.resetAuthorisedBy === "ops-token" && cleared.resetAtMs !== null);

// Regression beta, covariance, residual correlation
const n = 120;
const btc: number[] = [], eth: number[] = [], btcAsset: number[] = [], altA: number[] = [], altB: number[] = [];
for (let i = 0; i < n; i++) {
  const b = Math.sin(i / 7) * 0.01 + ((i % 5) - 2) * 0.002;
  const e = Math.cos(i / 5) * 0.012 + ((i % 3) - 1) * 0.003;
  const idioA = Math.sin(i / 3) * 0.004;
  const idioB = Math.sin(i / 3 + 0.7) * 0.004;
  btc.push(b); eth.push(e);
  btcAsset.push(1.2 * b + 0.1 * e);
  altA.push(0.8 * b + 0.6 * e + idioA);
  altB.push(0.7 * b + 0.5 * e + idioB);
}
const est = regressionBeta(altA, { btc, eth });
t.check("OLS recovers BTC and ETH betas", est !== null && near(est.betaBtc, 0.8, 0.05) && near(est.betaEth, 0.6, 0.05), est);
t.check("insufficient aligned samples return null", regressionBeta(altA.slice(0, 10), { btc, eth }, 30) === null);
const exp = portfolioExposure([
  position({ id: "BTC", symbol: "BTCUSDT", cluster: "BTC", markPrice: 100 }),
  position({ id: "ALT1", symbol: "ALTUSDT", cluster: "ALT", markPrice: 100 }),
], [
  { symbol: "ALTUSDT", returns: altA, cluster: "ALT" },
  { symbol: "BTCUSDT", returns: btcAsset, cluster: "BTC" },
], { btc, eth });
t.check("portfolio exposure computes gross/net and beta-weighted exposure", exp.grossNotional === 200 && exp.netNotional === 200 && exp.btcBetaExposure > 100);
t.check("covariance matrix and residual correlation computed", Object.keys(exp.covariance).length > 0 && exp.residualCorrelation >= 0, exp);
const altExp = portfolioExposure([position({ id: "ALT1", symbol: "ALTUSDT", cluster: "ALT" })], [{ symbol: "ALTUSDT", returns: altA }], { btc, eth });
t.check("BTC beta is estimated by regression, not correlation x notional", near(altExp.regressions.ALTUSDT.betaBtc, 0.8, 0.05));

// Stress testing
const stressed = stressPortfolio([
  position({ id: "BTC", symbol: "BTCUSDT", cluster: "BTC", markPrice: 100, quantity: 10 }),
  position({ id: "ALT", symbol: "ALTUSDT", cluster: "ALT", markPrice: 100, quantity: 10, betaBtc: 0.8, betaEth: 0.6 }),
], exp, 10_000, 4);
t.check("eight configurable BTC/ETH/alt/funding/liquidity shocks evaluated", stressed.length === 8);
t.check("BTC downside stress produces a positive loss and flags breach", stressed.find((s) => s.scenario.id === "BTC_DOWN_20")!.projectedLossPctOfEquity > 4 && stressed.find((s) => s.scenario.id === "BTC_DOWN_20")!.breachesLimit);
t.check("ETH independent shock affects ETH exposure", stressed.find((s) => s.scenario.id === "ETH_DOWN_INDEPENDENT")!.projectedLossCash > 0 && stressed.find((s) => s.scenario.id === "ETH_DOWN_INDEPENDENT")!.projectedLossPctOfEquity > 0);
t.check("stress assumptions are documented, not forecasts", stressed.every((s) => s.scenario.assumptions.length > 10));

// Atomic reservations, pending orders and explainable vetoes
const table = new RiskReservationTable();
const cand = { id: "c1", symbol: "ETHUSDT", direction: "LONG" as const, riskCash: 150, notional: 10_000, kind: "RESERVATION" as const };
t.check("reservations are atomic per id", table.reserve(cand) && !table.reserve(cand));
const risk = await decidePortfolioRisk({
  config: { equity: 10_000, maxConcurrent: 2, maxTotalRiskPct: 0.5, maxSameSide: 1, costPerTradePct: 0.2, dailyLoss: { dailyLossLimitPct: 2 }, maxStressLossPct: 10 },
  candidate: cand,
  positions: [position({ id: "open1", quantity: 1, riskCash: 100 })],
  reservations: [cand],
  markInput: { dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [position()] },
  killSwitchStore: new MemoryKillSwitchStore(),
  series: [{ symbol: "ALTUSDT", returns: altA }],
  factors: { btc, eth },
});
t.check("pending/reserved commitments consume risk budget", !risk.allowed && risk.vetoes.some((v) => v.rule === "Total open risk" && !v.pass));
t.check("every veto carries rule, measured, threshold, relevant and timestamp", risk.vetoes.every((v) => v.rule && v.threshold !== undefined && Array.isArray(v.relevant) && v.timestampMs > 0));
t.check("same-side veto is explained", risk.vetoes.some((v) => v.rule === "Same-side exposure" && !v.pass));
const allowed = await decidePortfolioRisk({
  config: { equity: 10_000, maxConcurrent: 4, maxTotalRiskPct: 2, maxSameSide: 2, costPerTradePct: 0.2, dailyLoss: { dailyLossLimitPct: 2 } },
  candidate: { ...cand, riskCash: 50, notional: 1666 },
  positions: [], reservations: [],
  markInput: { dayStartEquity: 10_000, realisedPnlUtcDay: 0, positions: [] },
  killSwitchStore: new MemoryKillSwitchStore(),
});
t.check("clean portfolio with small candidate is allowed", allowed.allowed && !allowed.killSwitch.active);
t.done();
