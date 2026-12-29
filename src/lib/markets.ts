/**
 * What a contract follows. Binance and Bybit say so themselves, and their word is used.
 * Pionex lists tokenised shares and commodities next to coins without saying which is
 * which, so there this goes by the name: shares and share
 * funds end in X (AAPLX, QQQX), apart from the coins that happen to end in X too.
 */
export const MARKETS = ["crypto", "stock", "commodity"] as const;
export type Market = (typeof MARKETS)[number];
/** `other` is anything else, such as currencies; it is never scanned. */
export type ContractMarket = Market | "other";
export const MARKET_LABEL: Record<Market, string> = { crypto: "Crypto", stock: "Stocks", commodity: "Commodities" };

const COINS_IN_X = new Set("ARX AVAX BEAMX BNX CFX CVX DYDX FRAX GMX IMX INX KMX MYX NEX ORDX POLYX PYX QUBIX SLX SNX SPX STX TRX WAX ZRX".split(" "));
const SHARES = new Set("ANT ANTHROPIC CBRS HYUNDAI OPENAI SKHY SMSN".split(" "));
const COMMODITIES = new Set("BRENTOIL CL COPPER NATGAS PAXG UKOIL USOIL WTI XAG XAU XAUT XPD XPT".split(" "));

export function marketOf(symbol: string): Market {
  const base = symbol.toUpperCase().replace(/USDT$/, "");
  if (COMMODITIES.has(base)) return "commodity";
  if (SHARES.has(base)) return "stock";
  // Contract revisions carry a version or a leading digit: SNDKXV1, 8SNDKX.
  const name = base.replace(/V\d+$/, "").replace(/^\d+(?=[A-Z]{3,}X$)/, "");
  return /^[A-Z]+X$/.test(name) && !COINS_IN_X.has(name) ? "stock" : "crypto";
}
