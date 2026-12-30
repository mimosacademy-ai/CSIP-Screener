/**
 * The three levels of what the scanner sees. Pure, so the server, the page and the tests share it.
 *
 *  1. CONFIRMED   a published signal. It is made in v3scanner.ts and never here.
 *  2. DEVELOPING  most conditions hold on the last closed candle, and it is known what is still missing.
 *  3. WATCHLIST   something is going on, but too little of the setup is there.
 *
 * Nothing here decides on a trade: a chart can only become a signal by meeting every condition of the strategy.
 */
import type { BoardRow } from "@/lib/types";

export type Level = "DEVELOPING" | "WATCHLIST" | "NONE";
export type Missing = { name: string; reason: string };
export type SetupView = {
  symbol: string; timeframe: string; direction: "LONG" | "SHORT"; level: Level; score: number;
  /** Of the seven conditions about the chart, the ones that hold. */
  met: string[]; missing: Missing[];
  /** The price that has to be passed, when what is missing depends on one. */
  trigger: { price: number; high?: number; label: string } | null;
  /** Every condition holds on the closed candle and only approval or the pair's hold stands in the way. */
  ready: boolean; hold: string | null; why: string;
  price: number; checkedAt: string; candleCloseMs: number | null; change24h: number | null; turnover24h: number;
};

/** The conditions about the chart. The stop, the reward and the score follow from them. */
const CHART = ["Ultimate SMC", "VuManChu", "EMA", "MACD", "ASI", "ATR", "Higher timeframes"] as const;
const PRIMARY = ["Ultimate SMC", "VuManChu"] as const;
export const CHART_CONDITIONS = CHART.length;
/** Conditions a developing setup has, one of the two main indicators and the higher timeframes among them. */
export const DEVELOPING_MIN = 5;
/** A move this large in a day puts a pair on the watchlist whatever its indicators say. */
export const WATCH_MOVE_PCT = 10;

type Detail = BoardRow["detail"];
const gate = (d: Detail, prefix: string) => d.gates.find((g) => g.name.startsWith(prefix));
const holds = (d: Detail, prefix: string) => gate(d, prefix)?.pass === true;

function triggerOf(d: Detail): SetupView["trigger"] {
  const long = d.direction === "LONG";
  const { levels } = d;
  if (d.setup) return levels?.zoneLow != null && levels.zoneHigh != null ? { price: levels.zoneLow, high: levels.zoneHigh, label: "Entry zone" } : null;
  if (!levels) return null;
  if (!holds(d, "Ultimate SMC")) {
    const swing = long ? levels.swingHigh : levels.swingLow;
    // Once price is past the level there is nothing left to wait for there.
    if (swing != null && (long ? swing > d.price : swing < d.price)) return { price: swing, label: long ? "A candle must close above the last swing high" : "A candle must close below the last swing low" };
  }
  if (!holds(d, "EMA") && levels.ema != null) return { price: levels.ema, label: `A candle must close ${long ? "above" : "below"} the EMA200` };
  return null;
}

/** `published` holds the charts that already have a signal, as symbol:timeframe:direction. */
export function classify(row: BoardRow, holdsBySymbol: Record<string, string> = {}, published: ReadonlySet<string> = new Set()): SetupView | null {
  const d = row.detail;
  if (published.has(`${row.symbol}:${row.timeframe}:${d.direction}`) || row.entryStatus === "NEW" || row.entryStatus === "PUBLISHED") return null;
  const hold = holdsBySymbol[row.symbol] ?? null;
  const met = CHART.filter((c) => holds(d, c));
  const primaries = PRIMARY.filter((c) => holds(d, c)).length;
  const data = holds(d, "Data");
  const smc = holds(d, "Ultimate SMC");
  // Without an SMC signal there is no stop, so those checks have nothing to say yet.
  const missing = d.gates.filter((g) => !g.pass && (smc || !/^(Stop|Reward|Minimum)/.test(g.name))).map(({ name, reason }) => ({ name, reason }));
  if (!smc && missing.length) missing.push({ name: "Stop, reward and score", reason: "Checked once there is an SMC signal" });
  if (hold) missing.push({ name: "Pair on hold", reason: hold });
  if (d.setup && !hold) missing.push({ name: "Approval", reason: row.entryStatus === "NOT_APPROVED" ? "The panel or the risk manager did not approve it on this candle" : "The panel is judging it" });

  let level: Level = "NONE";
  let why = "";
  if (!data) why = "Not enough closed candles";
  else if (d.setup || (primaries >= 1 && met.length >= DEVELOPING_MIN && holds(d, "Higher timeframes"))) {
    level = "DEVELOPING";
    why = d.setup ? "Every chart condition holds" : `${met.length} of ${CHART.length} chart conditions hold`;
  } else if (primaries >= 1) {
    level = "WATCHLIST";
    why = `${primaries === 2 ? "SMC and Cipher B agree" : smc ? "Fresh SMC signal" : "Cipher B trigger"}, without ${CHART.filter((c) => !met.includes(c)).join(", ")}`;
  } else if (met.length >= CHART.length - PRIMARY.length) {
    level = "WATCHLIST";
    why = "The trend agrees on every timeframe; no SMC or Cipher B signal yet";
  } else if (row.change24h !== null && Math.abs(row.change24h) >= WATCH_MOVE_PCT) {
    level = "WATCHLIST";
    why = `Moved ${row.change24h > 0 ? "+" : ""}${row.change24h.toFixed(1)}% in 24 hours`;
  }
  return {
    symbol: row.symbol, timeframe: row.timeframe, direction: d.direction, level, score: row.score, met: d.gates.filter((g) => g.pass && CHART.some((c) => g.name.startsWith(c))).map((g) => g.name), missing,
    trigger: level === "DEVELOPING" ? triggerOf(d) : null, ready: d.setup, hold, why, price: d.price, checkedAt: row.checkedAt, candleCloseMs: d.reading?.closeTimeMs ?? null, change24h: row.change24h, turnover24h: row.turnover24h,
  };
}

/** Closest to a signal first. */
export const byCloseness = (a: SetupView, b: SetupView) => Number(b.ready) - Number(a.ready) || b.met.length - a.met.length || b.score - a.score || a.symbol.localeCompare(b.symbol);
