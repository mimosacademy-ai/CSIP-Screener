"use client";

/** Graded opportunities of the last 24 hours: any one strategy may start one, and the evidence for and against is shown with it. */
import { Fragment, useMemo, useState } from "react";
import type { OpportunityStrategy } from "@/lib/config";
import type { Opportunities as Live, OpportunityStatus } from "@/lib/engine/opportunityFeed";
import type { Grade, OpportunityKind, PartKey } from "@/lib/engine/opportunity";
import { OPPORTUNITY_EVIDENCE } from "@/lib/evidence";
import { type Json, useApi } from "@/lib/useApi";
import type { Lang } from "./RecentSetups";
import { ago, LivePrice, price, Side, signed, tone, utc } from "./ui";

type Data = Json<Live>;
type Row = Data["rows"][number];
const SHOWN = 15;

const STRATEGY: Record<Lang, Record<OpportunityStrategy, string>> = {
  ms: { TREND: "Sambungan trend", BREAKOUT: "Breakout momentum", PULLBACK: "Pullback dalam trend", EARLY_REVERSAL: "Pembalikan awal", STRUCTURE_SHIFT: "Struktur bertukar arah", EMA_TREND: "EMA 20 melintasi 50", MACD_SHIFT: "MACD bertukar arah", RSI_RECOVERY: "RSI pulih", SR_REACTION: "Tolakan di support atau resistance", VOLATILITY: "Volatiliti mengembang" },
  en: { TREND: "Trend continuation", BREAKOUT: "Momentum breakout", PULLBACK: "Pullback in a trend", EARLY_REVERSAL: "Early reversal", STRUCTURE_SHIFT: "Structure shift", EMA_TREND: "EMA 20 crosses 50", MACD_SHIFT: "MACD shift", RSI_RECOVERY: "RSI recovery", SR_REACTION: "Support or resistance reaction", VOLATILITY: "Volatility expansion" },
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
/** Names given by the engine, in Malay where a plain word exists. */
const CHECK_MS: Record<string, string> = {
  structure: "struktur 15m", swings: "bentuk swing", "liquidity sweep": "liquidity sweep", "fair value gap": "fair value gap", EMA200: "EMA200 15m", "distance from EMA20": "jarak dari EMA20", "candle close": "kedudukan tutup candle",
  volume: "volume", "cost against risk": "kos berbanding risiko", "stop distance": "jarak stop loss", volatility: "volatiliti",
};
const checkName = (n: string, lang: Lang) => (lang === "en" ? n : (CHECK_MS[n] ?? n.replace("side of EMA200", "berbanding EMA200").replace("structure", "struktur")));
const OUTCOME: Record<Lang, Record<string, string>> = {
  ms: { STOP_LOSS_HIT: "kena stop loss", CLOSED_TRAIL: "tamat selepas TP1", CLOSED_BE: "tamat pada harga masuk selepas TP1", TP3_HIT: "capai semua sasaran", CLOSED_TIME: "tamat tempoh pegangan", MISSED_ENTRY: "harga lari sebelum masuk" },
  en: { STOP_LOSS_HIT: "stop loss hit", CLOSED_TRAIL: "closed after TP1", CLOSED_BE: "closed at entry after TP1", TP3_HIT: "all targets hit", CLOSED_TIME: "held for the longest time", MISSED_ENTRY: "price left before entry" },
};

const TEXT = {
  ms: {
    title: "Peluang M15",
    now: ([ready, watching, entered]: number[]) => `${ready} sedia, ${watching} memerhati, ${entered} sudah masuk`,
    intro: "Peluang long dan short daripada sepuluh strategi, dinilai A, B atau C mengikut berapa banyak bukti yang selari. Gred bukan peluang untuk menang. Panel tidak menyemaknya dan akaun latihan tidak memasukinya.",
    wait: "Pelayan baru bangun dan sedang membaca pasaran. Senarai muncul selepas semakan pertama.", fail: "Senarai ini tidak dapat dibaca. Cuba lagi sebentar.",
    evidence: (n: string, avg: string, grades: string) => `Belum terbukti untung. Dalam ujian ${n} dagangan, purata ${avg} bagi setiap 1 USDT yang dirisikokan, selepas kos (${grades}). Untuk latihan sahaja.`,
    loss: (v: string) => `rugi ${v} USDT`, gain: (v: string) => `untung ${v} USDT`,
    off: "Senarai ini dimatikan di Settings.",
    none: "Tiada peluang yang sepadan dengan tapisan ini.", empty: (n: number) => `Tiada peluang pada ${n} pair dalam 24 jam lalu.`,
    head: ["Gred", "Pair", "Arah", "Status", "Strategi", "Harga", "Masuk pada", "Stop loss", "TP1", "RR ke TP3", "Skor", "Umur"],
    all: { grade: "Semua gred", side: "Long dan short", status: "Aktif sahaja", strategy: "Semua strategi" }, everything: "Aktif dan tamat",
    grade: "Gred", side: "Arah", status: "Status", strategy: "Strategi", inZone: "harga di paras masuk", details: "butiran",
    tp: "TP2 dan TP3", htf: "Timeframe tinggi", frame: "Timeframe utama", at: "Dikesan (UTC)", until: "Sah hingga (UTC)", entered: "Masuk (UTC)", rr: "RR selepas kos", cost: "Kos daripada risiko", kind: "Jenis", also: "Turut dikesan",
    supports: "Menyokong", against: "Bercanggah", missing: "Data tiada", nothing: "Tiada", more: (n: number) => `Tunjuk ${n} lagi`, up: "naik", down: "turun", unknown: "tiada data",
    tally: (g: string, f: number, c: number, up: number) => `${g}: ${f} dikesan, ${c} selesai, ${up} untung`, held: (n: number) => `${n} pair ditahan kerana spread, pergerakan besar atau baru disenaraikan.`, unread: (n: number) => `${n} carta tidak dapat dibaca, jadi tiada peluang ditunjukkan untuknya.`, tag: "24 jam lalu",
  },
  en: {
    title: "M15 opportunities",
    now: ([ready, watching, entered]: number[]) => `${ready} ready, ${watching} watching, ${entered} triggered`,
    intro: "Longs and shorts from ten strategies, graded A, B or C by how much of the evidence agrees. A grade is not a chance of winning. The panel does not judge them and the practice account does not take them.",
    wait: "The server has just woken up and is reading the market. The list appears after the first check.", fail: "This list could not be read. It is tried again by itself.",
    evidence: (n: string, avg: string, grades: string) => `Not proven to make money. Over ${n} tested trades these averaged a ${avg} for every 1 USDT at risk, after costs (${grades}). For practice only.`,
    loss: (v: string) => `loss of ${v} USDT`, gain: (v: string) => `gain of ${v} USDT`,
    off: "This list is turned off in Settings.",
    none: "No opportunity matches these filters.", empty: (n: number) => `No opportunity on ${n} pairs in the last 24 hours.`,
    head: ["Grade", "Pair", "Side", "Status", "Strategy", "Price", "Enter at", "Stop", "TP1", "RR to TP3", "Score", "Age"],
    all: { grade: "All grades", side: "Long and short", status: "Active only", strategy: "All strategies" }, everything: "Active and ended",
    grade: "Grade", side: "Side", status: "Status", strategy: "Strategy", inZone: "price at the trigger", details: "details",
    tp: "TP2 and TP3", htf: "Higher timeframes", frame: "Main timeframe", at: "Found (UTC)", until: "Valid until (UTC)", entered: "Entered (UTC)", rr: "RR after costs", cost: "Costs out of the risk", kind: "Type", also: "Also fired",
    supports: "Supports it", against: "Conflicts", missing: "No data", nothing: "None", more: (n: number) => `Show the other ${n}`, up: "up", down: "down", unknown: "no data",
    tally: (g: string, f: number, c: number, up: number) => `${g}: ${f} found, ${c} ended, ${up} up`, held: (n: number) => `${n} pairs are on hold for their spread, a very large move or a recent listing.`, unread: (n: number) => `${n} charts could not be read, so nothing is shown for them.`, tag: "Last 24 hours",
  },
} as const;

const ENDED: OpportunityStatus[] = ["EXPIRED", "INVALIDATED", "CLOSED"];

export function Opportunities({ lang }: { lang: Lang }) {
  const { data, error } = useApi<Data>("/api/v3/opportunities", 30_000);
  return <OpportunityList data={data} error={error} lang={lang} />;
}

export function OpportunityList({ data, error, lang }: { data: Data | null; error: string | null; lang: Lang }) {
  const [f, setF] = useState({ grade: "", side: "", status: "", strategy: "" });
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const t = TEXT[lang];
  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (r) => (!f.grade || r.grade === f.grade) && (!f.side || r.direction === f.side) && (!f.strategy || r.strategies.includes(f.strategy as OpportunityStrategy)) && (f.status === "ALL" || (f.status ? r.status === f.status : !ENDED.includes(r.status))),
      ),
    [data, f],
  );
  const pick = (key: keyof typeof f, options: Array<readonly [string, string]>) => (
    <select aria-label={`${t.title}: ${t[key]}`} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      <option value="">{t.all[key]}</option>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
  const E = OPPORTUNITY_EVIDENCE;
  const avg = Math.abs(E.averageR).toFixed(2);
  return (
    <section aria-label={t.title} lang={lang}>
      <h2>
        {t.title}
        {data?.ready && <span className="text-muted font-normal"> {t.now(["READY", "WATCHING", "TRIGGERED"].map((x) => data.rows.filter((r) => r.status === x).length))}</span>}
      </h2>
      <p className="text-muted max-w-[80ch]">{t.intro}</p>
      <p className="pending max-w-[80ch] mt-1 mb-3">{t.evidence(E.trades.toLocaleString("en-US"), E.averageR < 0 ? t.loss(avg) : t.gain(avg), Object.entries(E.grades).map(([g, v]) => `${g} ${signed(v)}`).join(", "))}</p>
      {data?.enabled === false ? (
        <p className="text-muted">{t.off}</p>
      ) : !data || !data.ready ? (
        <p className="text-muted">{error && !data ? t.fail : t.wait}</p>
      ) : (
        <>
          <div className="filters mb-3">
            {pick("grade", (["A", "B", "C"] as const).map((g) => [g, `${g}: ${GRADE[lang][g]}`]))}
            {pick("side", [["LONG", "Long"], ["SHORT", "Short"]])}
            {pick("status", [["ALL", t.everything], ...Object.entries(STATUS[lang]).map(([k, [text]]) => [k, text] as const)])}
            {pick("strategy", Object.entries(STRATEGY[lang]))}
          </div>
          {rows.length === 0 ? (
            <p className="text-muted">{data.rows.length ? t.none : t.empty(data.pairs)}</p>
          ) : (
            <div className="panel overflow-x-auto" tabIndex={0}>
              <table className="grid-table screener">
                <thead>
                  <tr>
                    {t.head.map((h, i) => (
                      <th key={h} className={i > 4 ? "num" : ""}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, all ? undefined : SHOWN).map((r) => (
                    <Fragment key={r.id}>
                      <tr className="clickable" data-open={open === r.id || undefined} onClick={() => setOpen(open === r.id ? null : r.id)}>
                        <td>
                          <span className={`badge badge-${r.grade === "A" ? "bull" : r.grade === "B" ? "neutral" : "pending"}`} title={GRADE[lang][r.grade]}>
                            {r.grade}
                          </span>
                        </td>
                        <td>
                          <button className="text-left" aria-expanded={open === r.id}>
                            <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.tf}</span>
                            <span className="sr-only"> {t.details}</span>
                          </button>
                        </td>
                        <td>
                          <Side d={r.direction} />
                        </td>
                        <td>
                          <span className={`badge badge-${STATUS_TONE[r.status]}`} title={STATUS[lang][r.status][1]}>
                            {STATUS[lang][r.status][0]}
                          </span>
                          {r.inZone && <span className="block text-note">{t.inZone}</span>}
                          {(r.r ?? r.openR) !== null && <span className={`ml-2 ${tone(r.r ?? r.openR)}`}>{signed(r.r ?? r.openR)}R</span>}
                          {r.r === null && OUTCOME[lang][r.outcome] && <span className="block text-note text-muted">{OUTCOME[lang][r.outcome]}</span>}
                        </td>
                        <td>{STRATEGY[lang][r.strategies[0]]}</td>
                        <td className="num">
                          <LivePrice symbol={r.symbol} fallback={r.price} exchange={r.exchange} />
                        </td>
                        <td className="num">{price(r.trigger)}</td>
                        <td className="num">{price(r.stop)}</td>
                        <td className="num">{price(r.tp[0])}</td>
                        <td className="num">{r.rr.toFixed(1)}</td>
                        <td className="num">{r.score}</td>
                        <td className="num">{ago(data.at - r.at)}</td>
                      </tr>
                      {open === r.id && (
                        <tr>
                          <td colSpan={t.head.length} className="!whitespace-normal bg-[var(--panel-2)]">
                            <Details r={r} lang={lang} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              {!all && rows.length > SHOWN && (
                <div className="p-3">
                  <button className="btn" onClick={() => setAll(true)}>
                    {t.more(rows.length - SHOWN)}
                  </button>
                </div>
              )}
            </div>
          )}
          <p className="text-note text-muted mt-2 max-w-[100ch]">
            {t.tag}. {data.tally.map((x) => `${t.tally(x.grade, x.found, x.closed, x.up)}${x.averageR === null ? "" : ` (${signed(x.averageR)}R)`}`).join(". ")}. {data.onHold > 0 && `${t.held(data.onHold)} `}
            {data.unread > 0 && t.unread(data.unread)}
          </p>
        </>
      )}
    </section>
  );
}

function Details({ r, lang }: { r: Row; lang: Lang }) {
  const t = TEXT[lang];
  const facts: Array<[string, string]> = [
    [t.kind, KIND[lang][r.kind]],
    [t.frame, r.tf],
    [t.htf, r.htf.map((h) => `${h.tf} ${h.side > 0 ? t.up : h.side < 0 ? t.down : t.unknown}`).join(", ")],
    [t.tp, `${price(r.tp[1])}, ${price(r.tp[2])}`],
    [t.rr, r.netRr.toFixed(2)],
    [t.cost, `${(r.costShare * 100).toFixed(0)}%`],
    [t.at, utc(r.at)],
    [r.enteredAt ? t.entered : t.until, utc(r.enteredAt ?? r.expiresAt)],
  ];
  if (r.strategies.length > 1) facts.push([t.also, r.strategies.slice(1).map((x) => STRATEGY[lang][x]).join(", ")]);
  const list = (names: string[]) => (names.length ? names.map((n) => checkName(n, lang)).join(", ") : t.nothing);
  return (
    <div className="py-2 max-w-[min(900px,calc(100vw-80px))]">
      <p className="mb-3">
        <strong>{GRADE[lang][r.grade]}.</strong> {STATUS[lang][r.status][1]}
        {r.status === "CLOSED" && OUTCOME[lang][r.outcome] && ` ${OUTCOME[lang][r.outcome].replace(/^./, (c) => c.toUpperCase())}.`}
      </p>
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2 mb-3">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-note text-muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <dl className="grid gap-y-1 mb-3">
        {r.parts.map((p) => (
          <div key={p.key} className="grid grid-cols-[170px_1fr] gap-x-3">
            <dt className="text-muted">{PART[lang][p.key]}</dt>
            <dd>
              {(p.value * p.weight).toFixed(0)} / {p.weight}
            </dd>
          </div>
        ))}
      </dl>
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
    </div>
  );
}
