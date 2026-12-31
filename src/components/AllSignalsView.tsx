"use client";

/** The paper account that takes every signal. Nothing here is an order, and the first paper account is not part of it. */
import { useState } from "react";
import { FRAME } from "@/lib/card";
import { SIGNAL_TIMEFRAMES } from "@/lib/config";
import type { AllSignalsAccount } from "@/lib/engine/allSignals";
import { type Json, useApi } from "@/lib/useApi";
import { EquityCurve } from "./EquityCurve";
import { useMode } from "./mode";
import { OUTCOME } from "./Opportunities";
import type { Lang } from "./RecentSetups";
import { price, Side, tone, utc } from "./ui";

type Data = Json<AllSignalsAccount>;
const HOUR = 3_600_000;
const count = (n: number) => n.toLocaleString("en-US");
const pct = (v: number | null, d = 0) => (v === null ? "–" : `${(v * 100).toFixed(d)}%`);
/** Dollars, with a sign for a result and without one for a balance. */
const plain = (v: number, d = 0) => `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const money = (v: number | null, d = 0) => (v === null ? "–" : `${v > 0 ? "+" : ""}${plain(v, d)}`);

const TEXT = {
  ms: {
    title: "Paper trade semua signal", lost: (a: string, n: string) => `Rugi ${a} daripada ${n} dagangan simulasi`, won: (a: string, n: string) => `Untung ${a} daripada ${n} dagangan simulasi`, none: "Belum ada dagangan yang selesai dalam pilihan ini",
    intro: (risk: string, start: string) => `Simulasi sahaja, tiada order sebenar. Setiap signal M15, H1 dan H4 yang masuk diambil dengan risiko ${risk}, bermula dengan ${start}. Signal baharu ditambah sendiri. Akaun latihan asal tidak disentuh.`,
    loading: "Memuatkan…", frames: "Timeframe", all: "SEMUA", period: "Tempoh", periods: { 7: "7 hari", 30: "30 hari", 0: "Semua masa" } as Record<number, string>,
    broke: (d: string) => `Akaun ini sudah habis pada ${d} UTC. Angka selepas itu hanya menunjukkan apa yang signal lain hasilkan.`,
    both: (n: string, v: string) => `Dengan ${n} dagangan yang belum ditutup pada harga sekarang, jumlahnya ${v}. Angka ini berubah mengikut pasaran.`,
    behind: (n: string) => `${n} dagangan terbuka belum dibaca semula lebih 6 jam (13 jam untuk H4), jadi keputusannya mungkin sudah berubah. Ia tidak dinilai dalam angka ini.`,
    lever: (n: string, x: string) => `Akaun sebenar tidak mampu mengikut semua ini. Pada kemuncaknya ${n} dagangan terbuka serentak dan memerlukan leverage ${x}.`,
    balance: "Baki selepas dagangan selesai", balanceNote: (v: string) => `bermula dengan ${v}`, floating: "Belum ditutup, harga sekarang", floatingNote: (a: string, b: string) => `${a} daripada ${b} ada harga semasa`, sum: "Jumlah akaun", sumNote: "termasuk yang belum ditutup", wl: "Menang / kalah", win: "Win rate", pf: "Profit factor", pfNote: "lebih 1 bermakna untung", costs: "Kos", costsNote: "yuran, slippage dan funding", fall: "Kejatuhan terdalam", fallNote: "dari baki tertinggi", open: "Terbuka sekarang", peak: "Paling banyak serentak", peakNote: (v: string) => `bernilai ${v}`,
    curve: "Untung rugi terkumpul", curveNote: "Dagangan yang selesai sahaja, selepas kos.", day: (d: string, n: number, r: string) => `${d} UTC: ${n} selesai, ${r}`,
    split: "Pecahan", group: "Kumpulan", trades: "Dagangan", net: "Untung rugi", ON_TIME: "Direkod pada masanya", LATE: "Dikira semula kemudian",
    recorded: "Yang dikira semula kemudian direkod lewat lebih satu candle, kerana server tidur atau baru dikemas kini. Peraturannya sama, tetapi signal itu tidak sempat diambil pada masanya.",
    list: "Dagangan", openTab: "Terbuka", closedTab: "Selesai", newest: (n: number, all: string) => `${n} terbaharu daripada ${all}.`, noOpen: "Tiada dagangan terbuka.", noClosed: "Tiada dagangan selesai.",
    pair: "Pair", side: "Arah", entered: "Masuk (UTC)", ended: "Tamat (UTC)", entry: "Harga masuk", stop: "Stop sekarang", now: "Harga sekarang", how: "Cara tamat", grade: "Gred", strict: "Disahkan",
    rules: "Signal yang bertindih dikira berasingan: pair yang sama boleh ada dagangan M15, H1 dan H4 serentak, malah long dan short serentak. Signal yang tidak sempat masuk tidak menjadi dagangan. Jika satu candle menyentuh stop loss dan sasaran, stop loss dikira dahulu. Dagangan tanpa harga semasa tidak dinilai.",
  },
  en: {
    title: "Paper trades of all signals", lost: (a: string, n: string) => `Lost ${a} over ${n} simulated trades`, won: (a: string, n: string) => `Made ${a} over ${n} simulated trades`, none: "No trade has ended in this selection yet",
    intro: (risk: string, start: string) => `Simulation only, no real orders. Every M15, H1 and H4 signal that entered is taken at ${risk} of risk, from a start of ${start}. New signals are added by themselves. The first paper account is not touched.`,
    loading: "Loading…", frames: "Timeframe", all: "ALL", period: "Period", periods: { 7: "7 days", 30: "30 days", 0: "All time" } as Record<number, string>,
    broke: (d: string) => `This account ran out of money on ${d} UTC. Figures after that only show what the other signals gave.`,
    both: (n: string, v: string) => `With the ${n} trades that are not closed at the price now, the total is ${v}. It moves with the market.`,
    behind: (n: string) => `${n} open trades have not been read again for over 6 hours (13 hours for H4), so they may have ended unseen. They have no value in these figures.`,
    lever: (n: string, x: string) => `A real account could not follow all of this. At the peak ${n} trades were open at once and needed ${x} leverage.`,
    balance: "Balance after ended trades", balanceNote: (v: string) => `started with ${v}`, floating: "Not closed, at the price now", floatingNote: (a: string, b: string) => `${a} of ${b} have a live price`, sum: "Account in all", sumNote: "with those not closed", wl: "Won / lost", win: "Win rate", pf: "Profit factor", pfNote: "above 1 makes money", costs: "Costs", costsNote: "fees, slippage and funding", fall: "Deepest fall", fallNote: "from the highest balance", open: "Open now", peak: "Most at once", peakNote: (v: string) => `worth ${v}`,
    curve: "Running profit and loss", curveNote: "Ended trades only, after costs.", day: (d: string, n: number, r: string) => `${d} UTC: ${n} ended, ${r}`,
    split: "Results by group", group: "Group", trades: "Trades", net: "Profit or loss", ON_TIME: "Recorded in time", LATE: "Worked out later",
    recorded: "Those worked out later were recorded more than one candle late, because the server slept or had just been updated. The rules are the same, but they could not have been taken in time.",
    list: "Trades", openTab: "Open", closedTab: "Ended", newest: (n: number, all: string) => `The newest ${n} of ${all}.`, noOpen: "No open trades.", noClosed: "No ended trades.",
    pair: "Pair", side: "Side", entered: "Entered (UTC)", ended: "Ended (UTC)", entry: "Entry price", stop: "Stop now", now: "Price now", how: "How it ended", grade: "Grade", strict: "Confirmed",
    rules: "Signals that overlap are counted apart: one pair can have M15, H1 and H4 trades at once, even long and short together. A signal that never entered is not a trade. When one candle touches both the stop and a target, the stop counts first. Trades without a live price are not valued.",
  },
} as const;

export function AllSignalsView() {
  const [mode] = useMode();
  const [tf, setTf] = useState("");
  const [days, setDays] = useState(0);
  const { data, error } = useApi<Data>(`/api/performance/paper?tf=${tf}&days=${days}`, 60_000);
  return <AllSignals data={data} error={error} lang={mode === "PENUH" ? "en" : "ms"} tf={tf} days={days} onTf={setTf} onDays={setDays} />;
}

export function AllSignals({ data, error, lang, tf, days, onTf, onDays }: { data: Data | null; error: string | null; lang: Lang; tf: string; days: number; onTf: (v: string) => void; onDays: (v: number) => void }) {
  const t = TEXT[lang];
  const s = data?.settled;
  return (
    <div className="page space-y-8" lang={lang}>
      <div>
        <h1>{!s ? t.title : !s.trades ? t.none : (s.net < 0 ? t.lost : t.won)(plain(Math.abs(s.net)), count(s.trades))}</h1>
        {data && <p className="text-muted max-w-[80ch]">{t.intro(plain(data.riskUsd), plain(data.startEquity))}</p>}
        {data && data.open.priced > 0 && <p className="max-w-[80ch]">{t.both(count(data.open.priced), money(data.equity - data.startEquity))}</p>}
        {data && data.open.behind > 0 && <p className="pending max-w-[80ch]">{t.behind(count(data.open.behind))}</p>}
        {data?.brokeAt && <p className="bear max-w-[80ch]">{t.broke(utc(data.brokeAt))}</p>}
        {data && data.peakLeverage > 3 && <p className="pending max-w-[80ch]">{t.lever(count(data.peakOpen), `${data.peakLeverage.toFixed(0)}x`)}</p>}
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
      {!data ? !error && <p className="text-muted">{t.loading}</p> : <Account data={data} lang={lang} />}
    </div>
  );
}

function Account({ data, lang }: { data: Data; lang: Lang }) {
  const t = TEXT[lang];
  const s = data.settled;
  const tiles: Array<[string, string, string?, string?]> = [
    [t.balance, plain(data.balance), t.balanceNote(plain(data.startEquity)), tone(s.net)],
    [t.floating, data.open.priced ? money(data.open.net) : "–", t.floatingNote(count(data.open.priced), count(data.open.count)), tone(data.open.net)],
    [t.sum, plain(data.equity), t.sumNote, tone(data.equity - data.startEquity)],
    [t.wl, `${count(s.wins)} / ${count(s.trades - s.wins)}`],
    [t.win, pct(s.winRate, 1)],
    [t.pf, s.profitFactor?.toFixed(2) ?? "–", t.pfNote],
    [t.costs, plain(s.costs), t.costsNote],
    [t.fall, plain(data.deepestFall), t.fallNote],
    [t.open, count(data.open.count)],
    [t.peak, count(data.peakOpen), t.peakNote(plain(data.peakNotional))],
  ];
  const name: Record<string, string> = { ...FRAME, LONG: "Long", SHORT: "Short", ON_TIME: t.ON_TIME, LATE: t.LATE };
  const rows = [...data.parts.tf, ...data.parts.direction, ...data.parts.recorded];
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
      {data.curve.length > 1 && (
        <section className="panel p-4">
          <h2>{t.curve}</h2>
          <p className="text-muted mb-2">{t.curveNote}</p>
          <EquityCurve
            label={`${t.curve}: ${money(s.net)}`}
            show={(v) => money(v)}
            trades={data.curve.map((c) => ({ entryMs: c.at, exitMs: c.at + HOUR - 1, r: c.net, symbol: "", direction: "LONG" as const, note: t.day(utc(c.at), c.n, money(c.net)) }))}
          />
        </section>
      )}
      {rows.length > 0 && (
        <section className="panel" aria-label={t.split}>
          <h2 className="panel-title">{t.split}</h2>
          <div className="overflow-x-auto" tabIndex={0}>
            <table className="grid-table stack-table">
              <thead>
                <tr>
                  <th>{t.group}</th>
                  <th className="num">{t.trades}</th>
                  <th className="num">{t.win}</th>
                  <th className="num">{t.pf}</th>
                  <th className="num">{t.net}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="font-semibold">{name[r.key] ?? r.key}</td>
                    <td data-k={t.trades} className="num">{count(r.trades)}</td>
                    <td data-k={t.win} className="num">{pct(r.winRate)}</td>
                    <td data-k={t.pf} className="num">{r.profitFactor?.toFixed(2) ?? "–"}</td>
                    <td data-k={t.net} className={`num ${tone(r.net)}`}>{money(r.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.parts.recorded.some((r) => r.key === "LATE") && <p className="text-note text-muted p-4 max-w-[100ch]">{t.recorded}</p>}
        </section>
      )}
      <Trades data={data} lang={lang} />
      <p className="text-note text-muted max-w-[100ch]">{t.rules}</p>
    </>
  );
}

function Trades({ data, lang }: { data: Data; lang: Lang }) {
  const t = TEXT[lang];
  const [ended, setEnded] = useState(false);
  const rows = ended ? data.closedTrades : data.openTrades;
  const all = ended ? data.settled.trades : data.open.count;
  return (
    <section className="panel" aria-label={t.list}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <h2 className="flex-1 basis-40">{t.list}</h2>
        <div className="frames" role="group" aria-label={t.list}>
          <button aria-pressed={!ended} onClick={() => setEnded(false)}>{t.openTab}</button>
          <button aria-pressed={ended} onClick={() => setEnded(true)}>{t.closedTab}</button>
        </div>
      </div>
      {!rows.length ? (
        <p className="text-muted px-4 pb-4">{ended ? t.noClosed : t.noOpen}</p>
      ) : (
        <div className="overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t.pair}</th>
                <th>{t.side}</th>
                <th className="num">{t.net}</th>
                <th>{t.grade}</th>
                <th className="num">{t.entry}</th>
                {ended ? <th>{t.how}</th> : <><th className="num">{t.now}</th><th className="num">{t.stop}</th></>}
                <th>{ended ? t.ended : t.entered}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{FRAME[r.tf] ?? r.tf}</span>
                  </td>
                  <td><Side d={r.direction} /></td>
                  <td className={`num ${tone(r.net)}`}>{money(r.net, 2)}</td>
                  <td>{r.grade === "STRICT" ? t.strict : r.grade}</td>
                  <td className="num">{price(r.fill)}</td>
                  {"closedAt" in r ? <td>{OUTCOME[lang][r.status] ?? r.status}</td> : <><td className="num">{price(r.price)}</td><td className="num">{price(r.stop)}</td></>}
                  <td>{utc("closedAt" in r ? r.closedAt : r.openedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && <p className="text-note text-muted p-4">{t.newest(rows.length, count(all))}</p>}
    </section>
  );
}
