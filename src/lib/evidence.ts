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

/** The same rules on longer candles: 100 OKX pairs, June 2024 to December 2026 (docs/KAJIAN-STRATEGI.md, study 5). Neither passed. */
/** The same figures for a page: trades, net result per trade and where they come from. */
export const LONGER_EVIDENCE = [
  { timeframe: "1h", trades: 2508, averageR: -0.04, note: "rugi selepas kos" },
  { timeframe: "4h", trades: 192, averageR: 0.17, note: "sampel kecil dari 2021 hingga 2024, masih boleh berlaku secara kebetulan" },
] as const;
const LONGER: Record<string, { ms: string; en: string }> = {
  "1h": { ms: "Pada carta 1 jam strategi ini belum lulus ujian: ia rugi purata 0.04 USDT bagi setiap 1 USDT yang dirisikokan dalam 2,508 dagangan lalu.", en: "Unproven: on 1h it lost 0.04R per trade on average over 2,508 past trades. For practice only." },
  "4h": { ms: "Pada carta 4 jam strategi ini belum lulus ujian: 192 dagangan dari 2021 hingga 2024 untung purata 0.17 USDT bagi setiap 1 USDT yang dirisikokan, tetapi itu masih boleh berlaku secara kebetulan.", en: "Unproven: on 4h it made 0.17R per trade over 192 trades from 2021 to 2024, which can still be chance. For practice only." },
};
const longer = (timeframe: string, version: string) => (version === EVIDENCE.version && Object.hasOwn(LONGER, timeframe) ? LONGER[timeframe] : null);

/** One sentence for a signal, in Malay. */
export function evidenceMs(timeframe: string, version: string): string {
  return tested(timeframe, version)
    ? `Dalam ujian ${EVIDENCE.trades.toLocaleString("en-US")} dagangan lalu, strategi ini rugi purata ${cents} USDT bagi setiap 1 USDT yang dirisikokan.`
    : (longer(timeframe, version)?.ms ?? "Versi atau timeframe ini belum lulus ujian. Strategi asal pada carta 15 minit rugi dalam ujian.");
}

/** The same in English, for the pages and messages that are in English. */
export function evidenceEn(timeframe: string, version: string): string {
  return tested(timeframe, version)
    ? `Unproven: lost ${cents}R per trade on average over ${EVIDENCE.trades.toLocaleString("en-US")} past trades. For practice only.`
    : (longer(timeframe, version)?.en ?? "Unproven: this version or timeframe has not passed a test. For practice only.");
}

/**
 * The graded opportunities (engine/opportunity.ts) of each timeframe with the settings in use, 1 January to 28 December 2026,
 * the 50 most traded pairs, after costs. Measured apart from the strict signals. docs/KAJIAN-STRATEGI.md, study 6.
 */
export const OPPORTUNITY_EVIDENCE = {
  "15m": { trades: 50009, averageR: -0.082 },
  "1h": { trades: 16514, averageR: -0.031 },
  "4h": { trades: 4413, averageR: 0 },
} as const;
