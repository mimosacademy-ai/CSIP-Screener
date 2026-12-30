/** The paper account by group, and whether the score can be read as a chance. Pure arithmetic on stored trades. */
import { calibrate, metrics, type T } from "@/lib/research/stats";
import type { MarketRegime } from "./regime";

export type Closed = { symbol: string; tf: string; direction: string; version: string; rating: string; score: number; regime: string; atrRank: number | null; openedAt: number; closedAt: number; r: number; riskPct: number; confirmations: string };
export const GROUPS = {
  timeframe: (t: Closed) => t.tf, side: (t: Closed) => t.direction, regime: (t: Closed) => t.regime, version: (t: Closed) => t.version, rating: (t: Closed) => t.rating, pair: (t: Closed) => t.symbol,
  score: (t: Closed) => `${Math.floor(t.score / 5) * 5} to ${Math.floor(t.score / 5) * 5 + 4}`,
  volatility: (t: Closed) => (t.atrRank === null ? "Unknown" : t.atrRank >= 0.8 ? "High" : t.atrRank <= 0.2 ? "Low" : "Normal"),
  indicators: (t: Closed) => t.confirmations,
} as const;
export type GroupKey = keyof typeof GROUPS;

const asT = (t: Closed): T & { score: number } => ({ symbol: t.symbol, long: t.direction === "LONG", at: t.openedAt, exit: t.closedAt, r: t.r, risk: t.riskPct, hold: (t.closedAt - t.openedAt) / 3_600_000, regime: t.regime as MarketRegime, score: t.score });

export function performanceOf(list: Closed[], costPct: number) {
  const all = list.map(asT);
  const groups = Object.fromEntries((Object.keys(GROUPS) as GroupKey[]).map((g) => [g, [...new Set(list.map(GROUPS[g]))].map((name) => {
    const m = metrics(list.filter((t) => GROUPS[g](t) === name).map(asT), costPct);
    return { name, trades: m.trades, expectancy: m.expectancy, winRate: m.winRate };
  }).sort((a, b) => b.trades - a.trades).slice(0, 12)])) as Record<GroupKey, Array<{ name: string; trades: number; expectancy: number; winRate: number | null }>>;
  return { total: metrics(all, costPct), groups, calibration: calibrate(all) };
}
