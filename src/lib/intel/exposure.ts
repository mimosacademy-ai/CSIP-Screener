/**
 * How many separate bets the open signals really are. Longs on ten coins that move together are one large
 * long. This informs; the hard limits in agents/risk.ts are what refuses a trade.
 */
export type Held = { symbol: string; direction: string; riskPct: number };
export type Exposure = {
  positions: number; totalRiskPct: number;
  /** Risk of the group when moves together are counted: equal to the total when everything moves as one. */
  effectiveRiskPct: number;
  /** Separate bets the group is worth, 1 to the number of positions. */
  independentBets: number;
  strongest: { a: string; b: string; correlation: number } | null;
  level: "LOW" | "ELEVATED" | "HIGH"; note: string;
};

/** Correlation of the last returns of two close series that end on the same candle. Null with under 30 in common. */
export function correlation(a: Array<{ openTimeMs: number; close: number }>, b: Array<{ openTimeMs: number; close: number }>): number | null {
  const other = new Map(b.map((c) => [c.openTimeMs, c.close]));
  const x: number[] = [], y: number[] = [];
  let last: [number, number] | null = null;
  for (const c of a) {
    const o = other.get(c.openTimeMs);
    if (o === undefined) continue;
    if (last) { x.push(Math.log(c.close / last[0])); y.push(Math.log(o / last[1])); }
    last = [c.close, o];
  }
  if (x.length < 30) return null;
  const mean = (v: number[]) => v.reduce((p, q) => p + q, 0) / v.length;
  const [mx, my] = [mean(x), mean(y)];
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** `correlate` answers null for a pair it cannot compare; that pair is then taken to move together. */
export function exposureOf(held: Held[], correlate: (a: string, b: string) => number | null): Exposure {
  const total = held.reduce((a, h) => a + h.riskPct, 0);
  let variance = 0;
  let strongest: Exposure["strongest"] = null;
  held.forEach((p, i) => held.forEach((q, j) => {
    const rho = i === j ? 1 : (correlate(p.symbol, q.symbol) ?? 1);
    const together = rho * (p.direction === q.direction ? 1 : -1);
    variance += p.riskPct * q.riskPct * together;
    if (i < j && (!strongest || together > strongest.correlation)) strongest = { a: p.symbol, b: q.symbol, correlation: together };
  }));
  const effective = Math.sqrt(Math.max(0, variance));
  // With equal risks this is the count itself for unrelated pairs and one for pairs that move as one.
  const independentBets = held.length ? Math.max(1, Math.min(held.length, effective > 0 ? (total / effective) ** 2 : held.length)) : 0;
  const level = held.length < 2 || effective < 0.75 ? "LOW" : effective < 1.25 ? "ELEVATED" : "HIGH";
  return {
    positions: held.length, totalRiskPct: total, effectiveRiskPct: effective, independentBets, strongest, level,
    note: held.length < 2 ? "Fewer than two open signals" : `${held.length} open signals behave like ${independentBets.toFixed(1)} separate ones`,
  };
}
