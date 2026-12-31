"use client";

/** How every signal of the system did, traded or not. The paper account has its own place on the Intelligence page. */
import { useState } from "react";
import { FRAME } from "@/lib/card";
import { type OpportunityStrategy, SIGNAL_TIMEFRAMES } from "@/lib/config";
import type { SignalResults } from "@/lib/engine/signalResults";
import { OPPORTUNITY_EVIDENCE } from "@/lib/evidence";
import { type Json, useApi } from "@/lib/useApi";
import { EquityCurve } from "./EquityCurve";
import { useMode } from "./mode";
import { OUTCOME, STRATEGY } from "./Opportunities";
import type { Lang } from "./RecentSetups";
import { price, Side, signed, tone, utc, words } from "./ui";

type Data = Json<SignalResults>;
type Group = Data["groups"]["pair"][number];
type Dimension = keyof Data["groups"];
const DIMENSIONS: Dimension[] = ["tf", "strategy", "regime", "condition", "pair", "direction", "grade", "version", "exchange", "strategy|tf", "strategy|regime", "regime|tf"];
const MARKET: Record<string, string> = {
  STRONG_BULL: "Naik kuat", WEAK_BULL: "Naik lemah", STRONG_BEAR: "Turun kuat", WEAK_BEAR: "Turun lemah", RANGING: "Mendatar", HIGH_VOLATILITY: "Sangat bergelora", LOW_VOLATILITY: "Sangat tenang", UNCERTAIN: "Tidak jelas", NOT_RECORDED: "Tidak direkod",
  ACCELERATION: "Trend memecut", EXHAUSTION: "Pergerakan hampir habis", BREAKOUT_READY: "Sedia untuk breakout", LIQUIDITY_REVERSAL: "Berpatah selepas sapuan stop",
};
const DAY = 86_400_000;
const pct = (v: number | null, d = 0) => (v === null ? "–" : `${(v * 100).toFixed(d)}%`);
const count = (n: number) => n.toLocaleString("en-US");

const TEXT = {
  ms: {
    title: "Prestasi semua signal", head: (w: string, n: string) => `Win rate ${w} daripada ${n} signal yang selesai`, none: "Belum ada signal yang selesai dalam pilihan ini",
    intro: "Dikira daripada setiap signal M15, H1 dan H4 yang dihasilkan sistem, sama ada anda ambil atau tidak. Akaun paper tidak termasuk.",
    loading: "Memuatkan…", frames: "Timeframe", all: "SEMUA", period: "Tempoh", periods: { 7: "7 hari", 30: "30 hari", 0: "Semua masa" } as Record<number, string>,
    lose: (r: string) => `Setakat ini rugi: purata ${r} setiap signal selepas kos. Win rate sahaja tidak menunjukkan untung.`, gain: (r: string) => `Setakat ini untung: purata ${r} setiap signal selepas kos.`, flat: "Setakat ini pulang modal selepas kos.",
    few: (n: number, min: number) => `Baru ${n} signal selesai. Di bawah ${min}, keputusan masih banyak bergantung pada nasib.`,
    win: "Win rate", likely: (a: string, b: string) => `anggaran julat ${a} hingga ${b}`, avg: "Purata setiap signal", afterCosts: "selepas kos", pf: "Profit factor", pfNote: "lebih 1 bermakna untung", even: "Win rate untuk pulang modal", evenNote: "pada saiz untung dan rugi sekarang",
    found: "Signal dihasilkan", wl: "Menang / kalah", tp1: "Capai TP1", tp1Note: "daripada yang selesai", running: "Masih berjalan", runningNote: "menunggu masuk atau belum tamat", unfilled: "Tidak sempat masuk", unfilledNote: "tidak dikira menang atau kalah", fall: "Kejatuhan terdalam", fallNote: "jumlah R, dikira setiap hari",
    curve: "Jumlah keputusan terkumpul", curveNote: "Jika setiap signal dirisikokan jumlah yang sama. 1R ialah jumlah yang dirisikokan pada satu signal.", day: (d: string, n: number, r: string) => `${d}: ${n} selesai, ${r}`,
    split: "Pecahan keputusan", by: { tf: "Timeframe", strategy: "Strategi", regime: "Keadaan pasaran", condition: "Keadaan sementara", pair: "Pair", direction: "Arah", grade: "Gred", version: "Versi peraturan", exchange: "Bursa", "strategy|tf": "Strategi dan timeframe", "strategy|regime": "Strategi dan pasaran", "regime|tf": "Pasaran dan timeframe" } as Record<string, string>, group: "Kumpulan",
    streak: "Kalah berturut-turut", streakNote: (n: number) => `paling teruk, sekarang ${n}`, winLoss: "Purata menang / kalah", winLossNote: "saiz setiap satu", hold: "Tempoh dipegang", holdNote: "purata", often: "Kekerapan", oftenNote: "signal sehari", steady: "Minggu untung", steadyNote: (s: string) => `beza antara minggu ${s}`, steadyNone: "belum cukup minggu", hours: "jam", range: "Julat purata", small: "sampel kecil", smallNote: "Julat purata menganggap setiap signal bebas. Coin selalunya bergerak bersama, jadi julat sebenar lebih lebar. Kumpulan bertanda sampel kecil ada kurang daripada 30 signal selesai: jangan buat kesimpulan daripadanya.", newer: "Direkod sejak kemas kini terbaharu sahaja.", ended: "Selesai", average: "Purata", total: "Jumlah", pairNote: "12 pair dengan paling banyak signal selesai.",
    strict: "Disahkan (strategi ketat)", grade: (g: string) => `Gred ${g}`, gradeHead: "Gred",
    recent: "Keputusan terkini", closed: "Tamat (UTC)", pair: "Pair", side: "Arah", entry: "Masuk", stop: "Stop loss", how: "Cara tamat", result: "Keputusan",
    tests: "Ujian sejarah, 1 Januari hingga 28 Disember 2026, 50 pair, selepas kos:", per: (n: string) => `${n} dagangan`, testsEnd: "Diasingkan daripada angka live di atas.", causes: "Lihat punca signal rugi dan apa yang sudah diuji.",
    since: (d: string) => `Rekod bermula ${d} UTC.`, how1: "Menang bermakna untung selepas yuran, slippage dan funding yang dianggarkan. Jika satu candle menyentuh stop loss dan sasaran, stop loss dikira dahulu. Keputusan yang sudah tamat tidak diubah lagi.",
    late: (n: string) => `${n} signal direkod lewat lebih satu candle kerana server tidur atau baru dikemas kini. Peraturannya sama, tetapi signal itu mungkin tidak sempat dilihat pada masanya.`, early: (n: string) => `${n} signal masih berjalan dan belum dikira. Stop loss biasanya kena lebih cepat daripada sasaran, jadi angka awal boleh kelihatan lebih teruk daripada keputusan akhir.`, unknown: (n: string) => `${n} signal tidak diketahui keputusannya kerana candle tidak dapat dibaca. Ia tidak dikira.`,
  },
  en: {
    title: "Performance of all signals", head: (w: string, n: string) => `Win rate ${w} over ${n} ended signals`, none: "No signal has ended in this selection yet",
    intro: "Counted from every M15, H1 and H4 signal the system gave, whether or not you took it. The paper account is not part of it.",
    loading: "Loading…", frames: "Timeframe", all: "ALL", period: "Period", periods: { 7: "7 days", 30: "30 days", 0: "All time" } as Record<number, string>,
    lose: (r: string) => `Losing so far: ${r} per signal on average after costs. A win rate alone does not show a profit.`, gain: (r: string) => `Profitable so far: ${r} per signal on average after costs.`, flat: "Breaking even so far, after costs.",
    few: (n: number, min: number) => `Only ${n} ended so far. Under ${min}, results are mostly luck.`,
    win: "Win rate", likely: (a: string, b: string) => `likely ${a} to ${b}`, avg: "Average per signal", afterCosts: "after costs", pf: "Profit factor", pfNote: "above 1 makes money", even: "Win rate to break even", evenNote: "at the present size of wins and losses",
    found: "Signals given", wl: "Won / lost", tp1: "Reached TP1", tp1Note: "of those that ended", running: "Still running", runningNote: "waiting to enter or not ended", unfilled: "Never entered", unfilledNote: "neither a win nor a loss", fall: "Deepest fall", fallNote: "total R, day by day",
    curve: "Running total", curveNote: "If every signal risked the same amount. 1R is the amount risked on one signal.", day: (d: string, n: number, r: string) => `${d}: ${n} ended, ${r}`,
    split: "Results by group", by: { tf: "Timeframe", strategy: "Strategy", regime: "Kind of market", condition: "Passing state", pair: "Pair", direction: "Direction", grade: "Grade", version: "Version of the rules", exchange: "Exchange", "strategy|tf": "Strategy and timeframe", "strategy|regime": "Strategy and market", "regime|tf": "Market and timeframe" } as Record<string, string>, group: "Group",
    streak: "Losses in a row", streakNote: (n: number) => `at worst, ${n} now`, winLoss: "Average win / loss", winLossNote: "size of each", hold: "Time held", holdNote: "on average", often: "How often", oftenNote: "signals a day", steady: "Weeks above zero", steadyNote: (s: string) => `weeks differ by ${s}`, steadyNone: "too few weeks yet", hours: "h", range: "Range of the average", small: "small sample", smallNote: "The range takes every signal as separate. Coins mostly move together, so the true range is wider. A group marked as a small sample has under 30 ended signals: conclude nothing from it.", newer: "Written down since the newest update only.", ended: "Ended", average: "Average", total: "Total", pairNote: "The 12 pairs with the most ended signals.",
    strict: "Confirmed (strict strategy)", grade: (g: string) => `Grade ${g}`, gradeHead: "Grade",
    recent: "Latest results", closed: "Ended (UTC)", pair: "Pair", side: "Side", entry: "Entry", stop: "Stop loss", how: "How it ended", result: "Result",
    tests: "Tests on history, 1 January to 28 December 2026, 50 pairs, after costs:", per: (n: string) => `${n} trades`, testsEnd: "Kept apart from the live figures above.", causes: "See why signals lose and what has been tried.",
    since: (d: string) => `Recorded since ${d} UTC.`, how1: "A win made money after estimated fees, slippage and funding. When one candle touches both the stop and a target, the stop counts first. A result that has ended is never changed.",
    late: (n: string) => `${n} signals were recorded more than one candle late, because the server slept or had just been updated. The rules are the same, but they may not have been visible in time.`, early: (n: string) => `${n} signals are still running and not counted. A stop is usually hit sooner than the targets, so early figures can look worse than the final ones.`, unknown: (n: string) => `The result of ${n} signals is not known because their candles could not be read. They are not counted.`,
  },
} as const;

export function PerformanceView() {
  const [mode] = useMode();
  const [tf, setTf] = useState("");
  const [days, setDays] = useState(0);
  const { data, error } = useApi<Data>(`/api/performance?tf=${tf}&days=${days}`, 60_000);
  return <Performance data={data} error={error} lang={mode === "PENUH" ? "en" : "ms"} tf={tf} days={days} onTf={setTf} onDays={setDays} />;
}

export function Performance({ data, error, lang, tf, days, onTf, onDays }: { data: Data | null; error: string | null; lang: Lang; tf: string; days: number; onTf: (v: string) => void; onDays: (v: number) => void }) {
  const t = TEXT[lang];
  const s = data?.total;
  return (
    <div className="page space-y-8" lang={lang}>
      <div>
        <h1>{!s ? t.title : s.ended ? t.head(pct(s.winRate), count(s.ended)) : t.none}</h1>
        {s && s.ended > 0 && <Verdict s={s} lang={lang} min={data.minEnded} />}
        <p className="text-muted max-w-[80ch]">{t.intro}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="frames" role="group" aria-label={t.frames}>
          {["", ...SIGNAL_TIMEFRAMES].map((v) => (
            <button key={v || "ALL"} aria-pressed={tf === v} onClick={() => onTf(v)}>
              {v ? FRAME[v] : t.all}
            </button>
          ))}
        </div>
        <div className="frames" role="group" aria-label={t.period}>
          {[7, 30, 0].map((d) => (
            <button key={d} aria-pressed={days === d} onClick={() => onDays(d)}>
              {t.periods[d]}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="bear">{error}</p>}
      {!data || !s ? !error && <p className="text-muted">{t.loading}</p> : <Results data={data} s={s} lang={lang} />}
    </div>
  );
}

function Verdict({ s, lang, min }: { s: Data["total"]; lang: Lang; min: number }) {
  const t = TEXT[lang];
  const r = s.averageR as number;
  const flat = Math.abs(r) < 0.005;
  return (
    <>
      <p className={flat ? "" : r > 0 ? "bull" : "bear"}>{flat ? t.flat : r > 0 ? t.gain(signed(r, 2, "R")) : t.lose(signed(r, 2, "R"))}</p>
      {s.running > s.ended * 0.2 && <p className="pending max-w-[80ch]">{t.early(count(s.running))}</p>}
      {s.ended < min && <p className="pending">{t.few(s.ended, min)}</p>}
    </>
  );
}

function Results({ data, s, lang }: { data: Data; s: Data["total"]; lang: Lang }) {
  const t = TEXT[lang];
  const tiles: Array<[string, string, string?, string?]> = [
    [t.win, pct(s.winRate, 1), s.range ? t.likely(pct(s.range[0]), pct(s.range[1])) : undefined],
    [t.avg, signed(s.averageR, 2, "R"), s.averageRange ? `${t.afterCosts}, ${t.likely(signed(s.averageRange[0], 2, "R"), signed(s.averageRange[1], 2, "R"))}` : t.afterCosts, tone(s.averageR)],
    [t.pf, s.profitFactor?.toFixed(2) ?? "–", t.pfNote],
    [t.even, pct(s.breakEven, 1), t.evenNote],
    [t.tp1, pct(s.tp1Rate), t.tp1Note],
    [t.found, count(s.found)],
    [t.wl, `${count(s.wins)} / ${count(s.ended - s.wins)}`],
    [t.running, count(s.running), t.runningNote],
    [t.unfilled, count(s.unfilled), t.unfilledNote],
    [t.fall, s.ended ? `${data.deepestFall.toFixed(1)}R` : "–", t.fallNote],
    [t.winLoss, s.averageWin === null && s.averageLoss === null ? "–" : `${signed(s.averageWin, 2, "R")} / ${signed(s.averageLoss, 2, "R")}`, t.winLossNote],
    [t.streak, s.ended ? String(data.losingStreak.worst) : "–", t.streakNote(data.losingStreak.now)],
    [t.hold, s.averageHours === null ? "–" : `${s.averageHours.toFixed(s.averageHours < 10 ? 1 : 0)} ${t.hours}`, t.holdNote],
    [t.often, data.perDay === null ? "–" : data.perDay.toFixed(data.perDay < 10 ? 1 : 0), t.oftenNote],
    [t.steady, data.stability.weeks ? `${data.stability.good} / ${data.stability.weeks}` : "–", data.stability.spread === null ? t.steadyNone : t.steadyNote(`${data.stability.spread.toFixed(2)}R`)],
  ];
  const grade = (k: string) => (k === "STRICT" ? t.strict : t.grade(k));
  return (
    <>
      <dl className="tiles">
        {tiles.map(([k, v, note, cls]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={cls}>{v}</dd>
            {note && <dd className="note">{note}</dd>}
          </div>
        ))}
      </dl>
      {data.daily.length > 1 && (
        <section className="panel p-4">
          <h2>{t.curve}</h2>
          <p className="text-muted mb-2">{t.curveNote}</p>
          <EquityCurve
            label={`${t.curve}: ${signed(s.sumR, 1, "R")}`}
            trades={data.daily.map((d) => {
              const at = Date.parse(d.day);
              return { entryMs: at, exitMs: at + DAY - 1, r: d.r, symbol: "", direction: "LONG" as const, note: t.day(d.day, d.n, signed(d.r, 1, "R")) };
            })}
          />
        </section>
      )}
      {s.found > 0 && <Breakdown data={data} lang={lang} grade={grade} />}
      {data.recent.length > 0 && (
        <section className="panel overflow-x-auto" tabIndex={0}>
          <h2 className="panel-title">{t.recent}</h2>
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t.closed}</th>
                <th>{t.pair}</th>
                <th>{t.side}</th>
                <th>{t.gradeHead}</th>
                <th className="num">{t.entry}</th>
                <th className="num">{t.stop}</th>
                <th>{t.how}</th>
                <th className="num">{t.result}</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((r) => (
                <tr key={r.id}>
                  <td>{utc(r.endedAt)}</td>
                  <td>
                    <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{FRAME[r.tf] ?? r.tf}</span>
                  </td>
                  <td>
                    <Side d={r.direction} />
                  </td>
                  <td>{grade(r.grade)}</td>
                  <td className="num">{price(r.entry)}</td>
                  <td className="num">{price(r.stop)}</td>
                  <td>{OUTCOME[lang][r.status] ?? r.status}</td>
                  <td className={`num ${tone(r.r)}`}>{signed(r.r, 2, "R")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <div className="text-note text-muted max-w-[100ch] space-y-1">
        <p>
          {t.tests} {SIGNAL_TIMEFRAMES.map((f) => `${FRAME[f]} ${signed(OPPORTUNITY_EVIDENCE[f].averageR, 3, "R")} (${t.per(count(OPPORTUNITY_EVIDENCE[f].trades))})`).join(", ")}. {t.testsEnd} <a href="/intelligence#control">{t.causes}</a>
        </p>
        <p>
          {data.since !== null && t.since(utc(data.since))} {t.how1}
        </p>
        {s.late > 0 && <p>{t.late(count(s.late))}</p>}
        {s.unknown > 0 && <p>{t.unknown(count(s.unknown))}</p>}
      </div>
    </>
  );
}

function Breakdown({ data, lang, grade }: { data: Data; lang: Lang; grade: (k: string) => string }) {
  const t = TEXT[lang];
  const [by, setBy] = useState<Dimension>("tf");
  const market = (k: string) => (lang === "ms" ? (MARKET[k] ?? k) : words(k));
  const one: Record<string, (k: string) => string> = {
    tf: (k) => FRAME[k] ?? k, strategy: (k) => (k === "STRICT" ? t.strict : (STRATEGY[lang][k as OpportunityStrategy] ?? k)), regime: market, condition: market, pair: (k) => k.replace("USDT", ""),
    direction: (k) => (k === "LONG" ? "Long" : "Short"), grade, version: (k) => k, exchange: words,
  };
  const label = (key: string) => key.split("|").map((k, i) => one[by.split("|")[i]](k)).join(", ");
  const rows: Group[] = data.groups[by].slice(0, 40);
  return (
    <section className="panel" aria-label={t.split}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <h2 className="flex-1 basis-40">{t.split}</h2>
        <select aria-label={t.split} value={by} onChange={(e) => setBy(e.target.value as Dimension)}>
          {DIMENSIONS.map((d) => (
            <option key={d} value={d}>
              {t.by[d]}
            </option>
          ))}
        </select>
      </div>
      <div className="overflow-x-auto" tabIndex={0}>
        <table className="grid-table stack-table">
          <thead>
            <tr>
              <th>{t.group}</th>
              <th className="num">{t.ended}</th>
              <th className="num">{t.win}</th>
              <th className="num">{t.average}</th>
              <th className="num">{t.range}</th>
              <th className="num">{t.pf}</th>
              <th className="num">{t.total}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  <span className="font-semibold">{label(r.key)}</span> {r.sample === "FEW" && <span className="badge badge-pending">{t.small}</span>}
                </td>
                <td data-k={t.ended} className="num">{count(r.ended)}</td>
                <td data-k={t.win} className="num">{pct(r.winRate)}</td>
                <td data-k={t.average} className={`num ${tone(r.averageR)}`}>{signed(r.averageR, 2, "R")}</td>
                <td data-k={t.range} className="num">{r.averageRange ? `${signed(r.averageRange[0], 2)} … ${signed(r.averageRange[1], 2, "R")}` : "–"}</td>
                <td data-k={t.pf} className="num">{r.profitFactor?.toFixed(2) ?? "–"}</td>
                <td data-k={t.total} className={`num ${tone(r.ended ? r.sumR : null)}`}>{r.ended ? signed(r.sumR, 1, "R") : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-note text-muted p-4">
        {by === "pair" && `${t.pairNote} `}
        {by === "condition" && `${t.newer} `}
        {t.smallNote}
      </p>
    </section>
  );
}
