/** The market as a whole: how many charts are in each regime, and when Bitcoin's regime changes. Reads what the scan has computed. */
import type { Timeframe } from "@/lib/config";
import { emit } from "./orchestrator";
import { type MarketRegime, regimeGroup, REGIMES, type RegimeState } from "./regime";

export type Breadth = { charts: number; counts: Partial<Record<MarketRegime, number>>; bullPct: number; bearPct: number; aboveEmaPct: number | null; lean: "BULL" | "BEAR" | "MIXED" };

export function breadthOf(charts: Array<{ regime: MarketRegime; emaSide: number }>): Breadth {
  const n = charts.length;
  const counts = Object.fromEntries(REGIMES.map((r) => [r, charts.filter((c) => c.regime === r).length]).filter(([, k]) => k)) as Breadth["counts"];
  const pct = (k: number) => (n ? Math.round((k / n) * 100) : 0);
  const side = (g: string) => pct(charts.filter((c) => regimeGroup(c.regime) === g).length);
  const known = charts.filter((c) => c.emaSide !== 0);
  const [bullPct, bearPct] = [side("BULL"), side("BEAR")];
  return {
    charts: n, counts, bullPct, bearPct, aboveEmaPct: known.length ? Math.round((known.filter((c) => c.emaSide > 0).length / known.length) * 100) : null,
    lean: bullPct >= 50 && bullPct >= 2 * bearPct ? "BULL" : bearPct >= 50 && bearPct >= 2 * bullPct ? "BEAR" : "MIXED",
  };
}

export type MarketState = { at: number; exchange: string; btc: Partial<Record<Timeframe, RegimeState>>; breadth: Partial<Record<Timeframe, Breadth>> };
const g = globalThis as typeof globalThis & { __market?: MarketState | null };
export const marketNow = () => g.__market ?? null;

/** Takes the reading of a finished scan. A change of Bitcoin's regime since the last one is an event of its own. */
export function observeMarket(next: MarketState): void {
  const before = g.__market;
  g.__market = next;
  for (const [tf, now] of Object.entries(next.btc) as Array<[Timeframe, RegimeState]>) {
    const old = before?.btc[tf];
    if (old && old.regime !== now.regime && before.exchange === next.exchange) {
      emit("REGIME_CHANGED", `BTCUSDT:${tf}:${now.closeMs}`, `BTCUSDT ${tf}`, { from: old.regime, to: now.regime, confidence: now.confidence, evidence: now.evidence });
    }
  }
}
