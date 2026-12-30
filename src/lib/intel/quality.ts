/**
 * What is known about a signal, in five parts that are never added into one number: how complete the setup is,
 * how such setups have done, whether the entry is still worth taking, whether it fits the limits, and whether the
 * data can be trusted. The order of the list stays the rule score's; a part explains it, and does not change it.
 */
import type { Snapshot } from "@/lib/agents/types";
import type { AppSettings } from "@/lib/config";
import { roundTripCostPct } from "@/lib/engine/trade";

export type Level = "GOOD" | "FAIR" | "POOR" | "UNKNOWN";
export type Part = { key: "SETUP" | "STATISTICS" | "EXECUTION" | "RISK" | "DATA"; label: string; level: Level; facts: string[] };

/** Results of the same rules in comparable conditions. */
export type Record_ = { trades: number; expectancy: number | null; low: number | null; source: string } | null;

export type QualityInput = {
  setup: Pick<Snapshot["setup"], "score" | "rating" | "gates" | "missing" | "entry" | "stop" | "tp1" | "netRr" | "stopAtr">;
  direction: string;
  flow: Pick<NonNullable<Snapshot["flow"]>, "spreadPct" | "depthUsd"> | null;
  problems: string[];
  /** Live price, or null when there is none that is fresh. */
  price: number | null;
  priceAgeMs: number | null;
  validity: string | null;
  risk: { allowed: boolean; overLimit: boolean; failed: string[] } | null;
  record: Record_;
};

/** Trades of comparable setups before their average means anything. */
export const RECORD_MIN = 30;
const r = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}R`;

export function qualityOf(q: QualityInput, s: AppSettings): { parts: Part[]; reason: string } {
  const { setup } = q;
  const parts: Part[] = [];
  const add = (key: Part["key"], label: string, level: Level, facts: Array<string | null>) => parts.push({ key, label, level, facts: facts.filter((f): f is string => f !== null) });

  const failing = setup.gates.filter((g) => !g.pass).map((g) => g.name);
  add("SETUP", "Setup", failing.length ? "POOR" : setup.score >= 80 ? "GOOD" : "FAIR", [
    `Rule score ${setup.score} of 100, rating ${setup.rating}. It is not a chance of winning.`,
    failing.length ? `Not met: ${failing.join(", ")}` : `All ${setup.gates.length} conditions are met`,
  ]);

  const rec = q.record;
  const enough = rec !== null && rec.trades >= RECORD_MIN && rec.expectancy !== null;
  add("STATISTICS", "Past results", !enough ? "UNKNOWN" : (rec.low ?? -1) > 0 ? "GOOD" : (rec.expectancy as number) > 0 ? "FAIR" : "POOR", [
    !rec || !rec.trades ? "No comparable trades yet" : `${rec.trades} comparable trades (${rec.source})${rec.expectancy === null ? "" : `, ${r(rec.expectancy)} each after costs`}`,
    enough && rec.low !== null ? `The low end of the likely range is ${r(rec.low)}` : null,
    enough ? null : `${RECORD_MIN} are needed before the average says anything`,
  ]);

  const riskPerUnit = setup.stop === null ? null : Math.abs(setup.entry - setup.stop);
  const costShare = riskPerUnit ? (setup.entry * roundTripCostPct(s)) / 100 / riskPerUnit : null;
  const sign = q.direction === "LONG" ? 1 : -1;
  const moved = q.price !== null && riskPerUnit ? (sign * (q.price - setup.entry)) / riskPerUnit : null;
  const gone = ["ENTRY MISSED", "EXPIRED", "INVALIDATED", "CANCELLED", "CLOSED"].includes(q.validity ?? "");
  add("EXECUTION", "Entry now", gone ? "POOR" : q.price === null ? "UNKNOWN" : (costShare ?? 1) > 0.25 || Math.abs(moved ?? 9) > 0.5 ? "POOR" : (costShare ?? 1) > 0.15 || Math.abs(moved ?? 9) > 0.25 ? "FAIR" : "GOOD", [
    q.validity ? `Entry: ${q.validity.toLowerCase()}` : null,
    moved === null ? "There is no live price" : `Price is ${Math.abs(moved).toFixed(2)}R ${moved >= 0 ? "past" : "short of"} the planned entry`,
    costShare === null ? null : `Costs take ${(costShare * 100).toFixed(0)}% of the risk`,
    q.flow?.spreadPct == null ? null : `Spread ${q.flow.spreadPct.toFixed(3)}%`,
  ]);

  add("RISK", "Risk", !q.risk ? "UNKNOWN" : q.risk.allowed ? "GOOD" : q.risk.overLimit ? "FAIR" : "POOR", [
    !q.risk ? "The risk manager has not judged it" : q.risk.allowed ? "Every limit is met" : q.risk.overLimit ? `The paper account is full: ${q.risk.failed.join(", ")}` : `Vetoed: ${q.risk.failed.join(", ")}`,
    setup.stopAtr === null ? null : `Stop ${setup.stopAtr.toFixed(2)} ATR away`,
    setup.netRr === null ? null : `${setup.netRr.toFixed(2)}R at the last target after costs`,
  ]);

  const stale = q.priceAgeMs === null || q.priceAgeMs > 60_000;
  add("DATA", "Data", q.problems.length ? "POOR" : setup.missing.length || stale ? "FAIR" : "GOOD", [
    q.problems.length ? q.problems.join("; ") : "Candles were complete when it was judged",
    setup.missing.length ? `Not supplied by the exchange: ${setup.missing.join(", ")}` : null,
    stale ? "The live price is missing or old" : `Live price ${Math.round((q.priceAgeMs as number) / 1000)} s old`,
  ]);

  const weak = parts.filter((p) => p.level === "POOR").map((p) => p.label.toLowerCase());
  const reason = `Placed by rating ${setup.rating} and score ${setup.score}, less points for missing or old data${weak.length ? `. Weak on: ${weak.join(", ")}` : ""}.`;
  return { parts, reason };
}
