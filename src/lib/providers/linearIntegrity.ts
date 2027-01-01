import { TF_MS, type Timeframe } from "@/lib/config";
import type { Candle, QuantityRules } from "./types";

/** Binance USD-M and Bybit linear use exact UTC interval boundaries. */
export function soundUtcCandle(c: Candle, tf: Timeframe): boolean {
  const step = TF_MS[tf];
  return Number.isSafeInteger(c.openTimeMs) && c.openTimeMs >= 0 && c.openTimeMs % step === 0
    && c.closeTimeMs === c.openTimeMs + step - 1
    && [c.open, c.high, c.low, c.close].every((x) => Number.isFinite(x) && x > 0)
    && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close)
    && [c.volume, c.turnover].every((x) => Number.isFinite(x) && x >= 0);
}

/** Bound queries to closed bucket opens. A response fetched before a boundary cannot confirm that bar. */
export function lastClosedOpen(tf: Timeframe, atMs: number): number {
  const step = TF_MS[tf];
  return Math.floor(atMs / step) * step - step;
}

export function quantityRules(step: unknown, min: unknown, max: unknown, minNotional?: unknown): QuantityRules | undefined {
  const [s, lo, hi, usd] = [step, min, max, minNotional].map(Number);
  if (![s, lo, hi].every((x) => Number.isFinite(x) && x > 0) || hi < lo) return undefined;
  if (minNotional !== undefined && !(Number.isFinite(usd) && usd > 0)) return undefined;
  return { step: s, min: lo, max: hi, ...(minNotional !== undefined ? { minNotional: usd } : {}) };
}

/** Round down only; satisfying a venue minimum must never increase account risk. */
export function executableQuantity(quantity: number, price: number, rules: QuantityRules | undefined): number | null {
  if (!rules || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) return null;
  const steps = Math.floor(Math.min(quantity, rules.max) / rules.step);
  if (!Number.isSafeInteger(steps) || steps < 1) return null;
  const rounded = Number((steps * rules.step).toPrecision(15));
  if (rounded > quantity || rounded > rules.max || rounded < rules.min || rounded * price < (rules.minNotional ?? 0)) return null;
  return rounded;
}
