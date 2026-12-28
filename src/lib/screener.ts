/** Filters and sorting of the screener. Pure, so the page and the tests share it. */
import type { BoardRow, ScreenReading } from "./types";

export type ScreenRow = Omit<BoardRow, "detail"> & { detail: BoardRow["detail"] & { reading: ScreenReading } };
export type WtLevels = { overbought: number; oversold: number };
export const FRAMES = ["1d", "4h", "1h", "15m"] as const;

const passes = (r: ScreenRow, prefix: string) => r.detail.gates.some((g) => g.name.startsWith(prefix) && g.pass);

export const SCREENS = [
  { id: "all", label: "Everything", hint: "Every pair and timeframe that was read.", test: () => true },
  { id: "setup", label: "Full setup", hint: "Every condition of the strategy is met.", test: (r: ScreenRow) => r.detail.setup },
  {
    id: "primaries",
    label: "SMC and Cipher B agree",
    hint: "Both main indicators point the same way. The confirmations may still be missing.",
    test: (r: ScreenRow) => passes(r, "Ultimate SMC") && passes(r, "VuManChu"),
  },
  { id: "smc", label: "Fresh SMC signal", hint: "Ultimate SMC gave a buy or sell in the last few candles.", test: (r: ScreenRow) => r.detail.reading.smc.signal !== null },
  { id: "oversold", label: "Oversold", hint: "WaveTrend is at or below the oversold level.", test: (r: ScreenRow, l: WtLevels) => isNum(r.detail.reading.wt.wt1) && r.detail.reading.wt.wt1 <= l.oversold },
  { id: "overbought", label: "Overbought", hint: "WaveTrend is at or above the overbought level.", test: (r: ScreenRow, l: WtLevels) => isNum(r.detail.reading.wt.wt1) && r.detail.reading.wt.wt1 >= l.overbought },
  { id: "divergence", label: "Divergence", hint: "Cipher B shows a recent bullish or bearish divergence.", test: (r: ScreenRow) => r.detail.reading.divergence !== null },
  {
    id: "aligned",
    label: "Timeframes aligned",
    hint: "1D, 4H, 1H and 15M all lean the same way.",
    test: (r: ScreenRow) => {
      const f = FRAMES.map((t) => r.detail.reading.frames[t]);
      return (f[0] === "BULLISH" || f[0] === "BEARISH") && f.every((x) => x === f[0]);
    },
  },
] as const;
export type ScreenId = (typeof SCREENS)[number]["id"];

export type Filters = {
  screen: ScreenId;
  tf: "" | "15m" | "1h" | "4h";
  trend: "" | "BULLISH" | "BEARISH";
  ema: "" | "above" | "below";
  macd: "" | "up" | "down";
  asi: "" | "up" | "down";
  minAtr: number;
  /** In millions of USDT. */
  minTurnover: number;
  find: string;
};
export const NO_FILTERS: Filters = { screen: "all", tf: "", trend: "", ema: "", macd: "", asi: "", minAtr: 0, minTurnover: 0, find: "" };

const CHOICES: { [K in "tf" | "trend" | "ema" | "macd" | "asi"]: readonly string[] } = {
  tf: ["15m", "1h", "4h"],
  trend: ["BULLISH", "BEARISH"],
  ema: ["above", "below"],
  macd: ["up", "down"],
  asi: ["up", "down"],
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const side = (want: "" | "above" | "below" | "up" | "down", value: number) => !want || value === (want === "above" || want === "up" ? 1 : -1);

/** Everything except the quick screen, so each quick screen can show its own count. */
export function matchesFilters(r: ScreenRow, f: Filters): boolean {
  const x = r.detail.reading;
  return (
    (!f.tf || r.timeframe === f.tf) &&
    (!f.trend || x.trend === f.trend) &&
    side(f.ema, x.ema.side) &&
    side(f.macd, x.macd) &&
    side(f.asi, x.asi) &&
    (!f.minAtr || (isNum(x.atrPct) && x.atrPct >= f.minAtr)) &&
    (!f.minTurnover || r.turnover24h >= f.minTurnover * 1e6) &&
    (!f.find || r.symbol.includes(f.find.trim().toUpperCase()))
  );
}

export function runScreen(rows: ScreenRow[], f: Filters, levels: WtLevels): { rows: ScreenRow[]; counts: Record<ScreenId, number> } {
  const base = rows.filter((r) => matchesFilters(r, f));
  const hits = SCREENS.map((s) => [s.id, base.filter((r) => s.test(r, levels))] as const);
  return {
    rows: hits.find(([id]) => id === f.screen)?.[1] ?? base,
    counts: Object.fromEntries(hits.map(([id, list]) => [id, list.length])) as Record<ScreenId, number>,
  };
}

export const SORTS = {
  pair: (r: ScreenRow) => r.symbol,
  change: (r: ScreenRow) => r.change24h,
  turnover: (r: ScreenRow) => r.turnover24h,
  wt: (r: ScreenRow) => r.detail.reading.wt.wt1,
  ema: (r: ScreenRow) => r.detail.reading.ema.distancePct,
  atr: (r: ScreenRow) => r.detail.reading.atrPct,
  score: (r: ScreenRow) => r.score,
} as const;
export type SortKey = keyof typeof SORTS;
export type Sort = { key: SortKey; dir: 1 | -1 };

/** Missing values go last in either direction; ties go to the busier pair. */
export function sortRows(rows: ScreenRow[], { key, dir }: Sort): ScreenRow[] {
  const get = SORTS[key];
  const missing = (v: unknown) => typeof v !== "string" && !isNum(v);
  return [...rows].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    if (missing(x) || missing(y)) return Number(missing(x)) - Number(missing(y));
    const order = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
    return order * dir || b.turnover24h - a.turnover24h || a.timeframe.localeCompare(b.timeframe);
  });
}

export function toQuery(f: Filters, s: Sort): string {
  const q = new URLSearchParams();
  for (const k of Object.keys(NO_FILTERS) as Array<keyof Filters>) if (f[k] !== NO_FILTERS[k]) q.set(k, String(f[k]));
  if (s.key !== "score" || s.dir !== -1) q.set("sort", `${s.key}.${s.dir === 1 ? "asc" : "desc"}`);
  return q.toString();
}

/** Reads filters from a link; anything unknown is ignored. */
export function fromQuery(q: Record<string, string | string[] | undefined>): { filters: Filters; sort: Sort } {
  const one = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const filters: Filters = { ...NO_FILTERS };
  if (SCREENS.some((s) => s.id === one("screen"))) filters.screen = one("screen") as ScreenId;
  for (const k of Object.keys(CHOICES) as Array<keyof typeof CHOICES>) if (CHOICES[k].includes(one(k))) Object.assign(filters, { [k]: one(k) });
  for (const k of ["minAtr", "minTurnover"] as const) filters[k] = Math.max(0, Number(one(k)) || 0);
  filters.find = one("find").slice(0, 20);
  const [key, dir] = one("sort").split(".");
  return { filters, sort: Object.hasOwn(SORTS, key) ? { key: key as SortKey, dir: dir === "asc" ? 1 : -1 } : { key: "score", dir: -1 } };
}

export function toCsv(rows: ScreenRow[]): string {
  const head = ["pair", "timeframe", "price", "change_24h_pct", "turnover_24h_usdt", "trend", "smc_structure", "smc_signal", "smc_signal_candles_ago", "cipher_trigger", "cipher_side", "wt1", "wt2", "ema200_distance_pct", "macd", "asi", "atr_pct", "setup_side", "score", "full_setup", "candle_closed_utc"];
  const updown = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");
  const body = rows.map((r) => {
    const x = r.detail.reading;
    return [
      r.symbol, r.timeframe, r.detail.price, r.change24h, r.turnover24h, x.trend.toLowerCase(), x.smc.structure, x.smc.signal?.side, x.smc.signal?.age,
      x.cipher?.trigger, x.cipher?.side, x.wt.wt1, x.wt.wt2, x.ema.distancePct, updown(x.macd), updown(x.asi), x.atrPct, r.detail.direction, r.score, r.detail.setup,
      new Date(x.closeTimeMs + 1).toISOString(),
    ];
  });
  return [head, ...body].map((l) => l.map((v) => String(v ?? "")).join(",")).join("\n") + "\n";
}
