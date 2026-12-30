/**
 * What the strategy did on real history, in one place, so no page can say something kinder.
 * Replace these numbers only with the result of a newer test. See docs/KAJIAN-STRATEGI.md.
 */
export const EVIDENCE = {
  /** The rules that were tested. A later version starts without evidence. */
  version: "v6",
  timeframe: "15m",
  pairs: 25,
  trades: 1536,
  /** Net result per trade in R, and its 95% range. */
  averageR: -0.139,
  range: [-0.202, -0.065],
  /** The same before fees, slippage and funding. */
  beforeCostsR: 0.016,
  /** Trades in the same direction at other times. */
  randomR: -0.1448,
  winRatePct: 49,
  from: "2025-01-01",
  to: "2026-12-28",
} as const;

/** Was this exact rule set, on this timeframe, the one that was tested? */
export const tested = (timeframe: string, version: string) => version === EVIDENCE.version && timeframe === EVIDENCE.timeframe;

const cents = Math.abs(EVIDENCE.averageR).toFixed(2);

/** One sentence for a signal, in Malay. */
export function evidenceMs(timeframe: string, version: string): string {
  return tested(timeframe, version)
    ? `Dalam ujian ${EVIDENCE.trades.toLocaleString("en-US")} dagangan lalu, strategi ini rugi purata ${cents} USDT bagi setiap 1 USDT yang dirisikokan.`
    : "Versi atau timeframe ini belum lulus ujian. Strategi asal pada carta 15 minit rugi dalam ujian.";
}

/** The same in English, for the pages and messages that are in English. */
export function evidenceEn(timeframe: string, version: string): string {
  return tested(timeframe, version)
    ? `Unproven: lost ${cents}R per trade on average over ${EVIDENCE.trades.toLocaleString("en-US")} past trades. For practice only.`
    : "Unproven: this version or timeframe has not passed a test. For practice only.";
}

/** The graded opportunities (engine/opportunity.ts), measured apart from the strict signals. */
export const OPPORTUNITY_EVIDENCE = { trades: 99_298, averageR: -0.079, grades: { A: -0.037, B: -0.074, C: -0.089 }, from: "2023-07-01", to: "2026-12-28" } as const;
