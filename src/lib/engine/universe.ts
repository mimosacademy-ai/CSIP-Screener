/**
 * Cryptocurrency universe selection — Top-N USDT linear perpetuals ranked by
 * 24-hour turnover. Derived live from the exchange; nothing is hardcoded.
 * Excludes non-tradable / suspended contracts and pre-listing instruments.
 */
import { desc, eq, inArray, lt, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { instruments } from "@/db/schema";
import { getProvider } from "@/lib/providers";
import { pooledMap } from "@/lib/providers/http";
import type { AppSettings } from "@/lib/config";
import { marketOf } from "@/lib/markets";
import type { InstrumentInfo, Ticker } from "@/lib/providers/types";

export type UniverseRow = {
  rank: number;
  symbol: string;
  baseCoin: string;
  provider: string;
  exchange: string;
  tickSize: number;
  pricePrecision: number;
  status: string;
  turnover24h: number;
  volume24h: number;
  lastPrice: number | null;
  priceChangePct24h: number | null;
  historyOk: boolean;
};

/** Contract details are megabytes of text that rarely change, so they are read every ten minutes and not on every scan. */
const CONTRACTS_MS = 10 * 60_000;
const g = globalThis as typeof globalThis & { __contracts?: { provider: string; at: number; infos: InstrumentInfo[] } };
async function contracts(provider: Awaited<ReturnType<typeof getProvider>>): Promise<InstrumentInfo[]> {
  const known = g.__contracts;
  if (known?.provider === provider.id && Date.now() - known.at < CONTRACTS_MS) return known.infos;
  const infos = await provider.listInstruments();
  if (infos.length) g.__contracts = { provider: provider.id, at: Date.now(), infos };
  return infos;
}

export async function refreshUniverse(settings: AppSettings): Promise<{
  rows: UniverseRow[];
  provider: string;
  totalInstruments: number;
  totalTickers: number;
  excluded: { nonTradable: number; quoteMismatch: number; lowTurnover: number; missingTicker: number; otherMarket: number; wideSpread: number; bigMove: number; newListing: number };
}> {
  const provider = await getProvider();
  // Without spreads the list still loads; the risk manager then checks each setup's own order book.
  const [infos, tickers, spreads] = await Promise.all([contracts(provider), provider.listTickers(), provider.listSpreads?.().catch(() => null) ?? null]);
  const tickerMap = new Map<string, Ticker>(tickers.map((t) => [t.symbol, t]));

  const excluded = { nonTradable: 0, quoteMismatch: 0, lowTurnover: 0, missingTicker: 0, otherMarket: 0, wideSpread: 0, bigMove: 0, newListing: 0 };
  const candidates: Array<InstrumentInfo & { turnover: number; volume: number; last: number; changePct: number }> = [];
  for (const info of infos) {
    const isTradable = info.status === "Trading";
    if (!isTradable) {
      excluded.nonTradable++;
      continue;
    }
    if (info.quoteCoin !== "USDT") {
      excluded.quoteMismatch++;
      continue;
    }
    const market = info.market ?? marketOf(info.symbol);
    if (market === "other" || !settings.markets[market]) {
      excluded.otherMarket++;
      continue;
    }
    if (settings.minListingDays > 0 && info.listedAt && Date.now() - info.listedAt < settings.minListingDays * 86_400_000) {
      excluded.newListing++;
      continue;
    }
    const t = tickerMap.get(info.symbol);
    if (!t || !Number.isFinite(t.lastPrice) || t.lastPrice <= 0) {
      excluded.missingTicker++;
      continue;
    }
    if (t.turnover24h < settings.minTurnover24hUsd) {
      excluded.lowTurnover++;
      continue;
    }
    if (settings.maxMove24hPct > 0 && Math.abs(t.priceChangePct24h) > settings.maxMove24hPct) {
      excluded.bigMove++;
      continue;
    }
    const spread = spreads?.get(info.symbol) ?? null;
    if (spreads && (spread === null || spread > settings.maxSpreadPct)) {
      excluded.wideSpread++;
      continue;
    }
    candidates.push({
      ...info,
      turnover: t.turnover24h,
      volume: t.volume24h,
      last: t.lastPrice,
      changePct: t.priceChangePct24h,
    });
  }

  candidates.sort((a, b) => b.turnover - a.turnover);
  const selected = candidates.slice(0, settings.universeSize);

  const existing = await db
    .select({ symbol: instruments.symbol, historyOk: instruments.historyOk })
    .from(instruments)
    .where(
      inArray(
        instruments.symbol,
        selected.map((s) => s.symbol),
      ),
    );
  const historyMap = new Map(existing.map((e) => [e.symbol, e.historyOk]));

  const rows: UniverseRow[] = selected.map((c, idx) => ({
    rank: idx + 1,
    symbol: c.symbol,
    baseCoin: c.baseCoin,
    provider: provider.id,
    exchange: provider.exchange,
    tickSize: c.tickSize,
    pricePrecision: c.pricePrecision,
    status: c.status,
    turnover24h: c.turnover,
    volume24h: c.volume,
    lastPrice: c.last,
    priceChangePct24h: c.changePct,
    historyOk: historyMap.get(c.symbol) ?? false,
  }));

  if (rows.length) {
    // Pairs that dropped out keep their row but lose their rank, or the backtest would still pick them.
    await db.update(instruments).set({ rank: 9999 }).where(notInArray(instruments.symbol, rows.map((r) => r.symbol)));
    const updatedAt = new Date();
    await db
      .insert(instruments)
      .values(rows.map((r) => ({ ...r, quoteCoin: "USDT", updatedAt })))
      .onConflictDoUpdate({
        target: instruments.symbol,
        set: {
          provider: sql`excluded.provider`,
          exchange: sql`excluded.exchange`,
          tickSize: sql`excluded.tick_size`,
          pricePrecision: sql`excluded.price_precision`,
          status: sql`excluded.status`,
          turnover24h: sql`excluded.turnover_24h`,
          volume24h: sql`excluded.volume_24h`,
          lastPrice: sql`excluded.last_price`,
          priceChangePct24h: sql`excluded.price_change_pct_24h`,
          rank: sql`excluded.rank`,
          updatedAt,
        },
      });
  }

  return { rows, provider: provider.id, totalInstruments: infos.length, totalTickers: tickers.length, excluded };
}

/** The pairs of the last selection. Ones that dropped out keep their row, without a rank. */
export async function getUniverse(limit?: number): Promise<UniverseRow[]> {
  const q = db.select().from(instruments).where(lt(instruments.rank, 9999)).orderBy(desc(instruments.turnover24h)).limit(limit ?? 300);
  const rows = await q;
  return rows
    .map((r, idx) => ({
      rank: r.rank && r.rank < 9999 ? r.rank : idx + 1,
      symbol: r.symbol,
      baseCoin: r.baseCoin,
      provider: r.provider,
      exchange: r.exchange,
      tickSize: r.tickSize,
      pricePrecision: r.pricePrecision,
      status: r.status,
      turnover24h: r.turnover24h,
      volume24h: r.volume24h,
      lastPrice: r.lastPrice,
      priceChangePct24h: r.priceChangePct24h,
      historyOk: r.historyOk,
    }))
    .sort((a, b) => a.rank - b.rank);
}

export async function markHistoryOk(symbols: string[]) {
  if (!symbols.length) return;
  await db
    .update(instruments)
    .set({ historyOk: true, updatedAt: new Date() })
    .where(inArray(instruments.symbol, symbols));
}

export async function touchPrices(tickers: TickerForUpdate[]) {
  if (!tickers.length) return;
  for (const t of tickers) {
    await db
      .update(instruments)
      .set({ lastPrice: t.lastPrice, priceChangePct24h: t.priceChangePct24h, updatedAt: new Date() })
      .where(eq(instruments.symbol, t.symbol));
  }
}

export type TickerForUpdate = { symbol: string; lastPrice: number; priceChangePct24h: number };

export { pooledMap };
