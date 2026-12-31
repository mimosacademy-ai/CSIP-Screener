"use client";

/**
 * One board for M15, H1 and H4. The three are found side by side by their own rules and ranked by one measure.
 * Choosing a timeframe here only changes what is shown: the server goes on scanning all of them.
 */
import { useMemo, useState } from "react";
import { type OpportunityStrategy, SIGNAL_TIMEFRAMES, type Timeframe } from "@/lib/config";
import { FRAME } from "@/lib/card";
import type { Opportunities as Live } from "@/lib/engine/opportunityFeed";
import { AGE_POINTS, AGREEMENT_POINTS, type OpportunityStatus, type Sort, SORTS, sorter, STAGE, UNCONFIRMED_POINTS } from "@/lib/engine/ranking";
import type { Grade, OpportunityKind, PartKey } from "@/lib/engine/opportunity";
import { OPPORTUNITY_EVIDENCE } from "@/lib/evidence";
import { type Json, useApi } from "@/lib/useApi";
import type { Lang } from "./RecentSetups";
import { ago, LivePrice, price, signed, tone, utc } from "./ui";

type Data = Json<Live>;
type Row = Data["rows"][number];
const SHOWN = 12;

export const STRATEGY: Record<Lang, Record<OpportunityStrategy, string>> = {
  ms: { TREND: "Sambungan trend", BREAKOUT: "Breakout momentum", PULLBACK: "Pullback dalam trend", EARLY_REVERSAL: "Pembalikan awal", STRUCTURE_SHIFT: "Struktur bertukar arah", EMA_TREND: "EMA 20 melintasi 50", MACD_SHIFT: "MACD bertukar arah", RSI_RECOVERY: "RSI pulih", SR_REACTION: "Tolakan di support atau resistance", VOLATILITY: "Volatiliti mengembang", RETEST: "Breakout dan retest", RANGE_FADE: "Kembali ke tengah julat", RSI_DIVERGENCE: "Divergence RSI", FVG_RETURN: "Kembali ke fair value gap" },
  en: { TREND: "Trend continuation", BREAKOUT: "Momentum breakout", PULLBACK: "Pullback in a trend", EARLY_REVERSAL: "Early reversal", STRUCTURE_SHIFT: "Structure shift", EMA_TREND: "EMA 20 crosses 50", MACD_SHIFT: "MACD shift", RSI_RECOVERY: "RSI recovery", SR_REACTION: "Support or resistance reaction", VOLATILITY: "Volatility expansion", RETEST: "Breakout and retest", RANGE_FADE: "Back into the range", RSI_DIVERGENCE: "RSI divergence", FVG_RETURN: "Return to a fair value gap" },
};
const KIND: Record<Lang, Record<OpportunityKind, string>> = {
  ms: { TREND_FOLLOWING: "Ikut trend", PULLBACK: "Pullback", MOMENTUM_BREAKOUT: "Breakout", EARLY_REVERSAL: "Pembalikan awal", COUNTER_TREND: "Lawan trend" },
  en: { TREND_FOLLOWING: "With the trend", PULLBACK: "Pullback", MOMENTUM_BREAKOUT: "Breakout", EARLY_REVERSAL: "Early reversal", COUNTER_TREND: "Against the trend" },
};
const STATUS: Record<Lang, Record<OpportunityStatus, [string, string]>> = {
  ms: {
    WATCHING: ["Memerhati", "Belum menjadi isyarat. Tunggu harga melepasi paras masuk dan candle ditutup."],
    READY: ["Sedia", "Sudah disahkan. Masuk hanya jika harga mencecah paras masuk."],
    TRIGGERED: ["Sudah masuk", "Harga sudah mencecah paras masuk. Jangan kejar harga."],
    EXPIRED: ["Tamat tempoh", "Harga tidak mencecah paras masuk dalam tempohnya."],
    INVALIDATED: ["Terbatal", "Stop loss dicecah atau struktur bertukar sebelum masuk."],
    CLOSED: ["Selesai", "Sudah masuk dan sudah tamat."],
  },
  en: {
    WATCHING: ["Watching", "Not a signal yet. Wait for price to pass the trigger and the candle to close."],
    READY: ["Ready", "Confirmed. There is an entry only if price reaches the trigger."],
    TRIGGERED: ["Triggered", "Price reached the trigger. Do not chase it."],
    EXPIRED: ["Expired", "Price did not reach the trigger in time."],
    INVALIDATED: ["Invalidated", "The stop traded or structure turned before the entry."],
    CLOSED: ["Closed", "Entered and ended."],
  },
};
const STATUS_TONE: Record<OpportunityStatus, string> = { WATCHING: "neutral", READY: "pending", TRIGGERED: "bull", EXPIRED: "neutral", INVALIDATED: "bear", CLOSED: "neutral" };
const GRADE: Record<Lang, Record<Grade, string>> = {
  ms: { A: "Banyak bukti selari", B: "Bukti sederhana", C: "Peluang awal, risiko tinggi" },
  en: { A: "Most evidence agrees", B: "Moderate evidence", C: "Early, high risk" },
};
const PART: Record<Lang, Record<PartKey, string>> = {
  ms: { htf: "Timeframe tinggi", structure: "Struktur pasaran", momentum: "Momentum", timing: "Masa masuk", risk: "Risiko dan volatiliti" },
  en: { htf: "Higher timeframes", structure: "Market structure", momentum: "Momentum", timing: "Entry timing", risk: "Risk and volatility" },
};
/** Names given by the engine, in Malay where a plain word exists. Those without a timeframe belong to the card's own. */
const CHECK_MS: Record<string, string> = {
  structure: "struktur", swings: "bentuk swing", "distance from EMA20": "jarak dari EMA20", "candle close": "kedudukan tutup candle",
  "cost against risk": "kos berbanding risiko", "stop distance": "jarak stop loss", volatility: "volatiliti",
};
const OWN = ["structure", "swings", "EMA200", "liquidity sweep", "fair value gap"];
function checkName(n: string, tf: Timeframe, lang: Lang): string {
  const own = OWN.includes(n) ? ` ${FRAME[tf]}` : "";
  const text = lang === "en" ? n : (CHECK_MS[n] ?? n.replace("side of EMA200", "berbanding EMA200").replace("structure", "struktur"));
  return (text + own).replace(/\b(15m|1h|4h|1d)\b/, (t) => FRAME[t] ?? "1D");
}
export const OUTCOME: Record<Lang, Record<string, string>> = {
  ms: { STOP_LOSS_HIT: "kena stop loss", CLOSED_TRAIL: "tamat selepas TP1", CLOSED_BE: "tamat pada harga masuk selepas TP1", TP3_HIT: "capai semua sasaran", CLOSED_TIME: "tamat tempoh pegangan", MISSED_ENTRY: "harga lari sebelum masuk" },
  en: { STOP_LOSS_HIT: "stop loss hit", CLOSED_TRAIL: "closed after TP1", CLOSED_BE: "closed at entry after TP1", TP3_HIT: "all targets hit", CLOSED_TIME: "held for the longest time", MISSED_ENTRY: "price left before entry" },
};


const TEXT = {
  ms: {
    title: "Isyarat M15, H1 dan H4",
    intro: "Ketiga-tiga timeframe diimbas serentak dengan peraturan masing-masing dan disusun mengikut kualiti bukti. Skor bukan peluang untuk menang. Akaun latihan tidak memasuki isyarat ini kecuali yang bertanda Disahkan.",
    wait: "Pelayan baru bangun dan sedang membaca pasaran. Senarai muncul selepas semakan pertama.", fail: "Senarai ini tidak dapat dibaca. Cuba lagi sebentar.",
    old: (t: string) => `Data pasaran terakhir diterima ${t} lalu. Isyarat di bawah mungkin sudah tidak sah sehingga data kembali.`,
    evidence: "Belum terbukti untung. Purata selepas kos dalam ujian bagi setiap 1 USDT yang dirisikokan:", evidenceEnd: "Untuk latihan sahaja.", per: (n: string) => `${n} dagangan`,
    off: "Senarai ini dimatikan di Settings.", none: "Tiada isyarat yang sepadan dengan tapisan ini.", empty: (n: number) => `Tiada isyarat pada ${n} pair sekarang.`,
    sum: { active: "Isyarat aktif", grade: (g: string) => `Gred ${g}`, long: "Long", short: "Short", pairs: "Pair dipantau", market: "Data pasaran", ago: (t: string) => `${t} lalu`, never: "belum ada", detail: (r: number, w: number, e: number) => `${r} sedia, ${w} memerhati, ${e} sudah masuk` },
    frames: "Timeframe", allFrames: "SEMUA", note: "Pilihan ini hanya mengubah paparan. Semua timeframe terus diimbas.",
    side: "Arah", grade: "Gred", status: "Status", strategy: "Strategi", sort: "Susunan",
    all: { side: "Long dan short", grade: "Semua gred", status: "Semua status", strategy: "Semua strategi" },
    sorts: { RANK: "Ranking pintar", SCORE: "Skor tertinggi", NEWEST: "Terbaru", "15m": "M15 dahulu", "1h": "H1 dahulu", "4h": "H4 dahulu", RR: "Risk/reward tertinggi" } as Record<Sort, string>,
    score: "Skor kualiti", entry: "Masuk pada", now: "Harga sekarang", stop: "Stop loss", rr: "RR selepas kos", atLast: "pada TP3", away: "dari paras masuk", inZone: "harga di paras masuk",
    found: "Dikesan", valid: (t: string) => `sah lagi ${t}`, confirmed: "Disahkan", confirmedNote: "Strategi ketat dan panel agen turut meluluskan isyarat ini.",
    unproven: "Belum terbukti", open: "Butiran", close: "Tutup butiran", more: (n: number) => `Tunjuk ${n} lagi`, trend: "Trend", up: "naik", down: "turun", unknown: "tiada data",
    why: "Sebab kedudukan ini", views: "Lima ukuran berasingan", viewsNote: "Skor ini ialah skor ranking, bukan peluang untuk menang. Dalam kajian, skor tidak meramal kemenangan lebih baik daripada kadar menang keseluruhan.", supports: "Menyokong", against: "Bercanggah", missing: "Data tiada", nothing: "Tiada", parts: "Bagaimana skor dikira",
    raw: (raw: number, score: number, tf: string) => `Jumlah ${raw} mata mentah. Pada skala bersama tiga timeframe ia menjadi ${score}, dibandingkan dengan sejarah ${tf} sendiri.`,
    entryWhy: "Alasan masuk", risk: "Risiko", cancel: "Terbatal jika", kind: "Jenis", also: "Turut dikesan", at: "Candle ditutup (UTC)", until: "Sah hingga (UTC)", entered: "Masuk (UTC)", cost: "Kos daripada risiko", stopSize: "Jarak stop loss", vol: "Volatiliti (ATR)",
    held: (n: number) => `${n} pair ditahan kerana spread, pergerakan besar atau baru disenaraikan.`, unread: (n: number) => `${n} carta tidak dapat dibaca, jadi tiada isyarat ditunjukkan untuknya.`,
    record: (tf: string, h: number) => `${tf}, ${h} jam lalu`, tally: (g: string, f: number, c: number, up: number) => `${g}: ${f} dikesan, ${c} selesai, ${up} untung`,
  },
  en: {
    title: "Signals on M15, H1 and H4",
    intro: "All three timeframes are scanned at once, each by its own rules, and ranked by how complete the evidence is. A score is not a chance of winning. The practice account takes only those marked Confirmed.",
    wait: "The server has just woken up and is reading the market. The list appears after the first check.", fail: "This list could not be read. It is tried again by itself.",
    old: (t: string) => `The last market data arrived ${t} ago. The signals below may no longer hold until it returns.`,
    evidence: "Not proven to make money. Average after costs in tests, for every 1 USDT at risk:", evidenceEnd: "For practice only.", per: (n: string) => `${n} trades`,
    off: "This list is turned off in Settings.", none: "No signal matches these filters.", empty: (n: number) => `No signal on ${n} pairs right now.`,
    sum: { active: "Active signals", grade: (g: string) => `Grade ${g}`, long: "Long", short: "Short", pairs: "Pairs monitored", market: "Market data", ago: (t: string) => `${t} ago`, never: "none yet", detail: (r: number, w: number, e: number) => `${r} ready, ${w} watching, ${e} triggered` },
    frames: "Timeframe", allFrames: "ALL", note: "This only changes what is shown. Every timeframe goes on being scanned.",
    side: "Direction", grade: "Quality", status: "Status", strategy: "Strategy", sort: "Sort by",
    all: { side: "Long and short", grade: "All grades", status: "All statuses", strategy: "All strategies" },
    sorts: { RANK: "Intelligent ranking", SCORE: "Highest score", NEWEST: "Newest", "15m": "M15 first", "1h": "H1 first", "4h": "H4 first", RR: "Highest risk/reward" } as Record<Sort, string>,
    score: "Quality score", entry: "Enter at", now: "Price now", stop: "Stop loss", rr: "RR after costs", atLast: "at TP3", away: "from the trigger", inZone: "price at the trigger",
    found: "Found", valid: (t: string) => `valid for ${t}`, confirmed: "Confirmed", confirmedNote: "The strict strategy and the agent panel approved this one as well.",
    unproven: "Unproven", open: "Details", close: "Close details", more: (n: number) => `Show ${n} more`, trend: "Trend", up: "up", down: "down", unknown: "no data",
    why: "Why it ranks here", views: "Five separate views", viewsNote: "This is a ranking score, not a chance of winning. In the study it predicted wins no better than the overall win rate did.", supports: "Supports it", against: "Conflicts", missing: "No data", nothing: "None", parts: "How the score was made",
    raw: (raw: number, score: number, tf: string) => `${raw} raw points in total. On the scale the three timeframes share that is ${score}, measured against ${tf}'s own history.`,
    entryWhy: "Why enter", risk: "Risk", cancel: "Invalid if", kind: "Type", also: "Also fired", at: "Candle closed (UTC)", until: "Valid until (UTC)", entered: "Entered (UTC)", cost: "Costs out of the risk", stopSize: "Stop distance", vol: "Volatility (ATR)",
    held: (n: number) => `${n} pairs are on hold for their spread, a very large move or a recent listing.`, unread: (n: number) => `${n} charts could not be read, so nothing is shown for them.`,
    record: (tf: string, h: number) => `${tf}, last ${h} hours`, tally: (g: string, f: number, c: number, up: number) => `${g}: ${f} found, ${c} ended, ${up} up`,
  },
} as const;
const FILTER_STATUS: OpportunityStatus[] = ["WATCHING", "READY", "TRIGGERED", "EXPIRED", "INVALIDATED", "CLOSED"];
/** Older than this, the feed has stopped and the levels cannot be trusted. */
const DATA_OLD_MS = 5 * 60_000;

export function Opportunities({ lang }: { lang: Lang }) {
  const { data, error } = useApi<Data>("/api/v3/opportunities", 30_000);
  return <OpportunityList data={data} error={error} lang={lang} />;
}

type Filter = { tf: string; side: string; grade: string; status: string; strategy: string };
export const NO_FILTER: Filter = { tf: "", side: "", grade: "", status: "", strategy: "" };
/** What is on screen. The rows themselves, and so the scan, are never touched. */
export function choose(rows: Row[], f: Filter, sort: Sort): Row[] {
  return rows
    .filter((r) => (!f.tf || r.tf === f.tf) && (!f.side || r.direction === f.side) && (!f.grade || r.grade === f.grade) && (!f.status || r.status === f.status) && (!f.strategy || r.strategies.includes(f.strategy as OpportunityStrategy)))
    .sort(sorter(sort));
}

export function OpportunityList({ data, error, lang }: { data: Data | null; error: string | null; lang: Lang }) {
  const [f, setF] = useState(NO_FILTER);
  const [sort, setSort] = useState<Sort>("RANK");
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(SHOWN);
  const t = TEXT[lang];
  const all = useMemo(() => data?.rows ?? [], [data]);
  const rows = useMemo(() => choose(all, f, sort), [all, f, sort]);
  const active = all.filter((r) => STAGE[r.status] < 2);
  const change = (patch: Partial<Filter>) => {
    setF({ ...f, ...patch });
    setShown(SHOWN);
  };
  const pick = (key: "side" | "grade" | "status" | "strategy", options: Array<readonly [string, string]>) => (
    <select aria-label={t[key]} value={f[key]} onChange={(e) => change({ [key]: e.target.value })}>
      <option value="">{t.all[key]}</option>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
  const quiet = data?.marketAt ? data.at - data.marketAt : null;
  return (
    <section aria-label={t.title} lang={lang}>
      <h2>{t.title}</h2>
      <p className="text-muted max-w-[80ch]">{t.intro}</p>
      <p className="pending max-w-[90ch] mt-1 mb-4">
        {t.evidence} {SIGNAL_TIMEFRAMES.map((tf) => `${FRAME[tf]} ${signed(OPPORTUNITY_EVIDENCE[tf].averageR)} (${t.per(OPPORTUNITY_EVIDENCE[tf].trades.toLocaleString("en-US"))})`).join(", ")}. {t.evidenceEnd}
      </p>
      {data?.enabled === false ? (
        <p className="text-muted">{t.off}</p>
      ) : !data || !data.ready ? (
        <p className="text-muted">{error && !data ? t.fail : t.wait}</p>
      ) : (
        <>
          <Summary rows={active} data={data} lang={lang} />
          {quiet !== null && quiet > DATA_OLD_MS && (
            <p role="status" className="bear mb-4">
              {t.old(ago(quiet))}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3 mb-2">
            <div className="frames" role="group" aria-label={t.frames} title={t.note}>
              {(["", ...SIGNAL_TIMEFRAMES] as const).map((tf) => (
                <button key={tf || "ALL"} aria-pressed={f.tf === tf} onClick={() => change({ tf })}>
                  {tf ? FRAME[tf] : t.allFrames} <small>{active.filter((r) => !tf || r.tf === tf).length}</small>
                </button>
              ))}
            </div>
            <div className="filters">
              {pick("side", [["LONG", "Long"], ["SHORT", "Short"]])}
              {pick("grade", (["A", "B", "C"] as const).map((g) => [g, `${g}: ${GRADE[lang][g]}`]))}
              {pick("status", FILTER_STATUS.map((k) => [k, STATUS[lang][k][0]] as const))}
              {pick("strategy", Object.entries(STRATEGY[lang]))}
              <select aria-label={t.sort} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                {SORTS.map((k) => (
                  <option key={k} value={k}>
                    {t.sorts[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-note text-muted mb-3">{t.note}</p>
          {rows.length === 0 ? (
            <p className="text-muted">{all.length ? t.none : t.empty(data.pairs)}</p>
          ) : (
            <div className="signal-cards">
              {rows.slice(0, shown).map((r) => (
                <Card key={r.id} r={r} at={data.at} gradeA={data.grades.A} lang={lang} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
              ))}
            </div>
          )}
          {rows.length > shown && (
            <button className="btn mt-4" onClick={() => setShown(shown + 2 * SHOWN)}>
              {t.more(Math.min(2 * SHOWN, rows.length - shown))}
            </button>
          )}
          <div className="text-note text-muted mt-4 max-w-[110ch]">
            {data.tally.map((x) => (
              <p key={x.tf}>
                {t.record(FRAME[x.tf], x.hours)}. {x.grades.map((k) => `${t.tally(k.grade, k.found, k.closed, k.up)}${k.averageR === null ? "" : ` (${signed(k.averageR)}R)`}`).join(". ")}.
              </p>
            ))}
            {data.onHold > 0 && <p>{t.held(data.onHold)}</p>}
            {data.unread > 0 && <p>{t.unread(data.unread)}</p>}
          </div>
        </>
      )}
    </section>
  );
}

function Summary({ rows, data, lang }: { rows: Row[]; data: Data; lang: Lang }) {
  const t = TEXT[lang].sum;
  const n = (test: (r: Row) => boolean) => rows.filter(test).length;
  const cells: Array<[string, string, string?, string?]> = [
    [t.active, String(rows.length), t.detail(n((r) => r.status === "READY"), n((r) => r.status === "WATCHING"), n((r) => r.status === "TRIGGERED"))],
    ...(["A", "B", "C"] as const).map((g): [string, string] => [t.grade(g), String(n((r) => r.grade === g))]),
    [t.long, String(n((r) => r.direction === "LONG")), undefined, "bull"],
    [t.short, String(n((r) => r.direction === "SHORT")), undefined, "bear"],
    [t.pairs, String(data.pairs)],
    [t.market, data.marketAt ? t.ago(ago(data.at - data.marketAt)) : t.never],
  ];
  return (
    <dl className="tiles mb-4">
      {cells.map(([k, v, note, cls]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={cls}>{v}</dd>
          {note && <dd className="note">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const trendOf = (r: Row, lang: Lang) => r.htf.map((h) => `${FRAME[h.tf] ?? "1D"} ${h.side > 0 ? TEXT[lang].up : h.side < 0 ? TEXT[lang].down : TEXT[lang].unknown}`).join(", ");

/** Why this card stands where it does. Every part of it is a number or a reading on the card itself. */
export function reasons(r: Row, lang: Lang, gradeA: number): string[] {
  const long = r.direction === "LONG" ? 1 : -1;
  const best = [...r.parts].sort((a, b) => b.value - a.value);
  const pts = (p: (typeof best)[number]) => `${PART[lang][p.key].toLowerCase()} ${Math.round(p.value * p.weight)}/${p.weight}`;
  const [first, second, last] = [best[0], best[1], best[best.length - 1]];
  const against = r.htf.filter((h) => h.side === -long).map((h) => FRAME[h.tf] ?? "1D");
  const same = r.near.filter((x) => x.direction === r.direction).map((x) => `${FRAME[x.tf]} (${x.grade})`);
  const other = r.near.filter((x) => x.direction !== r.direction).map((x) => `${FRAME[x.tf]} (${x.grade})`);
  const aged = Math.round(AGE_POINTS * r.used);
  const ms = lang === "ms";
  const out = [ms ? `Skor ${r.score}. Bahagian terkuat: ${pts(first)} dan ${pts(second)}. Paling lemah: ${pts(last)}.` : `Score ${r.score}. Strongest: ${pts(first)} and ${pts(second)}. Weakest: ${pts(last)}.`];
  if (r.score >= gradeA && r.grade !== "A") out.push(ms ? `Kekal Gred ${r.grade} walaupun skornya ${r.score}: Gred A juga perlukan sokongan jelas daripada timeframe tinggi dan struktur pasaran.` : `It stays at grade ${r.grade} with a score of ${r.score}: grade A also needs clear support from the higher timeframes and market structure.`);
  if (against.length) out.push(ms ? `Arahnya berlawanan dengan trend ${against.join(" dan ")}, jadi markahnya rendah di situ.` : `It goes against the ${against.join(" and ")} trend, which costs points.`);
  const plus = r.lean > 0 ? (ms ? `, tambah ${AGREEMENT_POINTS} mata` : `, ${AGREEMENT_POINTS} points on`) : "";
  const minus = r.lean < 0 ? (ms ? `, tolak ${AGREEMENT_POINTS} mata` : `, ${AGREEMENT_POINTS} points off`) : "";
  if (same.length) out.push(ms ? `Isyarat ${same.join(" dan ")} searah pada pair ini${plus}.` : `${same.join(" and ")} point the same way on this pair${plus}.`);
  if (other.length) out.push(ms ? `Isyarat ${other.join(" dan ")} berlawanan arah pada pair ini${minus}.` : `${other.join(" and ")} point the other way on this pair${minus}.`);
  if (r.past && Math.abs(r.past.points) >= 0.5) {
    const n = Math.abs(r.past.points).toFixed(0), up = r.past.points > 0;
    out.push(ms ? `${up ? "Tambah" : "Tolak"} ${n} mata kerana strategi ini ${up ? "lebih baik" : "lebih teruk"} daripada purata ${FRAME[r.tf]} dalam keadaan pasaran begini sebelum ini.` : `${n} points ${up ? "on" : "off"} because this strategy did ${up ? "better" : "worse"} than the ${FRAME[r.tf]} average in this kind of market before.`);
  }
  if (aged > 0) out.push(ms ? `Tolak ${aged} mata kerana ${Math.round(r.used * 100)}% tempoh masuk sudah berlalu.` : `${aged} points off because ${Math.round(r.used * 100)}% of the time to enter is gone.`);
  if (r.status === "WATCHING") out.push(ms ? `Tolak ${UNCONFIRMED_POINTS} mata kerana belum disahkan oleh candle yang ditutup.` : `${UNCONFIRMED_POINTS} points off because no closed candle has confirmed it.`);
  return out;
}

const REGIME: Record<Lang, Record<string, string>> = {
  ms: { STRONG_BULL: "Naik kuat", WEAK_BULL: "Naik lemah", RANGING: "Mendatar", WEAK_BEAR: "Turun lemah", STRONG_BEAR: "Turun kuat", HIGH_VOLATILITY: "Volatiliti tinggi", LOW_VOLATILITY: "Volatiliti rendah", UNCERTAIN: "Tidak jelas" },
  en: { STRONG_BULL: "Strong rise", WEAK_BULL: "Weak rise", RANGING: "Sideways", WEAK_BEAR: "Weak fall", STRONG_BEAR: "Strong fall", HIGH_VOLATILITY: "High volatility", LOW_VOLATILITY: "Low volatility", UNCERTAIN: "Unclear" },
};
/** Fewer past trades than this and an average is mostly luck. */
const FEW_TRADES = 300;
/** What the indicators say, what the strategy has done, the market, the costs and how much is known: kept apart, because one does not make up for another. */
export function qualities(r: Row, lang: Lang): Array<[string, string]> {
  const ms = lang === "ms", p = r.past, tf = FRAME[r.tf] ?? r.tf;
  const n = (v: number) => v.toLocaleString("en-US");
  const side = { WITH: ms ? "searah" : "with it", AGAINST: ms ? "berlawanan" : "against it", NONE: "" }[r.side];
  const none = ms ? "belum dikaji" : "not studied";
  return [
    [ms ? "Bukti teknikal" : "Technical evidence", `${r.score}/100`],
    [ms ? "Sejarah strategi" : "Strategy history", p ? `${signed(p.average, 3)}R (${tf} ${signed(p.base, 3)}R)` : none],
    [ms ? "Keadaan pasaran" : "Market", `${REGIME[lang][r.regime] ?? r.regime}${side && `, ${side}`}${p?.regime != null ? `, ${signed(p.regime, 3)}R` : ""}`],
    [ms ? "Kos masuk dan keluar" : "Cost to trade", ms ? `${(r.costShare * 100).toFixed(0)}% daripada risiko` : `${(r.costShare * 100).toFixed(0)}% of the risk`],
    [ms ? "Kekuatan bukti" : "Strength of evidence", p ? `${p.trades < FEW_TRADES ? (ms ? "Lemah" : "Weak") : p.helps ? (ms ? "Sederhana" : "Fair") : ms ? "Tidak meramal" : "Did not predict"}, ${n(p.trades)} ${ms ? "dagangan" : "trades"}` : none],
  ];
}

function Card({ r, at, gradeA, lang, open, onToggle }: { r: Row; at: number; gradeA: number; lang: Lang; open: boolean; onToggle: () => void }) {
  const t = TEXT[lang];
  const long = r.direction === "LONG";
  const ended = STAGE[r.status] === 2;
  const result = r.r ?? r.openR;
  const away = r.price === null || ended ? null : ((r.price - r.trigger) / r.trigger) * 100;
  const tf = FRAME[r.tf] ?? r.tf;
  const list = (names: string[]) => (names.length ? sentence(names.map((n) => checkName(n, r.tf, lang)).join(", ")) : t.nothing);
  return (
    <article className={`signal-card ${long ? "long" : "short"} ${ended ? "ended" : ""} ${open ? "wide" : ""}`} aria-label={`${r.symbol} ${tf} ${r.direction}, ${STATUS[lang][r.status][0]}`}>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h3>
            {r.rank !== null && <span className="text-muted font-normal">#{r.rank}</span>} {r.symbol.replace("USDT", "")}
          </h3>
          <p className="text-note text-muted">
            {STRATEGY[lang][r.strategies[0]]}. {t.unproven}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="badge badge-neutral font-semibold">{tf}</span>
          <span className={`side ${long ? "long" : "short"}`}>{long ? "▲ Long" : "▼ Short"}</span>
        </div>
      </header>

      <div className="flex items-center gap-3">
        <span className="score">{r.score}</span>
        <div className="flex-1">
          <p>
            <strong>{t.sum.grade(r.grade)}</strong> <span className="text-muted">{GRADE[lang][r.grade]}</span>
          </p>
          <div className="meter" role="img" aria-label={`${t.score}: ${r.score}/100`}>
            <span style={{ transform: `scaleX(${r.score / 100})` }} />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={`badge badge-${STATUS_TONE[r.status]} font-semibold`} title={STATUS[lang][r.status][1]}>
          {STATUS[lang][r.status][0]}
        </span>
        {r.confirmed && (
          <span className="badge badge-bull" title={t.confirmedNote}>
            {t.confirmed}
          </span>
        )}
        {result !== null && <span className={tone(result)}>{signed(result)}R</span>}
        <span className="text-note text-muted">
          {t.found} {t.sum.ago(ago(at - r.at))}
          {(r.status === "READY" || r.status === "WATCHING") && r.expiresAt > at && `, ${t.valid(ago(r.expiresAt - at))}`}
          {r.r === null && OUTCOME[lang][r.outcome] && `, ${OUTCOME[lang][r.outcome]}`}
        </span>
      </div>

      <dl className="levels">
        <Level k={t.entry} v={price(r.trigger)} note={r.inZone ? t.inZone : undefined} />
        <div>
          <dt>{t.now}</dt>
          <dd>
            <LivePrice symbol={r.symbol} fallback={r.price} exchange={r.exchange} />
            {away !== null && (
              <small>
                {signed(away, 2, "%")} {t.away}
              </small>
            )}
          </dd>
        </div>
        <Level k={t.stop} v={price(r.stop)} cls="bear" />
        <Level k="TP1" v={price(r.tp[0])} cls="bull" />
        <Level k="TP2, TP3" v={`${price(r.tp[1])}, ${price(r.tp[2])}`} cls="bull" />
        <Level k={t.rr} v={`1:${r.netRr.toFixed(2)}`} note={t.atLast} />
      </dl>

      <p className="text-note">
        {reasons(r, lang, gradeA)[0]} <span className="text-muted">{t.trend}: {trendOf(r, lang)}.</span>
      </p>

      {open && <Details gradeA={gradeA} r={r} lang={lang} list={list} />}
      <footer>
        <button className="btn" aria-expanded={open} onClick={onToggle}>
          {open ? t.close : t.open}
          <span className="sr-only"> {r.symbol} {tf}</span>
        </button>
      </footer>
    </article>
  );
}

function Level({ k, v, note, cls = "" }: { k: string; v: string; note?: string; cls?: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>
        <span className={cls}>{v}</span>
        {note && <small>{note}</small>}
      </dd>
    </div>
  );
}

function Details({ gradeA, r, lang, list }: { gradeA: number; r: Row; lang: Lang; list: (names: string[]) => string }) {
  const t = TEXT[lang];
  const ms = lang === "ms";
  const long = r.direction === "LONG";
  const tf = FRAME[r.tf] ?? r.tf;
  const facts: Array<[string, string]> = [
    [t.kind, KIND[lang][r.kind]],
    [t.trend, trendOf(r, lang)],
    [t.at, utc(r.at)],
    [r.enteredAt ? t.entered : t.until, utc(r.enteredAt ?? r.expiresAt)],
    [t.stopSize, `${r.stopAtr.toFixed(1)} ATR`],
    [t.vol, `${r.atrPct.toFixed(2)}%`],
    [t.cost, `${(r.costShare * 100).toFixed(0)}%`],
  ];
  if (r.strategies.length > 1) facts.push([t.also, r.strategies.slice(1).map((x) => STRATEGY[lang][x]).join(", ")]);
  const enter = ms
    ? `${STRATEGY.ms[r.strategies[0]]} pada ${tf}. Masuk hanya jika harga ${long ? "naik ke" : "turun ke"} ${price(r.trigger)}, iaitu melepasi candle isyarat.`
    : `${STRATEGY.en[r.strategies[0]]} on ${tf}. Enter only if price ${long ? "rises to" : "falls to"} ${price(r.trigger)}, beyond the signal candle.`;
  const cancel = ms
    ? [`harga mencecah stop loss ${price(r.stop)} sebelum masuk`, `struktur ${tf} bertukar ${long ? "turun" : "naik"} sebelum masuk`, `harga sampai TP1 tanpa mencecah paras masuk`, `tiada entry sehingga ${utc(r.expiresAt)} UTC`]
    : [`price trades the stop at ${price(r.stop)} before the entry`, `${tf} structure turns ${long ? "down" : "up"} before the entry`, "price reaches TP1 without trading the entry", `there is no entry by ${utc(r.expiresAt)} UTC`];
  return (
    <div className="card-details">
      <p>
        <strong>{GRADE[lang][r.grade]}.</strong> {STATUS[lang][r.status][1]}
      </p>
      <h4>{t.why}</h4>
      <ul>
        {reasons(r, lang, gradeA).map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <h4>{t.views}</h4>
      <dl className="parts">
        {qualities(r, lang).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-note text-muted">{t.viewsNote}</p>
      <h4>{t.entryWhy}</h4>
      <p>{enter}</p>
      <p>
        <span className="bull">{t.supports}:</span> {list(r.supports)}
      </p>
      <p>
        <span className="bear">{t.against}:</span> {list(r.against)}
      </p>
      {r.missing.length > 0 && (
        <p>
          <span className="pending">{t.missing}:</span> {list(r.missing)}
        </p>
      )}
      <h4>{t.cancel}</h4>
      <ul>
        {cancel.map((x) => (
          <li key={x}>{sentence(x)}.</li>
        ))}
      </ul>
      <h4>{t.parts}</h4>
      <dl className="parts">
        {r.parts.map((p) => (
          <div key={p.key}>
            <dt>{PART[lang][p.key]}</dt>
            <dd>
              {(p.value * p.weight).toFixed(0)} / {p.weight}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-note text-muted">{t.raw(r.raw, r.score, tf)}</p>
      <h4>{t.risk}</h4>
      <dl className="parts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
