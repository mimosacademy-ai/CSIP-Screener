/** What the prices on a page may be called. Pure, and used by the server and the browser alike. */
export type FeedState = "LIVE" | "RECONNECTING" | "BACKUP ACTIVE" | "STALE DATA" | "DISCONNECTED";

/** Within this time an interruption is expected to mend itself. */
export const RECONNECT_MS = 60_000;
/** After this long without a price nothing is coming. */
export const LOST_MS = 5 * 60_000;

/** `sinceAt` is when the connection was first tried, for the time before any price. */
export function feedState(a: { now: number; lastPriceAt: number | null; sinceAt: number; failover: boolean; staleMs: number }): FeedState {
  const silent = a.now - (a.lastPriceAt ?? a.sinceAt);
  if (a.lastPriceAt !== null && silent <= a.staleMs) return a.failover ? "BACKUP ACTIVE" : "LIVE";
  if (silent <= RECONNECT_MS) return "RECONNECTING";
  return a.lastPriceAt !== null && silent <= LOST_MS ? "STALE DATA" : "DISCONNECTED";
}

/** The same as the page sees it: what the server says holds only while the server is heard. */
export function pageState(a: { now: number; server: FeedState | null; linked: boolean; heardAt: number | null; sinceAt: number; staleMs: number }): FeedState {
  const silent = a.now - (a.heardAt ?? a.sinceAt);
  const good = a.server === "LIVE" || a.server === "BACKUP ACTIVE";
  if (a.linked && a.server && (!good || (a.heardAt !== null && silent <= a.staleMs))) return a.server;
  if (silent <= RECONNECT_MS) return "RECONNECTING";
  return a.heardAt !== null && silent <= LOST_MS ? "STALE DATA" : "DISCONNECTED";
}

const NAMES: Record<string, string> = { BINANCE: "Binance", BYBIT: "Bybit", PIONEX: "Pionex", OKX: "OKX", BITGET: "Bitget", GATE: "Gate" };
export const exchangeName = (id: string | null | undefined) => (id ? (NAMES[id] ?? id) : "");
export const sourceLabel = (id: string, failover: boolean) => `${failover ? "Backup" : "Primary"} Data Source: ${exchangeName(id)}`;
