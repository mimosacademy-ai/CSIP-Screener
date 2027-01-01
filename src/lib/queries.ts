/** Reads shared by the dashboard and the MCP tools. Everything comes from stored records or live market state. */
import { signalLight } from "@/db/light";
import { databaseHost } from "@/db/url";
import { counters, coverage } from "@/lib/metrics";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { CLAUDE_MODEL, claudeConfigured, spentToday } from "@/lib/agents/claude";
import { agentActivity } from "@/lib/agents/panel";
import { PROMPT_VERSION, ROLES } from "@/lib/agents/roles";
import { onlyOverLimit, type RiskCheck } from "@/lib/agents/risk";
import { AGENTS, type AgentId, type Snapshot } from "@/lib/agents/types";
import { db } from "@/db";
import {
  agentAssessments, agentDebates, healthEvents, improvementProposals, instruments, lifecycleEvents, marketSnapshots, modelInvocations, paperTrades, riskDecisions, scanJobs, signalCandidates, signals,
  strategyEvents, strategyVersions, tradeReviews, validationRuns,
} from "@/db/schema";
import { FORWARD_GATE_DAYS, FORWARD_GATE_TRADES, OPEN_SIGNAL_STATUSES, STRATEGY_VERSION } from "@/lib/config";
import { validityOf, type ValidityLabel } from "@/lib/engine/lifecycle";
import { accountState, OVER_LIMIT } from "@/lib/engine/paper";
import { activePresetConfig, getEffectiveSettings } from "@/lib/engine/presets";
import { wilson } from "@/lib/engine/replay";
import { RATING_ORDER } from "@/lib/engine/signal";
import { scheduleInfo } from "@/lib/engine/scheduler";
import { grossRiskReward, roundTripCostPct } from "@/lib/engine/trade";
import { explain, trackRecord, type PlainNotes } from "@/lib/plain";
import { evaluateEntryValidity } from "@/lib/engine/validity";
import { scanProgress } from "@/lib/engine/v3scanner";
import { healthNow } from "@/lib/health";
import { patternStats } from "@/lib/learning/patterns";
import { reviewedTrades } from "@/lib/learning/review";
import { validating } from "@/lib/learning/validate";
import { TUNABLE, readParam, type TunableKey } from "@/lib/learning/versions";
import { getRegistry } from "@/lib/providers/registry";
import { livePrice, livePriceOn, priceHubStats } from "@/lib/stream/priceHub";

/** A live price older than this is not used to say an entry is valid. */
export const LIVE_MS = 60_000;

/** How current the market data behind an answer is. */
/** Open signals are followed every fifteen seconds while the server is awake. */
const CAUGHT_UP_MS = 5 * 60_000;

export async function freshness() {
  const hub = priceHubStats();
  const [scan] = await db.select({ at: scanJobs.completedAt }).from(scanJobs).where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"])).orderBy(desc(scanJobs.id)).limit(1);
  const now = Date.now();
  const { scanIntervalSeconds } = await getEffectiveSettings();
  const scanAge = scan?.at ? Math.round((now - scan.at.getTime()) / 1000) : null;
  const priceAge = hub.lastMessageAt ? Math.round((now - hub.lastMessageAt) / 1000) : null;
  return {
    retrievedAt: new Date(now).toISOString(),
    exchange: hub.provider,
    dataTimestamp: hub.lastMessageAt ? new Date(hub.lastMessageAt).toISOString() : null,
    priceAgeSeconds: priceAge,
    lastScanAt: scan?.at?.toISOString() ?? null,
    scanAgeSeconds: scanAge,
    /** True when neither prices nor scans should be acted on. */
    stale: priceAge === null || priceAge * 1000 > LIVE_MS || scanAge === null || scanAge > 3 * scanIntervalSeconds,
  };
}

export async function overview() {
  const [[scan], reg, progress, fresh, schedule, [pairs], active] = await Promise.all([
    db.select().from(scanJobs).where(inArray(scanJobs.status, ["COMPLETED", "PARTIAL_FAILURE"])).orderBy(desc(scanJobs.id)).limit(1),
    getRegistry(), scanProgress(), freshness(), scheduleInfo(),
    db.select({ active: sql<number>`count(*) filter (where ${instruments.rank} < 9999)::int` }).from(instruments),
    db.select({ state: signalCandidates.state, n: sql<number>`count(*)::int` }).from(signalCandidates).where(gte(signalCandidates.updatedAt, new Date(Date.now() - 86_400_000))).groupBy(signalCandidates.state),
  ]);
  const market = scan?.market as { btc: Snapshot["market"]["btc"]; eth: Snapshot["market"]["eth"]; excluded?: Record<string, number>; foundSetups?: number } | null;
  const coin = (symbol: string, view: Snapshot["market"]["btc"]) => {
    const p = livePrice(symbol);
    const ok = p && Date.now() - p.updatedAt <= LIVE_MS;
    return { symbol, price: ok ? p.price : null, direction: !view ? "UNKNOWN" : view.side4h > 0 ? "UP" : view.side4h < 0 ? "DOWN" : "UNKNOWN", regime: view?.regime4h ?? "UNKNOWN", regime1h: view?.regime1h ?? "UNKNOWN", volatility: view?.atrRank1h ?? null };
  };
  return {
    freshness: fresh,
    btc: coin("BTCUSDT", market?.btc ?? null),
    eth: coin("ETHUSDT", market?.eth ?? null),
    pairs: { active: pairs.active, left: market?.excluded ?? null },
    source: { primary: reg.primary.id, active: reg.active.id, status: reg.activeStatus, failover: reg.failover, reports: reg.reports },
    lastScan: scan ? { id: scan.id, at: scan.completedAt, durationMs: scan.durationMs, pairs: scan.completedPairs, setupsFound: market?.foundSetups ?? null, signals: scan.signalsDetected } : null,
    progress, nextScanAt: schedule.nextScanAt,
    last24h: Object.fromEntries(active.map((a) => [a.state, a.n])),
    preset: { id: activePresetConfig().id, name: activePresetConfig().name },
  };
}

export type ListFilter = { direction?: string; rating?: string; exchange?: string; tf?: string; validity?: string; status?: string; signalId?: string; limit?: number };
export const STATUS_GROUPS = ["OPEN", "RECENT", "REVIEW", "REJECTED", "ENDED", "ALL"] as const;

type Consensus = { for: string[]; against: string[]; neutral: string[]; confidenceFor: number | null };

export type RankedRow = {
  rank: number | null; signalId: string; symbol: string; exchange: string; instrument: "USDT_PERPETUAL"; timeframe: string; direction: string; score: number; rating: string;
  /** Score less points for missing inputs and old prices. Orders signals inside one rating. */
  adjustedScore: number;
  published: boolean; actionable: boolean; state: string; /** V3.2 canonical lifecycle state for published signals (WAITING/ACTIVE/MISSED/INVALIDATED/EXPIRED/IN_POSITION). */ lifecycleState?: string | null; decision: string | null; validity: ValidityLabel | null; reason: string; entry: number | null; zoneLow: number | null; zoneHigh: number | null; stop: number | null;
  tp1: number | null; tp2: number | null; tp3: number | null; trail: number | null; netRr: number | null; fill: number | null; openR: number | null; resultR: number | null; price: number | null; priceAgeMs: number | null; ageMs: number; at: string;
  regime: string | null; consensus: Consensus | null; strategyVersion: string; btcAlignment: string | null;
  entryStatus: string | null; expiresAt: string | null; costPct: number; notes: PlainNotes;
  /** The stop as published. `stop` is where it stands now. */
  firstStop: number | null; rr: Array<number | null>; indicators: Array<{ name: string; pass: boolean }>; endedAt: string | null; checkedAt: string | null;
  /** Published while the practice account was full, so no paper position followed it. */
  overLimit: boolean;
};
/** Every open or recent signal is returned; the lists of judged and ended ones go back this far. */
const PAST_ROWS = 300;
/** How long a signal that ended stays among the recent ones. */
const RECENT_MS = 86_400_000;

/** Published signals and setups the panel judged, best first. */
export async function rankedSignals(filter: ListFilter = {}): Promise<RankedRow[]> {
  const settings = await getEffectiveSettings();
  const status = (STATUS_GROUPS as readonly string[]).includes(filter.status ?? "") ? filter.status : "OPEN";
  const conds: Array<SQL | undefined> = [];
  if (status === "OPEN") conds.push(inArray(signals.status, OPEN_SIGNAL_STATUSES));
  if (status === "RECENT") conds.push(or(inArray(signals.status, OPEN_SIGNAL_STATUSES), gte(signals.exitAt, new Date(Date.now() - RECENT_MS))));
  if (status === "REVIEW") conds.push(isNull(signals.id), inArray(signalCandidates.state, ["CANDIDATE", "EVALUATING", "APPROVED", "DATA_UNAVAILABLE"]));
  if (status === "REJECTED") conds.push(isNull(signals.id), or(eq(signalCandidates.state, "REJECTED"), eq(signalCandidates.decision, "REJECTED")));
  if (status === "ENDED") conds.push(sql`${signals.exitAt} is not null`);
  const either = (a: SQL | undefined, b: SQL | undefined) => conds.push(or(a, b));
  if (filter.signalId) either(eq(signals.signalId, filter.signalId), eq(signalCandidates.signalId, filter.signalId));
  if (filter.direction) either(eq(signals.direction, filter.direction), eq(signalCandidates.direction, filter.direction));
  if (filter.rating) either(eq(signals.rating, filter.rating), and(isNull(signals.id), eq(signalCandidates.rating, filter.rating)));
  if (filter.exchange) either(eq(signals.exchange, filter.exchange), eq(signalCandidates.exchange, filter.exchange));
  if (filter.tf) either(eq(signals.entryTf, filter.tf), eq(signalCandidates.tf, filter.tf));
  const rows = await db
    .select({ sig: { ...signalLight, gates: signals.gates }, c: signalCandidates, snapId: marketSnapshots.id, setup: sql<Snapshot["setup"] | null>`${marketSnapshots.data} -> 'setup'`, paper: paperTrades.status })
    .from(signals)
    .fullJoin(signalCandidates, eq(signalCandidates.signalId, signals.signalId))
    .leftJoin(marketSnapshots, eq(marketSnapshots.id, signalCandidates.snapshotId))
    .leftJoin(paperTrades, eq(paperTrades.signalId, signals.signalId))
    .where(and(...conds))
    .orderBy(sql`coalesce(${signals.detectedAt}, ${signalCandidates.updatedAt}) desc`)
    .limit(status === "OPEN" || status === "RECENT" ? 2_000 : PAST_ROWS);
  const now = Date.now();
  const costPct = roundTripCostPct(settings);
  const list = rows.map(({ sig, c, snapId, setup, paper }): RankedRow => {
    const symbol = (sig?.symbol ?? c?.symbol) as string;
    const exchange = (sig?.exchange ?? c?.exchange) as string;
    const quote = livePriceOn(symbol, exchange);
    const mine = quote && quote.provider === exchange ? quote : null;
    // After a sleep a signal counts as live only once the candles it missed have been checked: its stop may have been hit meanwhile.
    const fresh = Boolean(mine && now - mine.updatedAt <= LIVE_MS && (!sig || sig.exitAt || now - sig.lastUpdatedAt.getTime() <= CAUGHT_UP_MS));
    // Missing critical data (no approved snapshot, or the monitor recorded DATA_UNAVAILABLE) prevents an actionable state.
    const criticalComplete = snapId !== null && c?.state !== "DATA_UNAVAILABLE";
    const v = sig ? evaluateEntryValidity(sig, fresh && mine ? mine.price : null, settings, now, { criticalDataComplete: criticalComplete }) : null;
    const validity = v ? validityOf(v.entryStatus, { fresh, inZone: v.insideEntryZone }, criticalComplete) : null;
    const score = (sig?.score ?? c?.score) as number;
    const at = (sig?.detectedAt ?? c?.createdAt) as Date;
    return {
      rank: null, signalId: (sig?.signalId ?? c?.signalId) as string, symbol, exchange, instrument: "USDT_PERPETUAL", timeframe: (sig?.entryTf ?? c?.tf) as string, direction: (sig?.direction ?? c?.direction) as string, score,
      rating: (sig?.rating ?? c?.rating) as string, adjustedScore: Math.max(0, score - 2 * (setup?.missing.length ?? 0) - (sig && !fresh ? 10 : 0)),
      published: Boolean(sig), actionable: validity === "VALID TO ENTER" && v?.actionable === true, state: c?.state ?? (sig?.exitAt ? "CLOSED" : "ACTIVE"), lifecycleState: v?.lifecycleState ?? null, decision: c?.decision ?? null, validity,
      reason: v?.reason ?? ((c?.reasons as string[] | null)?.[0] ?? "The panel has not looked at it yet"),
      entry: sig?.triggerPrice ?? setup?.entry ?? null, zoneLow: sig?.entryZoneLow ?? setup?.zoneLow ?? null, zoneHigh: sig?.entryZoneHigh ?? setup?.zoneHigh ?? null, stop: v?.stopNow ?? setup?.stop ?? null,
      tp1: sig?.tp1 ?? setup?.tp1 ?? null, tp2: sig?.tp2 ?? setup?.tp2 ?? null, tp3: sig?.tp3 ?? setup?.tp3 ?? null, trail: sig?.trailDistance ?? null, netRr: sig?.netRr ?? setup?.netRr ?? null,
      fill: sig?.triggeredAt ? sig.entryPrice : null, openR: v?.openR ?? null, resultR: sig?.realizedR ?? null, price: mine?.price ?? null, priceAgeMs: mine ? now - mine.updatedAt : null, ageMs: now - at.getTime(), at: at.toISOString(),
      regime: c?.regime ?? null, consensus: (c?.consensus as Consensus | null) ?? null, strategyVersion: (sig?.strategyVersion ?? c?.strategyVersion) as string, btcAlignment: sig?.btcAlignment ?? null,
      entryStatus: v?.entryStatus ?? null, expiresAt: sig?.expiresAt?.toISOString() ?? null, costPct,
      firstStop: sig?.stopLoss ?? setup?.stop ?? null,
      rr: sig ? [sig.tp1, sig.tp2, sig.tp3].map((t) => grossRiskReward(sig.triggerPrice, sig.stopLoss, t)) : [],
      indicators: ((sig?.gates ?? []) as Array<{ name: string; pass: boolean }>).map(({ name, pass }) => ({ name, pass })),
      endedAt: sig?.exitAt?.toISOString() ?? null, checkedAt: sig?.lastUpdatedAt.toISOString() ?? null, overLimit: paper === OVER_LIMIT,
      notes: explain({
        direction: (sig?.direction ?? c?.direction) as string, gates: (sig?.gates as Parameters<typeof explain>[0]["gates"]) ?? null, regime: c?.regime ?? null, btcAlignment: sig?.btcAlignment ?? null,
        costShare: sig && sig.triggerPrice !== sig.stopLoss ? (sig.triggerPrice * costPct) / 100 / Math.abs(sig.triggerPrice - sig.stopLoss) : null,
      }),
    };
  });
  const wanted = filter.validity ? list.filter((r) => r.validity === filter.validity) : list;
  wanted.sort((a, b) => Number(b.published) - Number(a.published) || (RATING_ORDER[a.rating] ?? 3) - (RATING_ORDER[b.rating] ?? 3) || b.adjustedScore - a.adjustedScore || a.ageMs - b.ageMs);
  let n = 0;
  // Only published signals that can still be acted on or followed have a rank.
  for (const r of wanted) if (r.published && !["EXPIRED", "INVALIDATED", "CANCELLED", "ENTRY MISSED", "CLOSED"].includes(r.validity ?? "")) r.rank = ++n;
  return filter.limit ? wanted.slice(0, filter.limit) : wanted;
}

/** How the simulated trades of the strategy in use have ended, in one sentence. */
export async function recordSentence(): Promise<string> {
  const { strategyVersion } = await getEffectiveSettings();
  const [r] = await db
    .select({ trades: sql<number>`count(*)::int`, averageR: sql<number | null>`avg(${paperTrades.realizedR})::float8` })
    .from(paperTrades)
    .where(and(eq(paperTrades.status, "CLOSED"), eq(paperTrades.strategyVersion, strategyVersion)));
  return trackRecord(r);
}

/** Everything stored about one setup, in the order it happened. */
export async function dossier(signalId: string) {
  const [candidate] = await db.select().from(signalCandidates).where(eq(signalCandidates.signalId, signalId));
  if (!candidate) return null;
  const [[snapshot], assessments, [debate], [risk], events, [paper], [review]] = await Promise.all([
    db.select().from(marketSnapshots).where(eq(marketSnapshots.id, candidate.snapshotId ?? "")),
    db.select().from(agentAssessments).where(eq(agentAssessments.snapshotId, candidate.snapshotId ?? "")).orderBy(asc(agentAssessments.id)),
    db.select().from(agentDebates).where(eq(agentDebates.snapshotId, candidate.snapshotId ?? "")),
    db.select().from(riskDecisions).where(eq(riskDecisions.snapshotId, candidate.snapshotId ?? "")),
    db.select().from(lifecycleEvents).where(eq(lifecycleEvents.signalId, signalId)).orderBy(asc(lifecycleEvents.seq)),
    db.select().from(paperTrades).where(eq(paperTrades.signalId, signalId)),
    db.select().from(tradeReviews).where(eq(tradeReviews.signalId, signalId)),
  ]);
  return { candidate, snapshot: snapshot ? { id: snapshot.id, takenAt: snapshot.takenAt, exchange: snapshot.exchange, instrument: snapshot.instrument, candleCloseMs: snapshot.candleCloseMs, data: snapshot.data as Snapshot } : null, assessments, debate: debate ?? null, risk: risk ?? null, events, paper: paper ?? null, review: review ?? null };
}

export async function agentCentre() {
  const day = new Date(Date.now() - 86_400_000);
  const settings = await getEffectiveSettings();
  const [counts, [other], recent, risks, reviews, debates, proposals, usage, spent] = await Promise.all([
    db.select({ agent: agentAssessments.agent, n: sql<number>`count(*)::int`, claude: sql<number>`count(*) filter (where ${agentAssessments.engine} = 'CLAUDE')::int`, ms: sql<number>`avg(${agentAssessments.durationMs})::int` }).from(agentAssessments).where(gte(agentAssessments.createdAt, day)).groupBy(agentAssessments.agent),
    db.select({ risk: sql<number>`(select count(*)::int from ${riskDecisions} where ${riskDecisions.createdAt} >= ${day.toISOString()})`, learning: sql<number>`(select count(*)::int from ${tradeReviews} where ${tradeReviews.createdAt} >= ${day.toISOString()})` }).from(sql`(select 1) as one`),
    db
      .select({ id: agentAssessments.id, agent: agentAssessments.agent, stance: agentAssessments.stance, confidence: agentAssessments.confidence, summary: agentAssessments.summary, engine: agentAssessments.engine, fallbackReason: agentAssessments.fallbackReason, at: agentAssessments.createdAt, signalId: agentAssessments.signalId, symbol: signalCandidates.symbol, direction: signalCandidates.direction, tf: signalCandidates.tf })
      .from(agentAssessments).innerJoin(signalCandidates, eq(signalCandidates.signalId, agentAssessments.signalId)).orderBy(desc(agentAssessments.id)).limit(90),
    db.select({ allowed: riskDecisions.allowed, checks: riskDecisions.checks, at: riskDecisions.createdAt, signalId: riskDecisions.signalId, symbol: signalCandidates.symbol, direction: signalCandidates.direction, tf: signalCandidates.tf, n: sql<number>`count(*) over ()::int` })
      .from(riskDecisions).innerJoin(signalCandidates, eq(signalCandidates.signalId, riskDecisions.signalId)).orderBy(desc(riskDecisions.id)).limit(5),
    db.select({ conference: tradeReviews.conference, engine: tradeReviews.engine, at: tradeReviews.createdAt, signalId: tradeReviews.signalId, kind: tradeReviews.kind, symbol: signalCandidates.symbol, direction: signalCandidates.direction, tf: signalCandidates.tf })
      .from(tradeReviews).innerJoin(signalCandidates, eq(signalCandidates.signalId, tradeReviews.signalId)).orderBy(desc(tradeReviews.id)).limit(5),
    db.select({ debate: agentDebates, symbol: signalCandidates.symbol, direction: signalCandidates.direction, tf: signalCandidates.tf, decision: signalCandidates.decision }).from(agentDebates).innerJoin(signalCandidates, eq(signalCandidates.signalId, agentDebates.signalId)).orderBy(desc(agentDebates.id)).limit(1),
    db.select({ versionId: improvementProposals.versionId, hypothesis: improvementProposals.hypothesis, stage: strategyVersions.stage, at: improvementProposals.createdAt }).from(improvementProposals).innerJoin(strategyVersions, eq(strategyVersions.id, improvementProposals.versionId)).where(inArray(strategyVersions.stage, ["RESEARCH", "PROPOSED", "BACKTESTED", "PAPER_VALIDATED", "APPROVED"])).orderBy(desc(improvementProposals.id)),
    db.select({ calls: sql<number>`count(*)::int`, failed: sql<number>`count(*) filter (where ${modelInvocations.status} <> 'OK')::int`, tokens: sql<number>`coalesce(sum(${modelInvocations.inputTokens} + ${modelInvocations.outputTokens} + ${modelInvocations.cacheReadTokens} + ${modelInvocations.cacheWriteTokens}), 0)::int` }).from(modelInvocations).where(gte(modelInvocations.createdAt, day)),
    spentToday(),
  ]);
  type Item = { signalId: string; symbol: string; direction: string; tf: string; at: Date; result: string; confidence: number | null; summary: string; engine: string; fallbackReason: string | null };
  const recentOf = (agent: AgentId): Item[] => {
    if (agent === "RISK") return risks.map((r) => ({ ...r, result: r.allowed ? "ALLOWED" : onlyOverLimit(r.checks as RiskCheck[]) ? "ACCOUNT_FULL" : "VETO", confidence: null, engine: "RULES", fallbackReason: null, summary: r.allowed ? "Every limit is met" : (r.checks as Array<{ name: string; pass: boolean; detail: string }>).filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`).join("; ") }));
    if (agent === "LEARNING") return reviews.map((r) => ({ ...r, result: r.kind, confidence: null, fallbackReason: null, summary: (r.conference as { lesson: string }).lesson }));
    return recent.filter((r) => r.agent === agent).slice(0, 5).map((r) => ({ ...r, result: r.stance }));
  };
  return {
    agents: AGENTS.map((id) => {
      const now = agentActivity(id);
      const items = recentOf(id);
      const c = counts.find((x) => x.agent === id);
      return {
        id, name: ROLES[id].name, responsibility: ROLES[id].responsibility, dataAccess: ROLES[id].access, evidenceRequired: ROLES[id].evidence,
        task: now.task, busySince: now.since, lastRunAt: now.lastRunAt ? new Date(now.lastRunAt).toISOString() : (items[0]?.at.toISOString() ?? null),
        health: now.lastError ? "ERROR" : items.length || now.lastRunAt ? "OK" : "NO_RUNS_YET", lastError: now.lastError, runs24h: id === "RISK" ? other.risk : id === "LEARNING" ? other.learning : (c?.n ?? 0), claude24h: c?.claude ?? null, averageMs: c?.ms ?? null, recent: items.map(({ signalId, symbol, direction, tf, at, result, confidence, summary, engine, fallbackReason }) => ({ signalId, symbol, direction, tf, at, result, confidence, summary, engine, fallbackReason })),
      };
    }),
    latestDebate: debates[0] ?? null,
    proposals,
    claude: { enabled: settings.agents.useClaude, configured: claudeConfigured(), model: CLAUDE_MODEL, promptVersion: PROMPT_VERSION, spentTodayUsd: spent, dailyBudgetUsd: settings.agents.dailyBudgetUsd, ...usage[0] },
    note: "Agreement between agents is not evidence that a signal will work.",
  };
}

type Closed = typeof paperTrades.$inferSelect;
export function tradeStats(rows: Closed[], startEquity: number) {
  const list = [...rows].sort((a, b) => (a.closedAt as Date).getTime() - (b.closedAt as Date).getTime());
  let equity = startEquity, peak = startEquity, dd = 0, up = 0, down = 0;
  for (const t of list) {
    const net = t.netPnl as number;
    equity += net;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, ((peak - equity) / peak) * 100);
    if (net > 0) up += net;
    else down -= net;
  }
  const n = list.length;
  const wins = list.filter((t) => (t.realizedR as number) > 0).length;
  const sum = (f: (t: Closed) => number) => list.reduce((a, t) => a + f(t), 0);
  return {
    trades: n, wins, winRate: n ? wins / n : null, winRateRange: n ? (wilson(wins, n) as [number, number]).map((v) => v / 100) : null, netPnl: equity - startEquity, expectancyUsd: n ? (equity - startEquity) / n : null, averageR: n ? sum((t) => t.realizedR as number) / n : null,
    profitFactor: down > 0 ? up / down : null, maxDrawdownPct: dd, averageMinutes: n ? sum((t) => ((t.closedAt as Date).getTime() - (t.openedAt as Date).getTime()) / 60_000) / n : null,
    costs: sum((t) => (t.fees ?? 0) + (t.slippage ?? 0) + (t.funding ?? 0)), ambiguous: list.filter((t) => t.ambiguous).length,
  };
}

/** Trades of one group needed before its win rate is worth calling a calibrated probability. */
export const CALIBRATION_MIN = 100;

export async function performance() {
  const settings = await getEffectiveSettings();
  const start = settings.risk.paperEquity;
  const [closed, other, ratings, account] = await Promise.all([
    db.select().from(paperTrades).where(eq(paperTrades.status, "CLOSED")).orderBy(asc(paperTrades.closedAt)),
    db.select({ status: paperTrades.status, outcome: paperTrades.outcome, n: sql<number>`count(*)::int` }).from(paperTrades).where(sql`${paperTrades.status} <> 'CLOSED'`).groupBy(paperTrades.status, paperTrades.outcome),
    db.select({ id: signalCandidates.signalId, rating: signalCandidates.rating }).from(signalCandidates).innerJoin(paperTrades, eq(paperTrades.signalId, signalCandidates.signalId)).where(eq(paperTrades.status, "CLOSED")),
    accountState(settings),
  ]);
  const group = (key: (t: Closed) => string) => [...new Set(closed.map(key))].map((k) => ({ key: k, ...tradeStats(closed.filter((t) => key(t) === k), start) })).sort((a, b) => b.trades - a.trades);
  const rating = new Map(ratings.map((r) => [r.id, r.rating]));
  const byRating = group((t) => rating.get(t.signalId) ?? "Unknown");
  return {
    paper: { ...tradeStats(closed, start), startEquity: start, equity: account.equity, todayPnl: account.dayPnl, open: account.open.length, notTraded: other },
    curve: closed.map((t) => ({ at: (t.closedAt as Date).toISOString(), r: t.realizedR as number, net: t.netPnl as number, symbol: t.symbol, direction: t.direction })),
    byPair: group((t) => t.symbol), byRegime: group((t) => t.regime ?? "UNKNOWN"), byVersion: group((t) => t.strategyVersion), byRating,
    calibration: byRating.map((r) => ({ rating: r.key, trades: r.trades, probability: r.trades >= CALIBRATION_MIN ? r.winRate : null, needed: Math.max(0, CALIBRATION_MIN - r.trades) })),
    live: { enabled: false, note: "This application cannot place orders, so there are no live results." },
    note: "Paper results use modelled fees, slippage and funding. A candle that touches both the stop and a target counts as the stop.",
  };
}

export async function learning() {
  const settings = await getEffectiveSettings();
  const [reviews, trades, versions, events, proposals, runs] = await Promise.all([
    db.select({ r: tradeReviews, symbol: signalCandidates.symbol, direction: signalCandidates.direction, tf: signalCandidates.tf }).from(tradeReviews).innerJoin(signalCandidates, eq(signalCandidates.signalId, tradeReviews.signalId)).orderBy(desc(tradeReviews.id)).limit(30),
    reviewedTrades(settings.strategyVersion),
    db.select().from(strategyVersions).orderBy(desc(strategyVersions.createdAt)),
    db.select().from(strategyEvents).orderBy(desc(strategyEvents.id)).limit(40),
    db.select().from(improvementProposals).orderBy(desc(improvementProposals.id)).limit(20),
    db.select().from(validationRuns).orderBy(desc(validationRuns.id)).limit(40),
  ]);
  const closed = trades.filter((t) => t.filled).length;
  return {
    current: { id: settings.strategyVersion, rules: STRATEGY_VERSION, params: Object.fromEntries((Object.keys(TUNABLE) as TunableKey[]).map((k) => [k, { ...TUNABLE[k], value: readParam(settings, k) }])) },
    sample: { closed, needed: settings.learning.minTradesForProposal, reviewed: trades.length },
    patterns: patternStats(trades), reviews: reviews.map(({ r, ...x }) => ({ ...r, ...x })), versions, events,
    proposals: proposals.map((p) => ({ ...p, stage: versions.find((v) => v.id === p.versionId)?.stage ?? "PROPOSED", params: versions.find((v) => v.id === p.versionId)?.params ?? {}, runs: runs.filter((r) => r.versionId === p.versionId) })),
    testing: validating(),
    canOperate: !process.env.APP_PASSWORD && process.env.NODE_ENV === "production" ? "Set APP_PASSWORD on the server to test, approve or roll back versions." : null,
    note: `A version runs only after historical validation, ${FORWARD_GATE_DAYS} days and ${FORWARD_GATE_TRADES} closed post-proposal paper trades with explicit costs, a better positive paper result, and operator approval. Replay and lab shadow results do not count as paper evidence. A single losing trade never changes a rule.`,
  };
}

export async function systemHealth() {
  const asked = Date.now();
  await db.execute(sql`select 1`);
  const databaseMs = Date.now() - asked;
  // The server sleeps when nobody has the page open, so only the time since it woke counts.
  const awake = Math.min(86_400_000, Date.now() - counters.startedAt);
  const [reg, fresh, schedule, events, [scans], [ai], spent, settings] = await Promise.all([
    getRegistry(), freshness(), scheduleInfo(), db.select().from(healthEvents).orderBy(desc(healthEvents.id)).limit(20),
    db.select({
      good: sql<number>`count(*) filter (where ${scanJobs.status} in ('COMPLETED', 'PARTIAL_FAILURE'))::int`,
      failed: sql<number>`count(*) filter (where ${scanJobs.status} = 'FAILED')::int`,
      medianMs: sql<number | null>`(percentile_cont(0.5) within group (order by ${scanJobs.durationMs}))::int`,
      worstMs: sql<number | null>`max(${scanJobs.durationMs})`,
    }).from(scanJobs).where(gte(scanJobs.startedAt, new Date(Date.now() - awake))),
    db.select({
      calls: sql<number>`count(*)::int`, failed: sql<number>`count(*) filter (where ${modelInvocations.status} <> 'OK')::int`,
      tokensIn: sql<number>`coalesce(sum(${modelInvocations.inputTokens} + ${modelInvocations.cacheReadTokens} + ${modelInvocations.cacheWriteTokens}), 0)::float8`, tokensOut: sql<number>`coalesce(sum(${modelInvocations.outputTokens}), 0)::float8`, costUsd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8`,
    }).from(modelInvocations).where(gte(modelInvocations.createdAt, new Date(Date.now() - 30 * 86_400_000))),
    spentToday(), getEffectiveSettings(),
  ]);
  const { signalLatencyMs, startedAt, ...count } = counters;
  return {
    /** Since the server woke, 24 hours at most. Low coverage means scans failed or stopped while it was awake. */
    coverage: { ...coverage(scans.good, awake, schedule.scanIntervalSeconds), failedScans: scans.failed, medianScanMs: scans.medianMs, slowestScanMs: scans.worstMs, lastScanMs: schedule.lastScanDurationMs },
    process: { upSince: new Date(startedAt).toISOString(), memoryMb: Math.round(process.memoryUsage().rss / 1e6), databaseMs, databaseHost: databaseHost(), ...count, signalLatencyMs: signalLatencyMs.at(-1) ?? null },
    freshness: fresh, components: healthNow(), exchange: { active: reg.active.id, status: reg.activeStatus, failover: reg.failover, reports: reg.reports }, prices: priceHubStats(),
    scheduler: { running: schedule.schedulerRunning, scanning: schedule.scanning, lastScanStatus: schedule.lastScanStatus, lastScanError: schedule.lastScanError, nextScanAt: schedule.nextScanAt },
    /** Calls to Claude in thirty days. The scanner, the signals and the research need none. */
    ai: { ...ai, enabled: settings.agents.useClaude, configured: claudeConfigured(), model: CLAUDE_MODEL, todayUsd: spent, budgetUsd: settings.agents.dailyBudgetUsd },
    events, mode: "SIGNALS_AND_PAPER_ONLY",
  };
}
