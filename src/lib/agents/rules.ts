/**
 * The rule engine of the five analysts. Each reads only its own view of the snapshot
 * and turns readings into votes; confidence is how one-sided the votes are. These are
 * real calculations on real data, and they run whether or not Claude is available.
 */
import type { AppSettings } from "@/lib/config";
import { regimeSide, type Regime } from "@/lib/engine/regime";
import { canonicalRegime } from "@/lib/regimes";
import { at, viewFor } from "./roles";
import type { AnalystId, Assessment, Evidence, Snapshot, Stance } from "./types";

type Vote = { field: string; meaning: string; side: number; weight: number };

/** Net vote needed before an analyst takes a side. */
const LEAN = 0.25;
const word = (n: number) => (n > 0 ? "bullish" : n < 0 ? "bearish" : "neutral");
export const stanceOf = (side: number): Stance => (side > 0 ? "LONG" : side < 0 ? "SHORT" : "NEUTRAL");
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

class Tally {
  votes: Vote[] = [];
  concerns: string[] = [];
  expected = 0;
  constructor(readonly view: Record<string, unknown>) {}
  num(field: string): number | null {
    const v = at(this.view, field);
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  text(field: string): string | null {
    const v = at(this.view, field);
    return typeof v === "string" ? v : null;
  }
  /** `side` returns -1 to 1. A missing reading lowers confidence instead of counting as neutral. */
  read(field: string, weight: number, side: (v: number) => number, meaning: (v: number, s: number) => string) {
    this.expected += weight;
    const v = this.num(field);
    if (v === null) return;
    const s = Math.max(-1, Math.min(1, side(v)));
    this.votes.push({ field, side: s, weight, meaning: meaning(v, s) });
  }
  regime(field: string, weight: number, whose: string) {
    this.expected += weight;
    const v = this.text(field) as Regime | null;
    if (!v || v === "UNKNOWN") return;
    this.votes.push({ field, side: regimeSide(v), weight, meaning: `${whose} is ${v.toLowerCase().replace(/_/g, " ")}` });
  }
  result(agent: AnalystId, output: Record<string, unknown>, wouldChange: string[], reject?: string): Assessment {
    const known = this.votes.reduce((a, v) => a + v.weight, 0);
    const net = known ? this.votes.reduce((a, v) => a + v.side * v.weight, 0) / known : 0;
    const coverage = this.expected ? known / this.expected : 0;
    const stance: Stance = reject ? "REJECT" : Math.abs(net) >= LEAN && coverage >= 0.5 ? stanceOf(net) : "NEUTRAL";
    const evidence: Evidence[] = [...this.votes]
      .sort((a, b) => Math.abs(b.side * b.weight) - Math.abs(a.side * a.weight))
      .slice(0, 6)
      .map((v) => ({ field: v.field, value: at(this.view, v.field) as Evidence["value"], meaning: v.meaning, supports: stanceOf(v.side) }));
    if (coverage < 1) this.concerns.push(`${Math.round((1 - coverage) * 100)}% of the readings are missing`);
    const against = this.votes.filter((v) => v.side * net < 0).sort((a, b) => b.weight - a.weight).slice(0, 2);
    if (stance === "LONG" || stance === "SHORT") for (const v of against) this.concerns.push(v.meaning);
    const lead = (stance === "LONG" || stance === "SHORT" ? evidence : []).filter((e) => e.supports === stance).slice(0, 2).map((e) => e.meaning);
    return {
      agent, stance,
      confidence: reject ? 90 : clamp(coverage * (stance === "NEUTRAL" ? 50 : 50 + 50 * Math.abs(net))),
      summary: reject ?? (lead.length ? `Leans ${stance === "LONG" ? "long" : "short"}: ${lead.join("; ")}.` : "The readings do not favour a side."),
      evidence, concerns: this.concerns, wouldChange, output,
    };
  }
}

const upDown = (v: number, s: number, what: string) => `${what} ${word(s)}`;

function market(view: Record<string, unknown>): Assessment {
  const t = new Tally(view);
  t.regime("market.btc.regime4h", 3, "Bitcoin on H4");
  t.read("market.btc.side4h", 2, Math.sign, (v, s) => upDown(v, s, "Bitcoin's side of EMA200 on H4 is"));
  t.regime("market.btc.regime1h", 2, "Bitcoin on H1");
  t.regime("market.eth.regime4h", 1, "Ether on H4");
  t.regime("frames.4h.regime", 2, "This pair on H4");
  t.regime("frames.1h.regime", 2, "This pair on H1");
  const rank = t.num("frames.1h.features.atrRank");
  const volatility = rank === null ? "UNKNOWN" : rank >= 0.8 ? "EXPANDING" : rank <= 0.2 ? "CONTRACTING" : "NORMAL";
  if (volatility === "EXPANDING") t.concerns.push("Volatility on H1 is near the top of its recent range");
  const pairRegime = canonicalRegime(t.text("frames.1h.regime"));
  // A single disorderly market vetoes every setup. If the reading is absent,
  // fail closed too: an unnamed regime is not a safe market.
  const wild = pairRegime === "HIGH_VOLATILITY_ANOMALY" || pairRegime === "UNKNOWN";
  return t.result("MARKET", { regime: t.text("frames.1h.regime") ?? "UNKNOWN", volatility }, ["Bitcoin closing on the other side of EMA200 on H4", "A change of regime on H1"],
    wild ? pairRegime === "UNKNOWN" ? "The pair's H1 regime is unavailable, so volatility cannot be judged." : "The pair is in disorderly volatility; do not take a setup." : undefined);
}

function technical(view: Record<string, unknown>): Assessment {
  const t = new Tally(view);
  for (const [f, w, name] of [["15m", 1, "M15"], ["1h", 0.7, "H1"]] as const) {
    t.read(`frames.${f}.features.emaStack`, 2 * w, Math.sign, (v, s) => (v === 0 ? `EMA 20, 50 and 200 are mixed on ${name}` : upDown(v, s, `EMA 20, 50 and 200 are stacked on ${name}:`)));
    t.read(`frames.${f}.features.slopeAtr`, 1 * w, (v) => v, (v, s) => upDown(v, s, `EMA50 slope on ${name} is`));
    t.read(`frames.${f}.macdHistogram`, 1.5 * w, Math.sign, (v, s) => upDown(v, s, `MACD on ${name} is`));
    t.read(`frames.${f}.waveTrend`, 1.5 * w, Math.sign, (v, s) => upDown(v, s, `WaveTrend momentum on ${name} is`));
    t.read(`frames.${f}.asiAboveAverage`, 1 * w, Math.sign, (v, s) => upDown(v, s, `ASI on ${name} is`));
    t.read(`frames.${f}.features.rsi`, 1 * w, (v) => (v > 75 ? -0.5 : v < 25 ? 0.5 : (v - 50) / 15), (v) => `RSI on ${name} is ${v.toFixed(0)}`);
  }
  const stretch = t.num("frames.15m.features.stretchAtr");
  const timing = stretch === null ? "UNKNOWN" : Math.abs(stretch) > 2.5 ? "LATE" : Math.abs(stretch) > 1.5 ? "STRETCHED" : "ON_TIME";
  if (timing !== "ON_TIME" && stretch !== null) t.concerns.push(`Price is ${Math.abs(stretch).toFixed(1)} ATR from EMA20 on M15`);
  return t.result("TECHNICAL", { timing }, ["MACD and WaveTrend crossing the other way on M15", "EMA20 crossing EMA50 on H1"]);
}

function smartMoney(view: Record<string, unknown>): Assessment {
  const t = new Tally(view);
  for (const [f, w, name] of [["15m", 3, "M15"], ["1h", 2, "H1"], ["4h", 2, "H4"]] as const) t.read(`frames.${f}.structure`, w, Math.sign, (v, s) => upDown(v, s, `Structure on ${name} is`));
  t.read("frames.15m.features.rangePos", 1.5, (v) => (0.5 - v) * 2, (v) => `Price sits at ${(v * 100).toFixed(0)}% of the last swing range, the ${v <= 0.5 ? "discount" : "premium"} half`);
  t.expected += 1.5;
  const swing = t.text("frames.15m.features.swing");
  if (swing && swing !== "UNKNOWN") {
    t.votes.push({ field: "frames.15m.features.swing", weight: 1.5, side: swing === "HH_HL" ? 1 : swing === "LH_LL" ? -1 : 0, meaning: swing === "HH_HL" ? "Swings are making higher highs and higher lows" : swing === "LH_LL" ? "Swings are making lower highs and lower lows" : "Swings are mixed" });
  }
  const invalidation = t.num("setup.invalidation");
  if (invalidation === null) t.concerns.push("No structural level proves this idea wrong");
  if (at(view, "setup.changeOfCharacter") === true) t.concerns.push("The break is a change of character, so the new trend is young");
  return t.result("SMART_MONEY", { invalidation, swingHigh: t.num("frames.15m.swingHigh"), swingLow: t.num("frames.15m.swingLow"), lastBreak: t.text("frames.15m.lastBreak") }, ["A change of character the other way on M15", "Price closing beyond the invalidation level"]);
}

function orderFlow(view: Record<string, unknown>, s: AppSettings): Assessment {
  const t = new Tally(view);
  t.read("frames.15m.features.volumeBalance", 3, (v) => v * 2, (v, d) => upDown(v, d, "Volume of the last ten M15 candles is"));
  t.read("frames.1h.features.volumeBalance", 1.5, (v) => v * 2, (v, d) => upDown(v, d, "Volume of the last ten H1 candles is"));
  t.read("flow.imbalance", 1, (v) => v, (v, d) => upDown(v, d, "The order book is"));
  // Crowded funding leans against the crowd.
  t.read("flow.fundingRate", 1, (v) => (Math.abs(v) > 0.0003 ? -Math.sign(v) : 0), (v) => `Funding is ${(v * 100).toFixed(4)}% per interval`);
  const spread = t.num("flow.spreadPct");
  const depth = t.num("flow.depthUsd");
  const volume = t.num("frames.15m.features.relVolume");
  if (volume !== null && volume < 0.7) t.concerns.push(`Volume is ${volume.toFixed(2)} times its average`);
  if (t.num("flow.openInterestUsd") === null) t.concerns.push("Open interest is not available from this exchange");
  const reject = spread === null || depth === null ? "There is no usable order book, so execution cannot be judged."
    : spread > s.maxSpreadPct ? `The spread of ${spread.toFixed(3)}% is above the ${s.maxSpreadPct}% limit.`
    : depth < s.risk.minDepthUsd ? `Only ${Math.round(depth).toLocaleString("en-US")} USDT rests near the price.` : undefined;
  return t.result("ORDER_FLOW", { liquidity: reject ? "POOR" : "GOOD", relativeVolume: volume, spreadPct: spread, depthUsd: depth }, ["Volume rising on the other side", "Spread or depth getting worse"], reject);
}

function timeframes(view: Record<string, unknown>, direction: string): Assessment {
  const t = new Tally(view);
  const conflicts: string[] = [];
  const sign = direction === "LONG" ? 1 : -1;
  let points = 0;
  for (const [f, w, name] of [["1d", 4, "1D"], ["4h", 3, "H4"], ["1h", 2, "H1"], ["15m", 1, "M15"]] as const) {
    t.read(`frames.${f}.emaSide`, w * 0.6, Math.sign, (v, s) => upDown(v, s, `Side of EMA200 on ${name} is`));
    t.read(`frames.${f}.structure`, w * 0.4, Math.sign, (v, s) => upDown(v, s, `${name} structure is`));
    const lean = (t.num(`frames.${f}.emaSide`) ?? 0) * 0.6 + (t.num(`frames.${f}.structure`) ?? 0) * 0.4;
    points += w * (0.5 + (sign * lean) / 2);
    if (sign * lean < 0) conflicts.push(name);
  }
  if (conflicts.length) t.concerns.push(`${conflicts.join(", ")} ${conflicts.length > 1 ? "point" : "points"} against this ${direction.toLowerCase()}`);
  return t.result("TIMEFRAMES", { alignment: Math.round(points * 10), conflicts, countertrend: conflicts.includes("1D") }, ["H4 changing structure", "1D closing on the other side of EMA200"]);
}

export function assessByRules(agent: AnalystId, snapshot: Snapshot, s: AppSettings): Assessment {
  const view = viewFor(agent, snapshot);
  switch (agent) {
    case "MARKET":
      return market(view);
    case "TECHNICAL":
      return technical(view);
    case "SMART_MONEY":
      return smartMoney(view);
    case "ORDER_FLOW":
      return orderFlow(view, s);
    case "TIMEFRAMES":
      return timeframes(view, snapshot.direction);
  }
}

/**
 * V3 microstructure evidence for the analyst panel. Each entry names its
 * independent evidence family; a missing or stale feed is reported as missing
 * rather than given a neutral directional vote.
 */
export function v3MicrostructureEvidence(micro: import("@/lib/v3/types").MicrostructureFeatures | null | undefined): Array<{ family: string; side: number | null; detail: string; quality: string }> {
  if (!micro) return [];
  const read = (family: string, value: number | null, status: string, scale = 1) => ({
    family,
    side: value === null || status !== "OK" ? null : Math.max(-1, Math.min(1, value * scale)),
    detail: value === null ? `${family}: feed unavailable (${status})` : `${family} reading ${value.toFixed(3)} (${status})`,
    quality: status,
  });
  return [
    read("DERIVATIVES_POSITIONING", micro.openInterest?.alignedChangePct ?? null, micro.openInterest?.observation.status ?? "UNSUPPORTED", 1 / 5),
    read("AGGRESSOR_FLOW", micro.takerFlow?.imbalance ?? null, micro.takerFlow?.observation.status ?? "UNSUPPORTED"),
    read("CVD", micro.cvd?.cvdSlope ?? null, micro.cvd?.observation.status ?? "UNSUPPORTED"),
    read("FUNDING_BASIS", micro.basis?.percentageBasis ?? null, micro.basis?.observation.status ?? "UNSUPPORTED", 1 / 0.5),
    read("LIQUIDATION_STRESS", micro.liquidations?.imbalance ?? null, micro.liquidations?.observation.status ?? "UNSUPPORTED"),
  ];
}
