/**
 * Where every pair went in one scan, from the exchange's list to a signal. Pure: the scanner fills it in, and it
 * is stored with the scan, so that "no signal" can always be told apart from "not looked at".
 */
import type { CandidateEvaluation } from "./signal";
import type { Excluded, Held } from "./universe";

export type FrameQuality = { stale: boolean; gaps: number };
export type PairReading = {
  symbol: string; tf: string;
  /** Null when the chart could not be read at all; `error` then says why. */
  rec: Pick<CandidateEvaluation, "setup" | "gates"> | null;
  error: string | null;
  /** Every frame the strategy needs, by timeframe. A missing one is not in the list. */
  frames: Record<string, FrameQuality>;
  needed: string[];
};

export type Diagnostics = {
  /** Charts read, and what became of them. Each chart is counted in exactly one of the four. */
  charts: number; analysed: number; insufficient: number; errors: number; outdated: number;
  /** Charts whose every needed frame ends on its newest closed candle and has no hole. */
  fresh: number;
  /** For each condition, the charts whose closest side fails it. One chart can fail several. */
  failing: Record<string, number>;
  /** Charts that fail this condition and no other. */
  onlyFailing: Record<string, number>;
  problems: Array<{ symbol: string; tf: string; reason: string }>;
};

/** Too few candles is a fact about a young coin; anything else that stops a reading is a fault. */
const TOO_FEW = /closed bars available|Not enough candles/;

export function diagnose(readings: PairReading[]): Diagnostics {
  const out: Diagnostics = { charts: readings.length, analysed: 0, insufficient: 0, errors: 0, outdated: 0, fresh: 0, failing: {}, onlyFailing: {}, problems: [] };
  const problem = (r: PairReading, reason: string) => out.problems.push({ symbol: r.symbol, tf: r.tf, reason: reason.slice(0, 160) });
  for (const r of readings) {
    if (!r.rec) {
      const reason = r.error ?? "No candles";
      if (TOO_FEW.test(reason)) out.insufficient++;
      else out.errors++;
      problem(r, reason);
      continue;
    }
    const absent = r.needed.filter((t) => !r.frames[t]);
    const old = r.needed.filter((t) => r.frames[t]?.stale || r.frames[t]?.gaps);
    if (!absent.length && !old.length) out.fresh++;
    const data = r.rec.gates.find((g) => g.name === "Data");
    if (data && !data.pass) {
      out.insufficient++;
      problem(r, data.reason);
      continue;
    }
    if (absent.length) {
      // A frame can be missing because the coin is young or because it could not be read.
      if (r.error && !TOO_FEW.test(r.error)) out.errors++;
      else out.insufficient++;
      problem(r, r.error ?? `No ${absent.join(", ")} candles`);
      continue;
    }
    if (old.length) {
      out.outdated++;
      problem(r, `${old.join(", ")} candles are not up to date`);
      continue;
    }
    out.analysed++;
    const failing = r.rec.gates.filter((g) => !g.pass).map((g) => g.name);
    for (const name of failing) out.failing[name] = (out.failing[name] ?? 0) + 1;
    if (failing.length === 1) out.onlyFailing[failing[0]] = (out.onlyFailing[failing[0]] ?? 0) + 1;
  }
  out.problems = out.problems.slice(0, 40);
  return out;
}

/** Stored with each scan. */
export type ScanReport = Diagnostics & {
  target: number; discovered: number; eligible: number; monitored: number; excluded: Excluded; held: Held;
  /** SMC triggers on either side; those that met every condition; and what was done with them. */
  candidates: { raw: number; ready: number; onHold: number; judged: number; notJudged: number; approved: number; rejected: number; waiting: number; noData: number; published: number };
  /** Where the candles of this scan came from. */
  sources: Record<string, number>;
  /** From the close of the newest candle to its reading. Only for scans that found a new candle. */
  closeToReadingMs: number | null;
  slowestChartMs: number;
};

/** A setup that only misses points may still get them from the order book, so it is judged like a full one. */
export const mustJudge = (c: Pick<CandidateEvaluation, "setup" | "gates">) => c.setup || c.gates.every((g) => g.pass || g.name === "Minimum score");
