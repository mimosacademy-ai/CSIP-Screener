/**
 * Gate V4 USDT-settled perpetual futures (public endpoints only).
 * Docs: https://www.gate.com/docs/developers/apiv4/en/futures/
 *
 *   BTCUSDT (canonical)  <->  BTC_USDT (Gate)
 *
 * Sizes are counted in contracts, not in coins, and times in seconds.
 */
import { TF_MS } from "@/lib/config";
import { type ContractMarket, marketOf } from "@/lib/markets";
import { finite, type MarketFlow, readBook, spreadPct } from "./flow";
import { fetchJson } from "./http";
import { decimalsIn, type KlineArgs, readBack } from "./paging";
import { type Candle, type InstrumentInfo, type MarketProvider, providerError, type Ticker } from "./types";

const HOST = process.env.GATE_API_HOST ?? "https://api.gateio.ws";

type RawContract = { name: string; type: string; quanto_multiplier: string; order_price_round: string; in_delisting?: boolean; status?: string; launch_time?: number; create_time?: number; contract_type?: string };
type RawTicker = { contract: string; last: string; low_24h: string; high_24h: string; change_percentage: string; volume_24h_base: string; volume_24h_quote: string; funding_rate: string; highest_bid?: string; lowest_ask?: string; total_size: string };
type RawCandle = { t: number; v: number | string; o: string; h: string; l: string; c: string; sum: string };

export const toGateContract = (symbol: string) => `${symbol.replace(/USDT$/, "")}_USDT`;
export function fromGateContract(name: string): string | null {
  const m = /^(.+)_USDT$/.exec(name);
  return m ? `${m[1]}USDT` : null;
}

const call = <T>(name: string, query: Record<string, string | number | undefined> = {}, opts: { retries?: number; timeoutMs?: number } = {}) =>
  fetchJson<T>({ host: HOST, path: `/api/v4/futures/usdt/${name}`, query, rateLimitPerSecond: 10, ...opts });

/** A type this does not know is never taken for a coin. */
function market(symbol: string, type: string | undefined): ContractMarket {
  if (!type || type === "crypto") return marketOf(symbol);
  return type === "stocks" ? "stock" : type === "metals" || type === "commodities" ? "commodity" : "other";
}

/** Coins in one contract. */
const contractSize = new Map<string, number>();
async function sizeOf(symbol: string): Promise<number> {
  if (!contractSize.has(symbol)) await listInstruments();
  const size = contractSize.get(symbol);
  if (!size) throw providerError(`Gate does not list ${symbol}`);
  return size;
}

let listing: Promise<InstrumentInfo[]> | null = null;
/** A scan asks for many pairs at once; the list is then downloaded once. */
const listInstruments = () => (listing ??= readInstruments().finally(() => (listing = null)));

async function readInstruments(): Promise<InstrumentInfo[]> {
  return (await call<RawContract[]>("contracts")).flatMap((c) => {
    const symbol = fromGateContract(c.name);
    if (!symbol || c.type !== "direct" || c.in_delisting || (c.status && c.status !== "trading")) return [];
    contractSize.set(symbol, Number(c.quanto_multiplier));
    const listed = c.launch_time || c.create_time;
    return [{
      symbol, providerSymbol: c.name, baseCoin: symbol.replace(/USDT$/, ""), quoteCoin: "USDT", tickSize: Number(c.order_price_round), pricePrecision: decimalsIn(c.order_price_round),
      status: "Trading", listedAt: listed ? listed * 1000 : null, market: market(symbol, c.contract_type), provider: "GATE",
    }];
  });
}

/** Prices and spreads come in one answer. Asked for together, it is downloaded once. */
let asking: Promise<RawTicker[]> | null = null;
const allTickers = () => (asking ??= call<RawTicker[]>("tickers").finally(() => (asking = null)));

async function listTickers(): Promise<Ticker[]> {
  const ts = Date.now();
  return (await allTickers()).flatMap((t) => {
    const symbol = fromGateContract(t.contract);
    if (!symbol) return [];
    return [{
      symbol, lastPrice: Number(t.last), volume24h: Number(t.volume_24h_base), turnover24h: Number(t.volume_24h_quote), priceChangePct24h: Number(t.change_percentage),
      high24h: Number(t.high_24h), low24h: Number(t.low_24h), ts,
    }];
  });
}

async function listSpreads(): Promise<Map<string, number>> {
  return new Map(
    (await allTickers()).flatMap((t): Array<[string, number]> => {
      const symbol = fromGateContract(t.contract);
      const spread = spreadPct(Number(t.highest_bid), Number(t.lowest_ask));
      return symbol && spread !== null ? [[symbol, spread]] : [];
    }),
  );
}

async function getKlines(args: KlineArgs): Promise<Candle[]> {
  const step = TF_MS[args.tf];
  const size = await sizeOf(args.symbol);
  let any = false;
  return readBack(
    args,
    () => 1000,
    async (end, count) => {
      const newest = Math.floor((end ?? Date.now()) / step) * step;
      const query = { contract: toGateContract(args.symbol), interval: args.tf, from: (newest - (count - 1) * step) / 1000, to: newest / 1000 };
      const rows = await call<RawCandle[]>("candlesticks", query).catch((e: { status?: number }) => {
        if (any && e.status === 400) return []; // further back than Gate keeps
        throw e;
      });
      any = true;
      return rows.map((r) => ({
        openTimeMs: r.t * 1000, closeTimeMs: r.t * 1000 + step - 1, open: Number(r.o), high: Number(r.h), low: Number(r.l), close: Number(r.c), volume: Number(r.v) * size, turnover: Number(r.sum),
      }));
    },
  );
}

const ticker = async (symbol: string) => (await call<RawTicker[]>("tickers", { contract: toGateContract(symbol) }))[0];

async function getFlow(symbol: string): Promise<MarketFlow> {
  type Row = { p: string; s: number | string };
  const [size, book, t] = await Promise.all([sizeOf(symbol), call<{ asks: Row[]; bids: Row[]; current: number }>("order_book", { contract: toGateContract(symbol), limit: 100 }), ticker(symbol)]);
  const side = (rows: Row[] | undefined) => (rows ?? []).map(({ p, s }): [number, number] => [Number(p), Number(s) * size]).filter(([p, q]) => p > 0 && q > 0);
  return {
    exchange: "GATE", instrument: "USDT_PERPETUAL", symbol, ...readBook(side(book.bids), side(book.asks)),
    fundingRate: finite(t?.funding_rate), turnover24h: finite(t?.volume_24h_quote), openInterestUsd: t ? finite(Number(t.total_size) * size * Number(t.last)) : null,
    exchangeTimeMs: book.current ? Math.round(book.current * 1000) : null, receivedAtMs: Date.now(),
  };
}

/** Asks for market data itself, so a block on it is noticed. */
export async function probeGate(): Promise<void> {
  if (!(await call<RawCandle[]>("candlesticks", { contract: "BTC_USDT", interval: "15m", limit: 1 }, { retries: 0, timeoutMs: 8000 })).length) throw providerError("no candles");
}

export const gateProvider: MarketProvider = {
  id: "GATE", label: "Gate V4 (USDT perpetuals)", exchange: "GATE", reachable: true,
  listInstruments, listTickers, getKlines, listSpreads, getFlow,
  getFundingRate: async (symbol) => finite((await ticker(symbol))?.funding_rate),
};
