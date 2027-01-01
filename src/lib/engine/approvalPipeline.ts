/**
 * V3.2 P0-4: production loader for the unified approval pipeline.
 *
 * Gathers the facts the pure approval adapter needs from existing production
 * services (closed candles, paper account, venue pin) and runs the shared
 * `evaluateApproval` engine. No production database is contacted outside the
 * normal application connection and no exchange order is ever placed.
 */
import { sql } from "drizzle-orm";
import { PostgresKillSwitchStore, type SqlExecutor } from "@/lib/v3/postgresKillSwitchStore";
import { type AppSettings, type Timeframe } from "@/lib/config";
import { getCandles } from "./candles";
import type { MtfResult } from "./mtf";
import type { CandidateEvaluation } from "./signal";
import type { UniverseRow } from "./universe";
import type { MarketFlow } from "@/lib/providers/flow";
import { livePriceOn } from "@/lib/stream/priceHub";
import type { Tx } from "./lifecycle";
import type { PaperCommitment } from "./paper";
import { BTC_SYMBOL } from "./btc";
import {
  type FactorSeries,
  type OpenMarkPosition,
  type ReturnSeries,
  type RiskCandidate,
} from "@/lib/v3/portfolioRisk";
import { productionPin, evaluateProductionApproval, type ProductionApprovalFacts, type ProductionApprovalOutcome } from "@/lib/v3/productionApproval";
import { loadProductionVenueEvidence } from "@/lib/providers/productionEvidence";
import type { Candle } from "@/lib/providers/types";

/** Use the same connection as the account read/write, including the kill-switch row lock. */
export function productionKillSwitchStore(tx: Tx): PostgresKillSwitchStore {
  const executor: SqlExecutor = {
    async query<T>(statement: string, params: unknown[] = []) {
      // `statement` comes only from PostgresKillSwitchStore's static queries.
      // Bind values through Drizzle; never interpolate them into the SQL text.
      const parts = statement.split(/\$(\d+)/);
      const query = sql.fromList(parts.map((part, i) => i % 2 ? sql`${params[Number(part) - 1]}` : sql.raw(part)));
      return { rows: (await tx.execute(query)).rows as T[] };
    },
  };
  return new PostgresKillSwitchStore(executor, true);
}

const ETH_SYMBOL = "ETHUSDT";

type CandleBar = Candle;

function alignedReturns(
  closesBySymbol: Map<string, CandleBar[]>,
  symbols: readonly string[],
  factorTimes: readonly number[],
): { factors: FactorSeries; series: ReturnSeries[] } | null {
  const btc = closesBySymbol.get(BTC_SYMBOL) ?? [];
  const eth = closesBySymbol.get(ETH_SYMBOL) ?? [];
  const closeAt = (bars: CandleBar[]) => new Map(bars.map((b) => [b.openTimeMs, b.close] as const));
  const btcClose = closeAt(btc);
  const ethClose = closeAt(eth);
  const times = factorTimes.filter((t) => btcClose.has(t) && ethClose.has(t));
  if (times.length < 31) return null;
  const returnsBetween = (close: Map<number, number>) => {
    const out: number[] = [];
    for (let i = 1; i < times.length; i++) {
      const a = close.get(times[i - 1])!; const b = close.get(times[i])!;
      if (!(a > 0) || !(b > 0)) return null;
      out.push(Math.log(b / a));
    }
    return out;
  };
  const btcReturns = returnsBetween(btcClose);
  const ethReturns = returnsBetween(ethClose);
  if (!btcReturns || !ethReturns) return null;
  const series: ReturnSeries[] = [];
  for (const symbol of new Set(symbols)) {
    const close = symbol === BTC_SYMBOL ? btcClose : symbol === ETH_SYMBOL ? ethClose : closeAt(closesBySymbol.get(symbol) ?? []);
    if (times.some((t) => !close.has(t))) continue;
    const r = returnsBetween(close);
    if (!r) continue;
    series.push({ symbol, returns: r, cluster: symbol === BTC_SYMBOL ? "BTC" : symbol === ETH_SYMBOL ? "ETH" : "ALT" });
  }
  return { factors: { btc: btcReturns, eth: ethReturns }, series };
}

/** Load clinic-safe closed candle series and correlated factor returns for stress testing. */
export async function loadRiskSeries(args: {
  timeframe: Timeframe;
  provider: string;
  symbols: readonly string[];
  atMs: number;
  limit: number;
}): Promise<{ candlesBySymbol: Map<string, CandleBar[]>; factors: FactorSeries | null; series: ReturnSeries[] }> {
  const wanted = [...new Set([BTC_SYMBOL, ETH_SYMBOL, ...args.symbols])];
  const candlesBySymbol = new Map<string, CandleBar[]>();
  await Promise.all(wanted.map(async (symbol) => {
    try {
      const res = await getCandles(symbol, args.timeframe, Math.max(args.limit, 60), { persist: false });
      const closed = res.provider === args.provider && !res.stale && !res.gaps
        ? res.candles.filter((c) => !c.inProgress && c.closeTimeMs <= args.atMs) : [];
      candlesBySymbol.set(symbol, closed as CandleBar[]);
    } catch {
      // Missing history stays missing; approval will fail closed (UNKNOWN).
      candlesBySymbol.set(symbol, []);
    }
  }));
  const btcTimes = (candlesBySymbol.get(BTC_SYMBOL) ?? []).map((c) => c.openTimeMs);
  const seriesSymbols = args.symbols;
  const aligned = alignedReturns(candlesBySymbol, seriesSymbols, btcTimes);
  return { candlesBySymbol, factors: aligned?.factors ?? null, series: aligned?.series ?? [] };
}

/** Transform only transaction-authoritative account commitments; no network or pool reads. */
function loadOpenPositions(args: {
  settings: AppSettings;
  commitments: readonly PaperCommitment[];
  atMs: number;
}): { positions: OpenMarkPosition[]; reservations: RiskCandidate[] } {
  const positions: OpenMarkPosition[] = [];
  const reservations: RiskCandidate[] = [];
  const defaultRiskPct = Math.min(0.5, args.settings.risk.riskPerTradePct);
  for (const r of args.commitments) {
    if (r.paperStatus === "OVER_LIMIT") continue;
    const direction = r.direction === "SHORT" ? "SHORT" as const : "LONG" as const;
    const riskPct = r.riskPct ?? defaultRiskPct;
    const riskCash = (r.equityBefore && r.equityBefore > 0 ? r.equityBefore : args.settings.risk.paperEquity) * (riskPct / 100);
    if (r.paperStatus === "OPEN" && r.fillPrice !== null && r.quantity !== null && r.quantity > 0) {
      const quote = r.provider ? livePriceOn(r.symbol, r.provider) : undefined;
      const age = quote ? args.atMs - quote.updatedAt : Infinity;
      // Do not treat a stale database value or the entry price as a current mark.
      const mark = quote && quote.provider === r.provider && age >= -1_000 && age <= 30_000 ? quote.price : NaN;
      positions.push({
        id: r.id, symbol: r.symbol, direction, quantity: r.quantity,
        entryPrice: r.fillPrice, markPrice: mark, riskCash,
        entryFee: 0, exitFee: 0, accruedFunding: 0,
      });
      continue;
    }
    // A legacy signal without execution evidence still reserves capacity. A
    // missing size remains zero, so mandatory V3 portfolio data fails closed.
    const qty = r.quantity && r.quantity > 0 ? r.quantity : 0;
    const notional = qty > 0 && r.plannedEntry ? qty * Math.max(r.plannedEntry, r.entryZoneHigh ?? r.plannedEntry) : 0;
    reservations.push({ id: r.id, symbol: r.symbol, direction, riskCash, notional, kind: "PENDING" });
  }
  return { positions, reservations };
}

type ApprovalMarketContext = { row: UniverseRow; mtf: MtfResult; settings: AppSettings; presetId: string; provider: string };

/** Prefetch external inputs before taking the account lock. The symbol list is only a fetch hint. */
export async function prepareSignalApproval(ctx: ApprovalMarketContext, tf: Timeframe, symbols: readonly string[], atMs: number) {
  const [riskSeries, venueEvidence] = await Promise.all([
    loadRiskSeries({ timeframe: tf, provider: ctx.provider, symbols: [...new Set([ctx.row.symbol, ...symbols])], atMs, limit: Math.max(40, ctx.settings.candlesPerTimeframe?.[tf] ?? 200) }),
    loadProductionVenueEvidence({ exchange: ctx.row.exchange, symbol: ctx.row.symbol }),
  ]);
  return { ...riskSeries, venueEvidence, asOfMs: atMs };
}

type SignalApprovalArgs = {
  ctx: ApprovalMarketContext;
  rec: CandidateEvaluation;
  tf: Timeframe;
  flow: MarketFlow | null;
  quantity: number;
  notional: number;
  account: ProductionApprovalFacts["account"];
  atMs: number;
  commitments: readonly PaperCommitment[];
  market: Awaited<ReturnType<typeof prepareSignalApproval>>;
  tx: Tx;
};

/** Evaluate one setup from prefetched market data and account facts read under the lock. */
export async function evaluateSignalApproval(args: SignalApprovalArgs): Promise<{
  outcome: ProductionApprovalOutcome;
  facts: ProductionApprovalFacts;
  pin: ReturnType<typeof productionPin>;
  candles: readonly CandleBar[];
}> {
  const { ctx, rec, tf, flow, quantity, notional, account, atMs, market } = args;
  const { row, mtf, settings } = ctx;
  const { positions, reservations } = loadOpenPositions({ settings, commitments: args.commitments, atMs });
  const relevant = new Set([row.symbol, ...positions.map((p) => p.symbol), ...reservations.map((r) => r.symbol)]);
  // Changed commitments must either have their own prefetched evidence or fail closed in V3.
  const series = market.series.filter((s) => relevant.has(s.symbol));
  const factors = market.factors ?? { btc: [], eth: [] };
  const candles = market.candlesBySymbol.get(row.symbol) ?? [];
  const { venueEvidence } = market;
  // Live provider observations run the production timeframe policy. Recorded
  // or explicitly labelled fixture observations run the same engine, score and
  // thresholds in research mode (the same rule the replay harness uses). The
  // live loader always labels its result LIVE_PROVIDER, so production behaviour
  // is unchanged; a fixture can never be relabelled as live.
  const approvalMode: ProductionApprovalFacts["mode"] =
    venueEvidence && venueEvidence.origin !== "LIVE_PROVIDER" ? "RESEARCH" : "PRODUCTION";
  const leg = mtf.analyses[tf]?.legs[rec.direction];
  if (!leg) {
    // No entry leg means there is nothing valid to approve.
    const pin = productionPin({ atMs, exchange: row.exchange, symbol: row.symbol, instrumentId: `${row.symbol}-PERP`, flow, settings });
    const outcome: ProductionApprovalOutcome = {
      approved: false, status: "UNKNOWN",
      vetoes: [{ gate: "PIPELINE", reason: "Entry-timeframe leg state unavailable; cannot approve" }],
      result: undefined as unknown as ProductionApprovalOutcome["result"],
      input: undefined as unknown as ProductionApprovalOutcome["input"],
      evidenceOrigin: venueEvidence?.origin ?? null,
      approvalMode,
    };
    return { outcome, facts: undefined as unknown as ProductionApprovalFacts, pin, candles: candles ?? [] };
  }
  const facts: ProductionApprovalFacts = {
    atMs,
    timeframe: tf,
    mode: approvalMode,
    exchange: row.exchange,
    symbol: row.symbol,
    instrumentId: `${row.symbol}-PERP`,
    rec,
    leg,
    closedCandles: candles,
    flow,
    venueEvidence,
    riskHistoryAsOfMs: market.asOfMs,
    previousRegime: null,
    settings,
    account,
    positions,
    reservations,
    series,
    factors,
    killSwitchStore: productionKillSwitchStore(args.tx),
    quantity,
    notional,
  };
  const pin = productionPin(facts);
  const outcome = await evaluateProductionApproval(facts);
  return { outcome, facts, pin, candles };
}
