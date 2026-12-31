/** One answer for the Research page. It reads what other parts have stored or hold in memory; nothing is computed for it alone. */
import { and, desc, eq, inArray } from "drizzle-orm";
import { onlyOverLimit, type RiskCheck } from "@/lib/agents/risk";
import type { Snapshot } from "@/lib/agents/types";
import { db } from "@/db";
import { improvementProposals, marketSnapshots, paperTrades, researchExperiments, riskDecisions, signalCandidates, strategyVersions } from "@/db/schema";
import type { Timeframe } from "@/lib/config";
import { getCandles } from "@/lib/engine/candles";
import { getEffectiveSettings } from "@/lib/engine/presets";
import { schedulerInfo } from "@/lib/engine/scheduler";
import { roundTripCostPct } from "@/lib/engine/trade";
import { rankedSignals, systemHealth } from "@/lib/queries";
import type { Judgement } from "@/lib/research/judge";
import type { RegimeFinding } from "@/lib/research/adaptive";
import { experiments, holdReason, researchClock } from "@/lib/research/runner";
import { correlation, exposureOf } from "./exposure";
import { marketNow } from "./market";
import { type Closed, performanceOf } from "./performance";
import { qualityOf, type Record_, RECORD_MIN } from "./quality";
import { rollbackAdvice } from "./rollback";

type Result = {
  running?: { trades: number; expectancy: number | null; low: number | null }; choice?: { key: string | null; reason: string }; finalPart?: string; judgement?: Judgement; regimes?: RegimeFinding[];
  ranked?: Array<{ key: string; train: { trades: number; expectancy: number }; validation: { trades: number; expectancy: number } }>;
  candidate?: { trades: number; expectancy: number }; ahead?: number | null; days?: unknown[];
} | null;

async function closedTrades(): Promise<Closed[]> {
  const rows = await db.select({ p: paperTrades, rating: signalCandidates.rating, score: signalCandidates.score, frames: marketSnapshots.data })
    .from(paperTrades).innerJoin(signalCandidates, eq(signalCandidates.signalId, paperTrades.signalId)).leftJoin(marketSnapshots, eq(marketSnapshots.id, signalCandidates.snapshotId))
    .where(eq(paperTrades.status, "CLOSED")).orderBy(desc(paperTrades.closedAt)).limit(1_000);
  return rows.map(({ p, rating, score, frames }) => {
    const snap = frames as Snapshot | null;
    return {
      symbol: p.symbol, tf: p.tf, direction: p.direction, version: p.strategyVersion, rating, score, regime: snap?.basis?.regime?.regime ?? p.regime ?? "UNKNOWN", atrRank: snap?.frames[p.tf as Timeframe]?.features.atrRank ?? null,
      openedAt: (p.openedAt as Date).getTime(), closedAt: (p.closedAt as Date).getTime(), r: p.realizedR ?? 0, riskPct: (Math.abs(p.plannedEntry - p.plannedStop) / p.plannedEntry) * 100,
      confirmations: snap?.setup.gates.filter((g) => /^(Ultimate|VuManChu|EMA|MACD|ASI)/.test(g.name) && g.pass && !g.reason.includes("(not required)")).map((g) => g.name.replace("VuManChu ", "").replace("Ultimate ", "").replace(/\(.*\)/, "")).join(" + ") || "Not recorded",
    };
  });
}

/** Comparable results for one signal: its own version and timeframe on paper, or the research on that timeframe while paper has too few. */
function recordFor(tf: string, version: string, closed: Closed[], tested: Map<string, NonNullable<NonNullable<Result>["running"]>>): Record_ {
  const own = closed.filter((t) => t.tf === tf && t.version === version);
  const paper = { trades: own.length, expectancy: own.length ? own.reduce((a, t) => a + t.r, 0) / own.length : null, low: null, source: "paper account" };
  const history = tested.get(`${version}:${tf}`);
  return own.length >= RECORD_MIN || !history ? paper : { ...history, source: "history, without its last part" };
}

export async function intelligence() {
  const s = await getEffectiveSettings();
  const [signals, closed, list, proposals, [active], rollback, health] = await Promise.all([
    rankedSignals({ status: "OPEN", limit: 12 }), closedTrades(), experiments(12),
    db.select({ versionId: improvementProposals.versionId, stage: strategyVersions.stage, hypothesis: improvementProposals.hypothesis, at: improvementProposals.createdAt }).from(improvementProposals).innerJoin(strategyVersions, eq(strategyVersions.id, improvementProposals.versionId)).where(inArray(strategyVersions.stage, ["PROPOSED", "BACKTESTED", "PAPER_VALIDATED", "APPROVED"])).orderBy(desc(improvementProposals.id)).limit(10),
    db.select().from(strategyVersions).where(eq(strategyVersions.stage, "ACTIVE")).limit(1),
    rollbackAdvice(), systemHealth(),
  ]);
  const latest = await db.select({ version: researchExperiments.strategyVersion, spec: researchExperiments.spec, result: researchExperiments.result }).from(researchExperiments).where(and(eq(researchExperiments.kind, "ABLATION"), eq(researchExperiments.status, "DONE"))).orderBy(desc(researchExperiments.id)).limit(6);
  const tested = new Map<string, NonNullable<NonNullable<Result>["running"]>>();
  const findings = new Map<string, RegimeFinding[]>();
  for (const e of latest) {
    const key = `${e.version}:${(e.spec as { tf: string }).tf}`;
    const result = e.result as Result;
    if (result?.running && !tested.has(key)) tested.set(key, result.running);
    if (result?.regimes && !findings.has(key)) findings.set(key, result.regimes);
  }

  const ids = signals.map((r) => r.signalId);
  const [snaps, risks] = ids.length ? await Promise.all([
    db.select({ id: signalCandidates.signalId, data: marketSnapshots.data }).from(signalCandidates).innerJoin(marketSnapshots, eq(marketSnapshots.id, signalCandidates.snapshotId)).where(inArray(signalCandidates.signalId, ids)),
    db.select({ id: riskDecisions.signalId, allowed: riskDecisions.allowed, checks: riskDecisions.checks }).from(riskDecisions).where(inArray(riskDecisions.signalId, ids)).orderBy(desc(riskDecisions.id)),
  ]) : [[], []];
  const rows = signals.map((r) => {
    const snap = snaps.find((x) => x.id === r.signalId)?.data as Snapshot | undefined;
    const risk = risks.find((x) => x.id === r.signalId);
    const checks = (risk?.checks ?? []) as RiskCheck[];
    const quality = snap ? qualityOf({
      setup: snap.setup, direction: r.direction, flow: snap.flow, problems: snap.problems, price: r.price, priceAgeMs: r.priceAgeMs, validity: r.validity, record: recordFor(r.timeframe, r.strategyVersion, closed, tested),
      risk: risk ? { allowed: risk.allowed, overLimit: onlyOverLimit(checks), failed: checks.filter((c) => !c.pass).map((c) => c.name) } : null,
    }, s) : null;
    return {
      rank: r.rank, signalId: r.signalId, symbol: r.symbol, tf: r.timeframe, direction: r.direction, score: r.score, rating: r.rating, validity: r.validity, netRr: r.netRr, version: r.strategyVersion, expiresAt: r.expiresAt, at: r.at,
      regime: snap?.basis?.regime?.regime ?? r.regime, supports: r.consensus?.for ?? [], against: r.consensus?.against ?? [], quality,
    };
  });

  // Only with two or more open signals is there anything to compare.
  const held = signals.map((r) => ({ symbol: r.symbol, direction: r.direction, riskPct: s.risk.riskPerTradePct }));
  const series = new Map<string, Array<{ openTimeMs: number; close: number }>>();
  if (held.length > 1) await Promise.all([...new Set(held.map((h) => h.symbol))].map(async (symbol) => {
    // The scan reads these candles anyway, so this takes them from memory.
    const got = await getCandles(symbol, "1h", s.candlesPerTimeframe["1h"]).catch(() => null);
    if (got) series.set(symbol, got.candles.slice(-200));
  }));
  const exposure = exposureOf(held, (a, b) => { const [x, y] = [series.get(a), series.get(b)]; return x && y ? correlation(x, y) : null; });

  const info = schedulerInfo();
  const market = marketNow();
  return {
    at: new Date().toISOString(),
    market: {
      state: market, exchange: health.exchange.active, failover: health.exchange.failover, freshness: health.freshness,
      suitability: s.signalTimeframes.map((tf) => {
        const regime = market?.btc[tf]?.regime ?? null;
        const found = findings.get(`${s.strategyVersion}:${tf}`);
        return { tf, regime, tested: Boolean(found), running: found?.find((f) => f.regime === regime)?.running ?? null };
      }),
    },
    signals: { rows, exposure, note: "The order is the rule score's. The five parts explain a signal; they are not added up and are not a chance of winning." },
    lab: {
      active: active ? { id: active.id, parent: active.parentId, params: active.params, since: active.activatedAt } : null, rollback, proposals,
      enabled: s.research.enabled, hold: holdReason(s, { scanning: info.scanInProgress, nextScanAt: info.nextScanAt }), clock: researchClock(), budget: s.research.unitsPerDay, timeframes: s.signalTimeframes,
      canOperate: process.env.APP_PASSWORD || process.env.NODE_ENV !== "production" ? null : "Set APP_PASSWORD on the server to run research.",
      experiments: list.map(({ result, ...e }) => {
        const r = result as Result;
        return {
          ...e, reason: r?.judgement ? r.judgement.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`).join("; ") || "Every check passed" : r?.candidate ? `${r.candidate.trades} trades on new candles at ${r.candidate.expectancy.toFixed(3)}R` : (r?.choice?.reason ?? null),
          running: r?.running ?? null, best: (r?.ranked ?? []).filter((x) => x.key !== "BASE").slice(0, 5).map((x) => ({ key: x.key, train: x.train.expectancy, validation: x.validation.expectancy, trades: x.train.trades + x.validation.trades })),
          regimes: (r?.regimes ?? []).filter((x) => x.answer === "PROFILE").map((x) => ({ regime: x.regime, key: x.best?.key ?? "" })), finalPart: r?.finalPart ?? null,
        };
      }),
    },
    performance: performanceOf(closed, roundTripCostPct(s)),
  };
}
export type Intelligence = Awaited<ReturnType<typeof intelligence>>;
