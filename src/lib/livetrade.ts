/**
 * The trader's own trade, made by hand on their exchange: what to check before it and what it is worth now.
 * Pure, and in Malay. Nothing here says that a trade will win; the checks are about the size of a loss.
 */
import type { Direction } from "@/lib/config";
import { levelProblem, netRiskReward, positionSize, type PositionSize } from "@/lib/engine/trade";

export type OwnTrade = {
  id: string;
  symbol: string;
  direction: Direction;
  /** The trader's own fill, not a price of this app. */
  entry: number;
  stop: number;
  target: number;
  quantity: number;
  costPct: number;
  /** What the first stop would lose, costs included: 1R of this trade. */
  riskUsdt: number;
  openedAt: number;
  exit?: number;
  closedAt?: number;
  lesson?: string;
};

export type Bar = { time: number; open: number; high: number; low: number; close: number };

/** Puts one live price into the newest bar, or starts the next one. Times are in seconds. */
export function addPrice(last: Bar, price: number, nowMs: number, stepMs: number): Bar | null {
  const time = (Math.floor(nowMs / stepMs) * stepMs) / 1000;
  if (time < last.time) return null;
  if (time > last.time) return { time, open: price, high: price, low: price, close: price };
  return { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price };
}

const cost = (entry: number, quantity: number, costPct: number) => (entry * quantity * costPct) / 100;

export const riskOf = (entry: number, stop: number, quantity: number, costPct: number) => Math.abs(entry - stop) * quantity + cost(entry, quantity, costPct);

/** Result at a price, estimated costs taken off. */
export function resultAt(t: OwnTrade, price: number): { usdt: number; r: number } {
  const usdt = (t.direction === "LONG" ? 1 : -1) * (price - t.entry) * t.quantity - cost(t.entry, t.quantity, t.costPct);
  return { usdt, r: t.riskUsdt > 0 ? usdt / t.riskUsdt : 0 };
}

/** What an open trade can still lose at its present stop. A stop beyond the entry can lose nothing more. */
export const openRisk = (t: OwnTrade) => Math.max(0, -resultAt(t, t.stop).usdt);

export function reached(t: OwnTrade, price: number): "STOP" | "TARGET" | null {
  const sign = t.direction === "LONG" ? 1 : -1;
  if (sign * (price - t.stop) <= 0) return "STOP";
  return sign * (price - t.target) >= 0 ? "TARGET" : null;
}

export function summary(closed: OwnTrade[]) {
  const all = closed.filter((t) => t.exit !== undefined).map((t) => resultAt(t, t.exit!));
  return { count: all.length, wins: all.filter((x) => x.usdt > 0).length, usdt: all.reduce((a, x) => a + x.usdt, 0), averageR: all.length ? all.reduce((a, x) => a + x.r, 0) / all.length : 0 };
}

/** Room kept between the stop and forced closing, in percent of the price. Exchanges close earlier on small coins. */
const LIQUIDATION_ROOM_PCT = 2;
/** The most leverage at which the stop should still come before forced closing. An estimate: each exchange has its own rule. */
export const maxLeverage = (entry: number, stop: number) => Math.max(1, Math.floor(100 / ((Math.abs(entry - stop) / entry) * 100 + LIQUIDATION_ROOM_PCT)));

export type PlanInput = {
  live: boolean;
  source: string;
  price: number | null;
  direction: Direction | null;
  entry: number;
  stop: number;
  target: number;
  equity: number;
  riskPct: number;
  /** What the open trades can still lose together. */
  openRiskUsdt: number;
  costPct: number;
  atr: number | null;
  ema200: number | null;
  spreadPct: number | null;
  maxSpreadPct: number;
  /** As a fraction. Above zero, longs pay shorts. */
  fundingRate: number | null;
};
export type CheckState = "OK" | "WARN" | "BAD" | "WAIT";
export type Check = { id: string; title: string; state: CheckState; now: string; why: string };

const n = (v: number, d = 1) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/** Levels that can be sized, or null while something is missing or on the wrong side. */
export function planOf(p: PlanInput): { direction: Direction; size: PositionSize; rr: number } | null {
  if (!p.direction || levelProblem(p.direction, p.entry, p.stop, [p.target])) return null;
  const size = positionSize(p.equity, p.riskPct, p.entry, p.stop, p.costPct);
  return size && { direction: p.direction, size, rr: netRiskReward(p.entry, p.stop, p.target, p.costPct) };
}

export function planChecks(p: PlanInput): Check[] {
  const plan = planOf(p);
  const wait = "Isi arah, stop loss dan sasaran dahulu.";
  const need = (f: (x: NonNullable<typeof plan>) => [CheckState, string]): [CheckState, string] => (plan ? f(plan) : ["WAIT", wait]);
  const make = (id: string, title: string, [state, now]: [CheckState, string], why: string): Check => ({ id, title, state, now, why });

  const levels = (): [CheckState, string] => {
    if (!p.direction) return ["WAIT", "Pilih long atau short."];
    if (![p.entry, p.stop].every((v) => Number.isFinite(v) && v > 0)) return ["WAIT", "Isi stop loss."];
    const long = p.direction === "LONG";
    if (long ? p.stop >= p.entry : p.stop <= p.entry) return ["BAD", `Stop loss ${long ? "long mesti di bawah" : "short mesti di atas"} harga masuk.`];
    if (p.atr === null) return ["WAIT", "Jarak biasa candle belum diketahui."];
    const x = Math.abs(p.entry - p.stop) / p.atr;
    if (x < 1) return ["WARN", `Jaraknya ${n(x)} ATR. Terlalu rapat, mudah terkena gerakan biasa.`];
    return x > 4 ? ["WARN", `Jaraknya ${n(x)} ATR. Sangat jauh untuk timeframe ini.`] : ["OK", `Jaraknya ${n(x)} ATR.`];
  };

  return [
    make("data", "Harga masa nyata", p.live ? ["OK", `Harga hidup dari ${p.source}.`] : ["BAD", "Harga tidak terkini. Jangan masuk berdasarkan halaman ini."],
      "Harga futures berbeza sedikit antara bursa. Sebelum tekan order, padankan harga di sini dengan harga di bursa anda."),
    make("stop", "Stop loss", levels(),
      "Stop loss ialah harga yang membuktikan jangkaan anda salah. ATR ialah jarak gerakan biasa satu candle. Stop yang lebih rapat daripada itu boleh kena walaupun arah anda betul."),
    make("reward", "Ganjaran berbanding risiko", !plan && p.direction && p.stop > 0 && p.target > 0 && levels()[0] !== "BAD" ? ["BAD", "Sasaran berada di sebelah yang salah."] : need(({ rr }) => [rr >= 1.5 ? "OK" : rr >= 1 ? "WARN" : "BAD", `${n(rr, 2)} USDT bagi setiap 1 USDT yang dirisikokan, selepas kos.`]),
      "Pada nisbah 1.5, anda perlu menang kira-kira 40% dagangan untuk pulang modal. Pada nisbah 1, anda perlu 50%. Kos sudah ditolak dalam kiraan ini."),
    make("risk", "Risiko satu dagangan", !(p.riskPct > 0 && p.equity > 0) ? ["WAIT", "Isi saiz akaun dan risiko."] : [p.riskPct <= 1 ? "OK" : p.riskPct <= 2 ? "WARN" : "BAD", `${n(p.riskPct)}% daripada akaun, iaitu ${n((p.equity * p.riskPct) / 100, 2)} USDT.`],
      "Sepuluh kerugian berturut-turut boleh berlaku kepada sesiapa. Pada risiko 1% akaun turun kira-kira 10%. Pada risiko 5% akaun turun kira-kira 40%."),
    make("total", "Jumlah risiko terbuka", need(({ size }) => {
      const pct = ((p.openRiskUsdt + size.lossAtStop) / p.equity) * 100;
      return [pct <= 3 ? "OK" : pct <= 6 ? "WARN" : "BAD", `${n(pct)}% daripada akaun jika semua stop loss kena serentak.`];
    }),
      "Kebanyakan coin bergerak bersama Bitcoin. Tiga long pada tiga coin selalunya sama seperti satu long yang tiga kali lebih besar."),
    make("leverage", "Leverage", need(({ size }) => {
      const least = Math.max(1, Math.ceil(size.leverage));
      const most = maxLeverage(p.entry, p.stop);
      return least > most ? ["BAD", `Saiz ini perlu ${least}x, tetapi had anggaran ialah ${most}x. Kecilkan risiko.`] : ["OK", `Cukup ${least}x untuk saiz ini. Di atas kira-kira ${most}x, bursa mungkin menutup posisi sebelum stop loss.`];
    }),
      "Leverage tidak mengubah rugi di stop loss jika saiznya sama. Bahayanya, leverage terlalu tinggi menyebabkan bursa menutup posisi anda sebelum stop loss sempat berfungsi."),
    make("cost", "Spread dan funding", ((): [CheckState, string] => {
      if (p.spreadPct === null) return ["WAIT", "Spread belum diketahui."];
      const pays = p.fundingRate !== null && p.direction && p.fundingRate !== 0 ? ((p.fundingRate > 0) === (p.direction === "LONG") ? " Anda membayar funding." : " Anda menerima funding.") : "";
      const funding = p.fundingRate === null ? "" : ` Funding ${n(p.fundingRate * 100, 4)}%.${pays}`;
      const heavy = p.fundingRate !== null && Math.abs(p.fundingRate) >= 0.0005 && pays.includes("membayar");
      return [p.spreadPct > p.maxSpreadPct || heavy ? "WARN" : "OK", `Spread ${p.spreadPct < 0.001 ? "bawah 0.001" : n(p.spreadPct, 3)}%.${funding}`];
    })(),
      "Spread ialah beza harga beli dan jual, dan anda membayarnya setiap kali. Funding dibayar secara berkala selagi posisi terbuka."),
    make("trend", "Arah EMA200", p.price === null || p.ema200 === null || !p.direction ? ["WAIT", "Pilih long atau short."] : (p.price >= p.ema200) === (p.direction === "LONG") ? ["OK", "Dagangan ini searah dengan purata 200 candle."] : ["WARN", "Dagangan ini melawan purata 200 candle."],
      "Ramai trader suka berdagang searah dengan trend. Tetapi dalam ujian kami, masuk searah EMA200 bersama syarat lain tetap tidak memberi untung selepas kos."),
  ];
}

const cell = (v: unknown) => {
  const s = String(v ?? "");
  // A note that starts like a formula must stay text in a spreadsheet.
  return `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
export function tradesCsv(trades: OwnTrade[]): string {
  const rows = trades.map((t) => {
    const done = t.exit === undefined ? null : resultAt(t, t.exit);
    return [t.symbol, t.direction, new Date(t.openedAt).toISOString(), t.entry, t.stop, t.target, t.quantity, t.closedAt ? new Date(t.closedAt).toISOString() : "", t.exit ?? "", done ? done.usdt.toFixed(2) : "", done ? done.r.toFixed(2) : "", t.lesson ?? ""];
  });
  return [["pair", "side", "opened", "entry", "stop", "target", "quantity", "closed", "exit", "result_usdt", "result_r", "lesson"], ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
