/**
 * Cryptocurrency universe selection — Top-N USDT linear perpetuals ranked by
 * 24-hour turnover. Derived live from the exchange; nothing is hardcoded.
 * Excludes non-tradable / suspended contracts and pre-listing instruments.
 *
 * A pair with a wide spread, an extreme move or a recent listing keeps its place: it is
 * followed and analysed like any other, but it is on hold and cannot give a signal.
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
  /** Why this pair may not give a signal now, although it is analysed. */
  hold?: string | null;
};

export type Excluded = { nonTradable: number; quoteMismatch: number; lowTurnover: number; missingTicker: number; otherMarket: number };
export type Held = { wideSpread: number; bigMove: number; newListing: number };
export type Listed = InstrumentInfo & { turnover: number; volume: number; last: number; changePct: number; hold: string | null; held: keyof Held | null };
type Limits = Pick<AppSettings, "markets" | "minListingDays" | "minTurnover24hUsd" | "maxMove24hPct" | "maxSpreadPct">;

/** Every tradable USDT perpetual of the wanted markets, most traded first, and why the others are not among them. */
export function eligiblePairs(infos: InstrumentInfo[], tickers: Ticker[], spreads: Map<string, number> | null, s: Limits, now = Date.now()): { pairs: Listed[]; excluded: Excluded } {
  const bySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  const excluded: Excluded = { nonTradable: 0, quoteMismatch: 0, lowTurnover: 0, missingTicker: 0, otherMarket: 0 };
  const pairs = new Map<string, Listed>();
  for (const info of infos) {
    if (info.status !== "Trading") { excluded.nonTradable++; continue; }
    if (info.quoteCoin !== "USDT") { excluded.quoteMismatch++; continue; }
    const market = info.market ?? marketOf(info.symbol);
    if (market === "other" || !s.markets[market]) { excluded.otherMarket++; continue; }
    const t = bySymbol.get(info.symbol);
    if (!t || !Number.isFinite(t.lastPrice) || t.lastPrice <= 0 || !Number.isFinite(t.turnover24h)) { excluded.missingTicker++; continue; }
    if (t.turnover24h < s.minTurnover24hUsd) { excluded.lowTurnover++; continue; }
    const spread = spreads?.get(info.symbol) ?? null;
    const days = info.listedAt ? (now - info.listedAt) / 86_400_000 : null;
    let held: keyof Held | null = null;
    let hold: string | null = null;
    if (s.minListingDays > 0 && days !== null && days < s.minListingDays) {
      held = "newListing";
      hold = `Listed ${Math.max(0, Math.floor(days))} days ago, at least ${s.minListingDays} needed`;
    } else if (s.maxMove24hPct > 0 && Math.abs(t.priceChangePct24h) > s.maxMove24hPct) {
      held = "bigMove";
      hold = `Moved ${t.priceChangePct24h.toFixed(1)}% in 24 hours, at most ${s.maxMove24hPct}% allowed`;
    } else if (spreads && (spread === null || spread > s.maxSpreadPct)) {
      held = "wideSpread";
      hold = spread === null ? "The exchange gives no spread" : `Spread is ${spread.toFixed(3)}%, at most ${s.maxSpreadPct}% allowed`;
    }
    // Keyed by symbol, so a contract listed twice is followed once.
    pairs.set(info.symbol, { ...info, turnover: t.turnover24h, volume: t.volume24h, last: t.lastPrice, changePct: t.priceChangePct24h, hold, held });
  }
  return { pairs: [...pairs.values()].sort((a, b) => b.turnover - a.turnover || a.symbol.localeCompare(b.symbol)), excluded };
}

/**
 * The pairs to follow. Between two choices the members stay, so that pairs near the last place do not
 * come and go with every scan; one that stopped trading is replaced at once.
 */
export function chooseMembers(pairs: Listed[], size: number, members: ReadonlySet<string> | null): Listed[] {
  if (!members) return pairs.slice(0, size);
  const kept = pairs.filter((p) => members.has(p.symbol)).slice(0, size);
  const names = new Set(kept.map((p) => p.symbol));
  const added = pairs.filter((p) => !names.has(p.symbol)).slice(0, size - kept.length);
  return [...kept, ...added].sort((a, b) => b.turnover - a.turnover || a.symbol.localeCompare(b.symbol));
}

/** Contract details are megabytes of text that rarely change, so they are read every ten minutes and not on every scan. */
const CONTRACTS_MS = 10 * 60_000;
type Chosen = { provider: string; at: number; size: number; markets: string; symbols: Set<string> };
const g = globalThis as typeof globalThis & { __contracts?: { provider: string; at: number; infos: InstrumentInfo[] }; __chosen?: Chosen };

/** When the list was last chosen, and how many pairs came and went with it. */
export const lastChosenAt = (): number | null => g.__chosen?.at ?? null;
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
  /** Pairs that qualify, whether or not they are among the first `universeSize`. */
  eligible: number;
  excluded: Excluded;
  held: Held;
}> {
  const provider = await getProvider();
  // Without spreads the list still loads; the risk manager then checks each setup's own order book.
  const [infos, tickers, spreads] = await Promise.all([contracts(provider), provider.listTickers(), provider.listSpreads?.().catch(() => null) ?? null]);
  const { pairs, excluded } = eligiblePairs(infos, tickers, spreads, settings);

  const now = Date.now();
  const markets = JSON.stringify([settings.markets, settings.minTurnover24hUsd]);
  const known = g.__chosen;
  // The timer and the scan both come here, so a second of tolerance keeps one from missing the other's turn.
  const due = !known || known.provider !== provider.id || known.size !== settings.universeSize || known.markets !== markets || now - known.at >= settings.universeRefreshSeconds * 1000 - 1000;
  const selected = chooseMembers(pairs, settings.universeSize, due ? null : known.symbols);
  if (selected.length) g.__chosen = { provider: provider.id, at: due ? now : known.at, size: settings.universeSize, markets, symbols: new Set(selected.map((p) => p.symbol)) };
  const held: Held = { wideSpread: 0, bigMove: 0, newListing: 0 };
  for (const p of selected) if (p.held) held[p.held]++;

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
    hold: c.hold,
  }));

  if (rows.length) {
    // Pairs that dropped out keep their row but lose their rank, or the backtest would still pick them.
    await db.update(instruments).set({ rank: 9999 }).where(notInArray(instruments.symbol, rows.map((r) => r.symbol)));
    const updatedAt = new Date();
    await db
      .insert(instruments)
      .values(rows.map(({ hold: _hold, ...r }) => ({ ...r, quoteCoin: "USDT", updatedAt })))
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

  return { rows, provider: provider.id, totalInstruments: infos.length, totalTickers: tickers.length, eligible: pairs.length, excluded, held };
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
