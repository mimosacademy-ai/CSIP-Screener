/** Deterministic closed-candle BTC guard tests. Run: npm run test:btc */
import { DEFAULT_SETTINGS, type AppSettings } from "../src/lib/config";
import { btcCorrelationGuard, closedReturnCorrelation, type BtcPortfolioPosition } from "../src/lib/engine/btc";
import type { CandleLike } from "../src/lib/indicators/core";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++;
  else { failed++; console.log("  FAIL", name, detail ?? ""); }
};
const H = 3_600_000;
const start = Date.UTC(2026, 0, 1);
const btc: CandleLike[] = Array.from({ length: 320 }, (_, i) => {
  const openTimeMs = start + i * H;
  const close = 100 + i * 0.15 + Math.sin(i / 7) * 0.4;
  const previous = i ? 100 + (i - 1) * 0.15 + Math.sin((i - 1) / 7) * 0.4 : close - 0.1;
  return { openTimeMs, closeTimeMs: openTimeMs + H - 1, open: previous, close, high: Math.max(previous, close) + 0.2, low: Math.min(previous, close) - 0.2, volume: 100, turnover: 10_000 };
});
const scaled = (factor: number): CandleLike[] => btc.map((c, i) => {
  const previous = i ? btc[i - 1].close * factor : c.open * factor;
  const close = c.close * factor;
  return { ...c, open: previous, close, high: Math.max(previous, close) + 0.2, low: Math.min(previous, close) - 0.2 };
});
const asset = scaled(2);
const signalCloseMs = btc[btc.length - 1].closeTimeMs;
const settings: AppSettings = DEFAULT_SETTINGS;
const input = { symbol: "ETHUSDT", direction: "LONG" as const, tf: "1h" as const, assetCandles: asset, btcCandles: btc, signalCloseMs, settings, candidateNotional: 1_000, equity: 10_000 };

const allowed = btcCorrelationGuard(input);
check("aligned closed returns pass with the candidate inside the cap", allowed.decision === "ALLOW" && allowed.samples === 99 && allowed.alignment === "WITH", allowed);
check("candidate beta is notional-weighted", Math.abs((allowed.btcExposurePct ?? 0) - 10) < 1e-8, allowed);

const futureAsset = [...asset, ...Array.from({ length: 20 }, (_, i) => ({ ...asset[asset.length - 1], openTimeMs: signalCloseMs + 1 + i * H, closeTimeMs: signalCloseMs + H + i * H, close: 1 + i }))];
const futureBtc = [...btc, ...Array.from({ length: 20 }, (_, i) => ({ ...btc[btc.length - 1], openTimeMs: signalCloseMs + 1 + i * H, closeTimeMs: signalCloseMs + H + i * H, close: 1000 + i }))];
const future = btcCorrelationGuard({ ...input, assetCandles: futureAsset, btcCandles: futureBtc });
check("future candles cannot change an earlier guard decision", future.decision === allowed.decision && future.correlation === allowed.correlation && future.projectedBtcBeta === allowed.projectedBtcBeta, { allowed, future });

const gap = btcCorrelationGuard({ ...input, btcCandles: btc.filter((_, i) => i !== 250) });
check("a hole in the measured window fails closed", gap.decision === "INSUFFICIENT_DATA" && gap.correlation === null, gap);
const forming = btcCorrelationGuard({ ...input, assetCandles: asset.map((c, i) => i === asset.length - 1 ? { ...c, inProgress: true } : c), btcCandles: btc.map((c, i) => i === btc.length - 1 ? { ...c, inProgress: true } : c) });
check("a forming signal candle is not used", forming.decision === "INSUFFICIENT_DATA", forming);
check("an interval mismatch has no correlation", closedReturnCorrelation(asset, btc, signalCloseMs, 100, H * 2).correlation === null);

const inverse = btc.map((c, i) => {
  const close = 10_000 / c.close;
  const previous = i ? 10_000 / btc[i - 1].close : close;
  return { ...c, open: previous, close, high: Math.max(previous, close), low: Math.min(previous, close) };
});
const low = btcCorrelationGuard({ ...input, assetCandles: inverse });
check("negative correlation is a veto, not missing data", low.decision === "VETO" && low.correlation !== null && low.correlation < 0.2, low);

const position: BtcPortfolioPosition = { symbol: "SOLUSDT", direction: "LONG", notional: 2_000, tf: "1h", assetCandles: asset, btcCandles: btc };
const crowded = btcCorrelationGuard({ ...input, portfolio: [position] });
check("candidate plus same-direction paper beta hits the cap", crowded.decision === "VETO" && Math.abs((crowded.btcExposurePct ?? 0) - 30) < 1e-8, crowded);
const offset = btcCorrelationGuard({ ...input, portfolio: [{ ...position, direction: "SHORT" }] });
check("opposite beta stays in net beta without reducing the same-direction cap", offset.decision === "ALLOW" && offset.projectedBtcBeta < allowed.projectedBtcBeta && Math.abs((offset.btcExposurePct ?? 0) - 10) < 1e-8, offset);
const missingPosition = btcCorrelationGuard({ ...input, portfolio: [{ ...position, assetCandles: asset.slice(0, 10) }] });
check("missing portfolio history fails closed", missingPosition.decision === "INSUFFICIENT_DATA", missingPosition);

const disabled = btcCorrelationGuard({ ...input, settings: { ...settings, risk: { ...settings.risk, btcCorrelation: { ...settings.risk.btcCorrelation, enabled: false } } }, assetCandles: [], btcCandles: [] });
check("disabling the guard leaves the legacy label path untouched", disabled.decision === "ALLOW");
const bitcoin = btcCorrelationGuard({ ...input, symbol: "BTCUSDT", assetCandles: [], btcCandles: [] });
check("Bitcoin itself is not applicable", bitcoin.decision === "NOT_APPLICABLE");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
