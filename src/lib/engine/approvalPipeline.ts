/**
 * V3.2 P0-4: production loader for the unified approval pipeline.
 *
 * Gathers the facts the pure approval adapter needs from existing production
 * services (closed candles, paper account, venue pin) and runs the shared
 * `evaluateApproval` engine. No production database is contacted outside the
 * normal application connection and no exchange order is ever placed.
 */
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@/db";
import { PostgresKillSwitchStore } from "@/lib/v3/postgresKillSwitchStore";
import { paperTrades, signals as signalsTable } from "@/db/schema";
import { OPEN_SIGNAL_STATUSES, TF_MS, type AppSettings, type Timeframe } from "@/lib/config";
import { getCandles } from "./candles";
import type { MtfResult } from "./mtf";
import type { CandidateEvaluation } from "./signal";
import type { UniverseRow } from "./universe";
import type { MarketFlow } from "@/lib/providers/flow";
import { livePrice, livePriceOn } from "@/lib/stream/priceHub";
import { BTC_SYMBOL } from "./btc";
import {
  type KillSwitchStore,
  type FactorSeries,
  type OpenMarkPosition,
  type ReturnSeries,
  type RiskCandidate,
} from "@/lib/v3/portfolioRisk";
import { productionPin, evaluateProductionApproval, type ProductionApprovalFacts, type ProductionApprovalOutcome } from "@/lib/v3/productionApproval";
import { v3AdapterFor } from "@/lib/providers/registry";
import type { TimestampedValue } from "@/lib/v3/types";
import type { Candle } from "@/lib/providers/types";

/** A separate store per decision; its latch is shared and durable in PostgreSQL. */
export function productionKillSwitchStore(): KillSwitchStore {
  return new PostgresKillSwitchStore(pool);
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

async function loadOpenPositions(args: {
  settings: AppSettings;
  currentSignalId: string;
  atMs: number;
}): Promise<{ positions: OpenMarkPosition[]; reservations: RiskCandidate[]; symbols: string[] }> {
  const rows = await db
    .select({
      signalId: signalsTable.signalId,
      symbol: signalsTable.symbol,
      direction: signalsTable.direction,
      provider: signalsTable.provider,
      currentPrice: signalsTable.currentPrice,
      paperStatus: paperTrades.status,
      quantity: paperTrades.quantity,
      fillPrice: paperTrades.fillPrice,
      plannedEntry: paperTrades.plannedEntry,
      plannedStop: paperTrades.plannedStop,
      equityBefore: paperTrades.equityBefore,
      riskPct: paperTrades.riskPct,
      v3Exchange: paperTrades.v3Exchange,
      v3InstrumentId: paperTrades.v3InstrumentId,
      v3MarketType: paperTrades.v3MarketType,
      v3QuoteCurrency: paperTrades.v3QuoteCurrency,
      v3VenuePin: paperTrades.v3VenuePin,
      v3SignalCreatedAtMs: paperTrades.v3SignalCreatedAtMs,
    })
    .from(signalsTable)
    .leftJoin(paperTrades, eq(paperTrades.signalId, signalsTable.signalId))
    .where(inArray(signalsTable.status, OPEN_SIGNAL_STATUSES));
  const positions: OpenMarkPosition[] = [];
  const reservations: RiskCandidate[] = [];
  const symbols = new Set<string>();
  const defaultRiskPct = Math.min(0.5, args.settings.risk.riskPerTradePct);
  for (const r of rows) {
    if (r.signalId === args.currentSignalId) continue;
    if (r.paperStatus === "OVER_LIMIT") continue; // legacy account-full rows do not occupy the paper account
    const direction = r.direction === "SHORT" ? "SHORT" as const : "LONG" as const;
    symbols.add(r.symbol);
    const riskPct = r.riskPct ?? defaultRiskPct;
    const riskCash = (r.equityBefore && r.equityBefore > 0 ? r.equityBefore : args.settings.risk.paperEquity) * (riskPct / 100);
    if (r.paperStatus === "OPEN" && r.fillPrice !== null && r.quantity !== null && r.quantity > 0) {
      const quote = r.provider ? livePriceOn(r.symbol, r.provider) : undefined;
      const age = quote ? args.atMs - quote.updatedAt : Infinity;
      // Do not treat a stale database value or the entry price as a current mark.
      const mark = quote && quote.provider === r.provider && age >= -1_000 && age <= 30_000 ? quote.price : NaN;
      positions.push({
        id: r.signalId, symbol: r.symbol, direction, quantity: r.quantity,
        entryPrice: r.fillPrice, markPrice: mark, riskCash,
        entryFee: 0, exitFee: 0, accruedFunding: 0,
      });
      continue;
    }
    // A waiting signal or an older signal without a paper row still reserves capacity.
    const qty = r.quantity && r.quantity > 0 ? r.quantity : 0;
    const notional = qty > 0 && r.plannedEntry ? qty * r.plannedEntry
      : r.plannedEntry && r.plannedStop && Math.abs(r.plannedEntry - r.plannedStop) > 0 ? riskCash * (r.plannedEntry / Math.abs(r.plannedEntry - r.plannedStop)) : 0;
    reservations.push({
      id: r.signalId, symbol: r.symbol, direction, riskCash, notional,
      kind: r.paperStatus === "PLANNED" || r.paperStatus === null ? "PENDING" : "RESERVATION",
    });
  }
  return { positions, reservations, symbols: [...symbols] };
}

async function loadOpenInterest(exchange: string, symbol: string): Promise<TimestampedValue[] | null> {
  try {
    const adapter = v3AdapterFor(exchange);
    const fn = (adapter as unknown as { getOpenInterestHistory?: (a: { symbol: string; limit?: number }) => Promise<TimestampedValue[]> })?.getOpenInterestHistory;
    if (typeof fn !== "function") return null;
    const rows = await fn.call(adapter, { symbol, limit: 24 });
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export type SignalApprovalArgs = {
  ctx: { row: UniverseRow; mtf: MtfResult; settings: AppSettings; presetId: string; provider: string };
  rec: CandidateEvaluation;
  tf: Timeframe;
  flow: MarketFlow | null;
  signalId: string;
  quantity: number;
  notional: number;
  account: { equity: number; dayStartEquity: number; dayPnl: number; open: Array<{ symbol: string; tf: string; direction: string; riskPct: number }>; signalled?: string[] };
  atMs?: number;
  /** Test seam: deterministic data can be injected without touching the network. */
  overrides?: Partial<Pick<ProductionApprovalFacts, "closedCandles" | "openInterest" | "liquidations" | "series" | "factors" | "positions" | "reservations" | "killSwitchStore" | "previousRegime">>;
};

/** Evaluate one production setup through the shared V3 approval engine. */
export async function evaluateSignalApproval(args: SignalApprovalArgs): Promise<{
  outcome: ProductionApprovalOutcome;
  facts: ProductionApprovalFacts;
  pin: ReturnType<typeof productionPin>;
  candles: readonly CandleBar[];
}> {
  const { ctx, rec, tf, flow, signalId, quantity, notional, account } = args;
  const atMs = args.atMs ?? Date.now();
  const { row, mtf, settings } = ctx;
  const tfLimit = Math.max(40, settings.candlesPerTimeframe?.[tf] ?? 200);
  let candles = args.overrides?.closedCandles as CandleBar[] | undefined;
  let series = args.overrides?.series;
  let factors = args.overrides?.factors;
  let positions = args.overrides?.positions;
  let reservations = args.overrides?.reservations;
  let symbols: string[] = [row.symbol];
  if (!positions || !reservations) {
    const open = await loadOpenPositions({ settings, currentSignalId: signalId, atMs });
    positions = positions ?? open.positions;
    reservations = reservations ?? open.reservations;
    symbols = [...new Set([row.symbol, ...open.symbols])];
  }
  if (!candles || !series || !factors) {
    const loaded = await loadRiskSeries({ timeframe: tf, provider: ctx.provider, symbols, atMs, limit: tfLimit });
    if (!candles) candles = (loaded.candlesBySymbol.get(row.symbol) ?? []) as CandleBar[];
    if (!series) series = loaded.series;
    if (!factors) factors = loaded.factors ?? { btc: [], eth: [] };
  }
  const openInterest = args.overrides?.openInterest !== undefined
    ? args.overrides.openInterest
    : await loadOpenInterest(String(row.exchange), row.symbol);
  const leg = mtf.analyses[tf]?.legs[rec.direction];
  if (!leg) {
    // No entry leg means there is nothing valid to approve.
    const pin = productionPin({ atMs, exchange: row.exchange, symbol: row.symbol, instrumentId: `${row.symbol}-PERP`, flow, settings });
    const outcome: ProductionApprovalOutcome = {
      approved: false, status: "UNKNOWN",
      vetoes: [{ gate: "PIPELINE", reason: "Entry-timeframe leg state unavailable; cannot approve" }],
      result: undefined as unknown as ProductionApprovalOutcome["result"],
      input: undefined as unknown as ProductionApprovalOutcome["input"],
    };
    return { outcome, facts: undefined as unknown as ProductionApprovalFacts, pin, candles: candles ?? [] };
  }
  const facts: ProductionApprovalFacts = {
    atMs,
    timeframe: tf,
    mode: "PRODUCTION",
    exchange: row.exchange,
    symbol: row.symbol,
    instrumentId: `${row.symbol}-PERP`,
    rec,
    leg,
    closedCandles: candles,
    flow,
    openInterest,
    liquidations: args.overrides?.liquidations ?? null,
    previousRegime: args.overrides?.previousRegime ?? null,
    settings,
    account,
    positions,
    reservations,
    series,
    factors,
    killSwitchStore: args.overrides?.killSwitchStore ?? productionKillSwitchStore(),
    quantity,
    notional,
  };
  const pin = productionPin(facts);
  const outcome = await evaluateProductionApproval(facts);
  return { outcome, facts, pin, candles };
}
