/** Malay names for what the operator reads on the Research page. No server code, so a page may import it. */
import type { AxisKey } from "@/lib/lab/space";

export const FRAME_MS: Record<string, string> = { "15m": "M15", "1h": "H1", "4h": "H4" };

/** The ideas of lab/diagnose.ts. One that is not here is shown as it was written. */
export const IDEA_MS: Record<string, string> = {
  "Take fewer trades with more room, so that costs weigh less": "Kurangkan trade dan jauhkan stop, supaya kos kurang membebankan",
  "Widen the stop until costs are at most 6% of the risk": "Jauhkan stop sehingga kos paling banyak 6% daripada risiko",
  "Keep the stop at least 2.5 ATR away": "Letak stop sekurang-kurangnya 2.5 ATR jauhnya",
  "Refuse a stop further than 4 ATR": "Tolak stop yang lebih jauh daripada 4 ATR",
  "Start nothing against the trend": "Jangan buka isyarat melawan trend",
  "Start nothing against the trend of the market": "Jangan buka isyarat melawan trend pasaran",
  "Start nothing in a quiet market": "Jangan buka isyarat semasa pasaran tenang",
  "Start nothing in a very volatile market": "Jangan buka isyarat semasa pasaran terlalu bergejolak",
  "Start nothing in a sideways market": "Jangan buka isyarat semasa pasaran mendatar",
  "Start nothing while the market has no clear state": "Jangan buka isyarat semasa keadaan pasaran tidak jelas",
  "Keep each strategy out of the markets in which it lost": "Jauhkan setiap strategi daripada keadaan pasaran yang merugikannya",
  "Refuse an entry more than 2 ATR from the fast EMA": "Tolak kemasukan lebih 2 ATR daripada EMA pantas",
  "Refuse an entry more than 1 ATR from the fast EMA": "Tolak kemasukan lebih 1 ATR daripada EMA pantas",
  "Wait until price has closed beyond the fast EMA": "Tunggu harga ditutup melepasi EMA pantas",
  "Wait until price has closed at least 1 ATR beyond the fast EMA": "Tunggu harga ditutup sekurang-kurangnya 1 ATR melepasi EMA pantas",
  "Ask for momentum of at least 0.4": "Perlukan momentum sekurang-kurangnya 0.4",
  "Ask the higher timeframes to agree by 0.6": "Perlukan timeframe tinggi bersetuju sekurang-kurangnya 0.6",
  "Ask structure to agree by 0.4": "Perlukan struktur bersetuju sekurang-kurangnya 0.4",
  "Show nothing with a score under 70": "Sembunyikan isyarat dengan skor bawah 70",
  "Show nothing with a score under 80": "Sembunyikan isyarat dengan skor bawah 80",
};

/** Every setting a configuration may change, in the order of lab/space.ts. */
export const AXIS_MS: Record<AxisKey, { group: string; label: string }> = {
  emaFast: { group: "EMA", label: "EMA pantas" },
  emaMid: { group: "EMA", label: "EMA tengah" },
  emaSlow: { group: "EMA", label: "EMA panjang, juga pada timeframe tinggi" },
  rsi: { group: "RSI", label: "Tempoh RSI" },
  rsiLow: { group: "RSI", label: "Paras pemulihan RSI" },
  macdFast: { group: "MACD", label: "MACD pantas" },
  macdSlow: { group: "MACD", label: "MACD perlahan" },
  wtChannel: { group: "Momentum", label: "Saluran WaveTrend" },
  wtAverage: { group: "Momentum", label: "Purata WaveTrend" },
  swing: { group: "Struktur pasaran", label: "Panjang swing" },
  body: { group: "Struktur pasaran", label: "Badan candle ketika break (ATR), tiada kesan pada isyarat ini" },
  breakoutBars: { group: "Struktur pasaran", label: "Candle sebelum breakout" },
  breakoutVolume: { group: "Volume", label: "Volume breakout (kali ganda purata)" },
  atrPeriod: { group: "ATR", label: "Tempoh ATR" },
  minStop: { group: "Stop loss", label: "Stop paling dekat (ATR)" },
  maxStop: { group: "Stop loss", label: "Stop paling jauh (ATR)" },
  stopLookback: { group: "Stop loss", label: "Candle di belakang stop" },
  stopBuffer: { group: "Stop loss", label: "Ruang di belakang stop (ATR)" },
  target: { group: "Ambil untung", label: "Sasaran pertama (R)" },
  trail: { group: "Ambil untung", label: "Trailing stop selepas sasaran pertama (ATR)" },
  hold: { group: "Ambil untung", label: "Tempoh paling lama dalam trade (candle)" },
  atClose: { group: "Kemasukan", label: "Cara masuk" },
  expiry: { group: "Kemasukan", label: "Candle sebelum isyarat tamat tempoh" },
  cooldown: { group: "Kemasukan", label: "Candle antara dua isyarat" },
  notBefore: { group: "Kemasukan", label: "Jarak minimum melepasi EMA pantas (ATR)" },
  notBeyond: { group: "Kemasukan", label: "Jarak maksimum melepasi EMA pantas (ATR)" },
  costShare: { group: "Kos", label: "Bahagian risiko paling besar untuk kos" },
  minScore: { group: "Pengesahan", label: "Skor paling rendah" },
  needHtf: { group: "Pengesahan", label: "Persetujuan minimum timeframe tinggi" },
  needStructure: { group: "Pengesahan", label: "Persetujuan minimum struktur" },
  needMomentum: { group: "Pengesahan", label: "Persetujuan minimum momentum" },
  weightHtf: { group: "Pemberat skor", label: "Pemberat timeframe tinggi" },
  weightStructure: { group: "Pemberat skor", label: "Pemberat struktur" },
  weightMomentum: { group: "Pemberat skor", label: "Pemberat momentum" },
  weightTiming: { group: "Pemberat skor", label: "Pemberat masa masuk" },
};

/** A value as a person reads it. */
export function valueMs(k: AxisKey, v: number): string {
  if (k === "atClose") return v ? "Tutup candle" : "Break candle";
  if (Math.abs(v) === 99) return "Tiada had";
  if (k === "costShare") return `${Math.round(v * 100)}%`;
  return String(Number(v.toFixed(2)));
}
