/**
 * What a signal means for someone who is new to trading, in plain Malay. Pure: it only
 * rewords stored facts and the live price, and never makes a signal look better than
 * the validity rules allow.
 */
export type Verdict = "DALAM ZON" | "TUNGGU" | "LANGKAU";

/** The fields of a ranked signal the decision needs. */
export type DecisionInput = {
  direction: string;
  validity: string | null;
  entryStatus: string | null;
  price: number | null;
  priceAgeMs: number | null;
  zoneLow: number | null;
  zoneHigh: number | null;
  expiresAt: string | null;
};
export type Decision = { verdict: Verdict; reason: string };

/** The same limit the server uses to call a price live. */
const LIVE_MS = 60_000;

const ENDED: Record<string, string> = {
  "ENTRY MISSED": "Harga sudah sampai ke sasaran tanpa melalui zon masuk. Peluang ini sudah terlepas.",
  EXPIRED: "Tempoh untuk masuk sudah tamat.",
  INVALIDATED: "Isyarat ini terbatal sebelum sempat masuk.",
  CANCELLED: "Isyarat ini ditarik balik.",
  CLOSED: "Dagangan ini sudah tamat.",
};

/** One answer: in the zone, wait, or leave it. It never says "go in", because the strategy has not been shown to make money. `sinceReadMs` is how long ago the row was read. */
export function decide(s: DecisionInput, now: number, opts: { stale: boolean; sinceReadMs: number }): Decision {
  const long = s.direction === "LONG";
  if (!s.validity) return { verdict: "LANGKAU", reason: "Isyarat ini belum diterbitkan." };
  if (ENDED[s.validity]) return { verdict: "LANGKAU", reason: ENDED[s.validity] };
  if (s.entryStatus === "TP1_HIT" || s.entryStatus === "TP2_HIT") return { verdict: "LANGKAU", reason: "Harga sudah capai sasaran pertama. Sudah terlambat untuk masuk." };
  if (!s.expiresAt || now >= Date.parse(s.expiresAt)) return { verdict: "LANGKAU", reason: s.validity === "ACTIVE" ? "Dagangan ini sudah berjalan dan tempoh masuk sudah tamat." : ENDED.EXPIRED };
  if (opts.stale || s.price === null || s.zoneLow === null || s.zoneHigh === null || s.priceAgeMs === null || s.priceAgeMs + opts.sinceReadMs > LIVE_MS) {
    return { verdict: "TUNGGU", reason: "Tiada harga terkini. Jangan masuk sehingga harga muncul semula." };
  }
  // The simulated account goes in at the first touch, so "active" alone does not mean it is too late.
  if (s.price >= s.zoneLow && s.price <= s.zoneHigh) return { verdict: "DALAM ZON", reason: "Harga berada dalam zon masuk. Sesuai untuk latihan sahaja." };
  const ranAway = long ? s.price > s.zoneHigh : s.price < s.zoneLow;
  return ranAway
    ? { verdict: "TUNGGU", reason: "Harga sudah lari dari zon masuk. Jangan kejar; masuk hanya jika harga kembali." }
    : { verdict: "TUNGGU", reason: "Harga bergerak ke arah stop loss. Masuk hanya jika harga kembali ke zon masuk." };
}

export type PlainNotes = { reasons: string[]; cautions: string[] };
const FRAME: Record<string, string> = { "15M": "15 minit", "1H": "1 jam", "4H": "4 jam", "1D": "1 hari" };
type Gate = { name: string; pass: boolean; reason: string };

/** Why the signal exists and what speaks against it. Every line follows from a stored reading. */
export function explain(s: { direction: string; gates: Gate[] | null; regime: string | null; btcAlignment: string | null; costShare: number | null }): PlainNotes {
  const long = s.direction === "LONG";
  const met = (prefix: string) => s.gates?.find((g) => g.name.startsWith(prefix) && g.pass && !g.reason.includes("not required"));
  const reasons: string[] = [];
  if (met("Ultimate SMC")) reasons.push(long ? "Harga jatuh menembusi paras rendah, kemudian pembeli mengambil alih" : "Harga naik menembusi paras tinggi, kemudian penjual mengambil alih");
  if (met("VuManChu")) reasons.push(long ? "Tenaga belian sedang menguat" : "Tenaga jualan sedang menguat");
  const higher = met("Higher timeframes");
  const frames = !higher ? [] : [...higher.reason.matchAll(/(\d+[MHD]) (?:above|below) EMA/g)].map((m) => FRAME[m[1]] ?? m[1]);
  if (frames.length) reasons.push(`Arah pada carta ${frames.join(" dan ")} juga ${long ? "naik" : "turun"}`);
  const cautions: string[] = [];
  if (s.btcAlignment === "AGAINST") cautions.push("Bitcoin bergerak ke arah bertentangan ketika isyarat keluar");
  if (s.regime === "RANGING") cautions.push("Pasaran bergerak mendatar, tiada arah yang jelas");
  if (s.regime === "VOLATILE") cautions.push("Harga bergerak lebih kasar daripada biasa");
  if (s.costShare !== null && s.costShare >= 0.2) cautions.push(`Kos tinggi: yuran kira-kira ${Math.round(s.costShare * 100)}% daripada jumlah yang dirisikokan`);
  return { reasons, cautions };
}

/** What the paper account shows so far. Under `min` trades it says only that it is too early. */
export function trackRecord(r: { trades: number; averageR: number | null }, min = 20): string {
  if (r.trades === 0 || r.averageR === null) return "Belum ada dagangan latihan yang selesai, jadi strategi ini belum terbukti.";
  if (r.trades < min) return `Baru ${r.trades} dagangan latihan selesai. Perlu sekurang-kurangnya ${min} sebelum boleh dinilai.`;
  const cents = Math.abs(r.averageR).toFixed(2);
  return `${r.trades} dagangan latihan selesai: purata ${r.averageR > 0 ? "untung" : "rugi"} ${cents} USDT bagi setiap 1 USDT yang dirisikokan.`;
}

/** Result if half closes at the first target and the rest at the entry price, costs taken off. */
export function profitAtFirstTarget(quantity: number, entry: number, tp1: number, costPct: number): number {
  return quantity * (0.5 * Math.abs(tp1 - entry) - (entry * costPct) / 100);
}

/** "2 jam 5 minit", "28 minit", or "kurang 1 minit". */
export function timeLeft(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "kurang 1 minit";
  const h = Math.floor(m / 60);
  return [h ? `${h} jam` : "", m % 60 ? `${m % 60} minit` : ""].filter(Boolean).join(" ");
}
