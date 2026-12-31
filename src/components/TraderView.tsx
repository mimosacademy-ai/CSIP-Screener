"use client";

/** The simulated account of Trader Faez: what it holds, what it left and why. Nothing here is an order. */
import { useState } from "react";
import { FRAME } from "@/lib/card";
import type { TraderAccount } from "@/lib/engine/trader";
import type { Reason } from "@/lib/engine/traderRules";
import { type Json, useApi } from "@/lib/useApi";
import { EquityCurve } from "./EquityCurve";
import { useMode } from "./mode";
import { OUTCOME } from "./Opportunities";
import type { Lang } from "./RecentSetups";
import { price, Side, signed, tone, utc } from "./ui";

type Data = Json<TraderAccount>;
const count = (n: number) => n.toLocaleString("en-US");
const pct = (v: number | null, d = 0) => (v === null ? "–" : `${(v * 100).toFixed(d)}%`);
const plain = (v: number, d = 0) => `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const money = (v: number | null, d = 2) => (v === null ? "–" : `${v > 0 ? "+" : ""}${plain(v, d)}`);

const TEXT = {
  ms: {
    lost: (a: string, n: string) => `Trader Faez rugi ${a} daripada ${n} dagangan simulasi`, won: (a: string, n: string) => `Trader Faez untung ${a} daripada ${n} dagangan simulasi`, none: "Trader Faez belum ada dagangan yang selesai",
    intro: "Simulasi sahaja, tiada order sebenar. Akaun ini memilih beberapa signal yang tepat masa mengikut had di bawah. Setiap keputusan direkod ketika signal dilihat dan tidak dikira semula kemudian.",
    proof: "Belum terbukti untung. Apabila peraturan asal akaun ini diuji pada signal Januari 2023 hingga Disember 2026, $10,000 menjadi kira-kira $6,500 selepas kos.",
    loading: "Memuatkan…", off: "Akaun ini dimatikan di Settings. Dagangan yang sudah dibuka terus diikut.", start: "Belum ada signal yang dinilai. Akaun ini bermula selepas imbasan seterusnya.",
    stopped: (v: string, d: string) => `Had rugi harian ${v} sudah dicapai. Tiada dagangan baharu sehingga ${d} UTC.`,
    balance: "Baki selepas dagangan selesai", from: (v: string) => `bermula dengan ${v}`, floating: "Belum ditutup, harga sekarang", floatingNote: (a: number, b: number) => `${a} daripada ${b} ada harga semasa`,
    today: "Hari ini", todayNote: (v: string) => `berhenti selepas rugi ${v}`, slots: "Posisi digunakan", slotsNote: (o: number, w: number) => `${o} terbuka, ${w} menunggu`, wl: "Menang / kalah", win: "Win rate", pf: "Profit factor", pfNote: "lebih 1 bermakna untung", costs: "Kos", costsNote: "yuran, slippage dan funding", average: "Purata setiap dagangan", averageNote: "1R ialah jarak ke stop loss", fall: "Kejatuhan terdalam", fallNote: "dari baki tertinggi",
    rules: "Peraturan akaun", rule: (r: Data["rules"]) => [`Paling banyak ${r.maxOpen} posisi, satu bagi setiap pair. Order yang menunggu turut dikira.`, `Risiko ${r.riskPct}% daripada baki bagi setiap dagangan, termasuk kos.`, `Berhenti pada hari itu selepas rugi ${r.dailyLossPct}%. Hari bermula 00:00 UTC, iaitu 8 pagi waktu Malaysia.`, `Signal mesti dilihat dalam ${r.maxDelayMinutes} minit selepas candle ditutup.`, r.minTargetCosts > 0 ? `TP1 mesti sekurang-kurangnya ${r.minTargetCosts} kali kos dagangan.` : "Tiada had sasaran minimum.", "Jika tempat terhad, skor tertinggi didahulukan."], change: "Ubah di Settings",
    running: "Dagangan sekarang", noRunning: "Tiada dagangan terbuka atau menunggu.", waiting: "menunggu harga masuk", pair: "Pair", side: "Arah", net: "Untung rugi", risk: "Risiko", entry: "Harga masuk", now: "Harga sekarang", stop: "Stop sekarang", tp1: "TP1", since: "Sejak (UTC)",
    decisions: "Signal yang dinilai", taken: "Diambil", left: "Dilepaskan", why: "Sebab", signals: "Signal", notFilled: (n: string) => `${n} daripada yang diambil tidak sampai harga masuk, jadi ia tidak menjadi dagangan.`, unknown: (n: string) => `${n} tidak dapat diikut sehingga tamat dan tidak dikira.`,
    reasons: { LATE: "Dilihat lewat", SMALL_TARGET: "Sasaran terlalu kecil berbanding kos", NO_PRICE: "Tiada harga semasa", MOVED: "Harga sudah melepasi zon masuk atau stop", DAY_LIMIT: "Had rugi harian dicapai", SAME_PAIR: "Sudah ada posisi pada pair itu", FULL: "Semua posisi sudah digunakan" } as Record<Reason, string>,
    curve: "Untung rugi terkumpul", curveNote: "Dagangan yang selesai sahaja, selepas kos.", ended1: (d: string, r: string) => `${d} UTC: ${r}`, split: "Pecahan", group: "Kumpulan", trades: "Dagangan",
    list: "Sejarah", closedTab: "Selesai", leftTab: "Dilepaskan", noClosed: "Tiada dagangan selesai.", noLeft: "Tiada signal yang dilepaskan.", how: "Cara tamat", ended: "Tamat (UTC)", seen: "Dinilai (UTC)", score: "Skor", newest: (n: number, all: string) => `${n} terbaharu daripada ${all}.`,
    note: "Harga masuk ialah harga sebenar ketika keputusan dibuat jika harga sudah berada dalam zon masuk. Jika belum, order menunggu paras masuk. Jika satu candle menyentuh stop loss dan sasaran, stop loss dikira dahulu.",
  },
  en: {
    lost: (a: string, n: string) => `Trader Faez lost ${a} over ${n} simulated trades`, won: (a: string, n: string) => `Trader Faez made ${a} over ${n} simulated trades`, none: "Trader Faez has no ended trades yet",
    intro: "Simulation only, no real orders. This account takes a few signals on time under the limits below. Each decision is written down when the signal is seen and is never worked out again.",
    proof: "Not shown to make money. When the original rules of this account were tested on signals from January 2023 to December 2026, $10,000 became about $6,500 after costs.",
    loading: "Loading…", off: "This account is turned off in Settings. Trades already open are still followed.", start: "No signal has been decided on yet. The account begins after the next scan.",
    stopped: (v: string, d: string) => `The daily loss limit of ${v} is reached. No new trades until ${d} UTC.`,
    balance: "Balance after ended trades", from: (v: string) => `started with ${v}`, floating: "Not closed, at the price now", floatingNote: (a: number, b: number) => `${a} of ${b} have a live price`,
    today: "Today", todayNote: (v: string) => `stops after losing ${v}`, slots: "Positions in use", slotsNote: (o: number, w: number) => `${o} open, ${w} waiting`, wl: "Won / lost", win: "Win rate", pf: "Profit factor", pfNote: "above 1 makes money", costs: "Costs", costsNote: "fees, slippage and funding", average: "Average per trade", averageNote: "1R is the distance to the stop", fall: "Deepest fall", fallNote: "from the highest balance",
    rules: "Rules of the account", rule: (r: Data["rules"]) => [`At most ${r.maxOpen} positions, one for each pair. Waiting orders count.`, `Risk of ${r.riskPct}% of the balance per trade, costs included.`, `Stops for the day after losing ${r.dailyLossPct}%. A day starts at 00:00 UTC, 8 AM in Malaysia.`, `A signal has to be seen within ${r.maxDelayMinutes} minutes of its candle closing.`, r.minTargetCosts > 0 ? `TP1 has to be at least ${r.minTargetCosts} times the cost of the trade away.` : "No smallest target.", "When places are short, the highest score goes first."], change: "Change in Settings",
    running: "Trades now", noRunning: "Nothing open or waiting.", waiting: "waiting for its entry", pair: "Pair", side: "Side", net: "Profit or loss", risk: "Risk", entry: "Entry price", now: "Price now", stop: "Stop now", tp1: "TP1", since: "Since (UTC)",
    decisions: "Signals decided on", taken: "Taken", left: "Left", why: "Reason", signals: "Signals", notFilled: (n: string) => `${n} of those taken never reached their entry, so they are not trades.`, unknown: (n: string) => `${n} could not be followed to the end and are not counted.`,
    reasons: { LATE: "Seen late", SMALL_TARGET: "Target too small against costs", NO_PRICE: "No live price", MOVED: "Price already past the entry zone or the stop", DAY_LIMIT: "Daily loss limit reached", SAME_PAIR: "Already in that pair", FULL: "All positions in use" } as Record<Reason, string>,
    curve: "Running profit and loss", curveNote: "Ended trades only, after costs.", ended1: (d: string, r: string) => `${d} UTC: ${r}`, split: "Results by group", group: "Group", trades: "Trades",
    list: "History", closedTab: "Ended", leftTab: "Left", noClosed: "No ended trades.", noLeft: "No signals were left.", how: "How it ended", ended: "Ended (UTC)", seen: "Decided (UTC)", score: "Score", newest: (n: number, all: string) => `The newest ${n} of ${all}.`,
    note: "The entry is the real price at the decision when price was already in the entry zone. Otherwise the order waits for the entry level. When one candle touches both the stop and a target, the stop counts first.",
  },
} as const;

export function TraderView() {
  const [mode] = useMode();
  const { data, error } = useApi<Data>("/api/performance/trader", 30_000);
  return <Trader data={data} error={error} lang={mode === "PENUH" ? "en" : "ms"} />;
}

export function Trader({ data, error, lang }: { data: Data | null; error: string | null; lang: Lang }) {
  const t = TEXT[lang];
  if (!data) return <div className="page" lang={lang}><h1>Trader Faez</h1><p className={error ? "bear" : "text-muted"}>{error ?? t.loading}</p></div>;
  const s = data.settled;
  const name: Record<string, string> = { ...FRAME, LONG: "Long", SHORT: "Short" };
  const parts = [...data.parts.tf, ...data.parts.direction];
  const tiles: Array<[string, string, string?, string?]> = [
    [t.balance, plain(data.balance), t.from(plain(data.startEquity)), tone(s.net)],
    [t.floating, data.open.priced ? money(data.open.net) : "–", t.floatingNote(data.open.priced, data.open.count), tone(data.open.net)],
    [t.today, money(data.today.net), t.todayNote(plain(data.today.limit)), tone(data.today.net)],
    [t.slots, `${data.open.count + data.open.waiting} / ${data.rules.maxOpen}`, t.slotsNote(data.open.count, data.open.waiting)],
    [t.wl, `${count(s.wins)} / ${count(s.trades - s.wins)}`],
    [t.win, pct(s.winRate, 1)],
    [t.pf, s.profitFactor?.toFixed(2) ?? "–", t.pfNote],
    [t.average, signed(s.averageR, 2, "R"), t.averageNote, tone(s.averageR ?? 0)],
    [t.costs, plain(s.costs, 2), t.costsNote],
    [t.fall, plain(data.deepestFall, 2), t.fallNote],
  ];
  return (
    <div className="page space-y-8" lang={lang}>
      <div>
        <h1>{!s.trades ? t.none : (s.net < 0 ? t.lost : t.won)(plain(Math.abs(s.net), 2), count(s.trades))}</h1>
        <p className="text-muted max-w-[80ch]">{t.intro}</p>
        <p className="max-w-[80ch]">{t.proof}</p>
        {error && <p className="bear">{error}</p>}
        {!data.rules.enabled ? <p className="pending">{t.off}</p> : data.firstAt === null && <p className="pending">{t.start}</p>}
        {data.today.stopped && <p className="pending max-w-[80ch]">{t.stopped(plain(data.today.limit), utc(data.today.resumesAt))}</p>}
      </div>
      <dl className="tiles">
        {tiles.map(([k, v, note, cls]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={cls}>{v}</dd>
            {note && <dd className="note">{note}</dd>}
          </div>
        ))}
      </dl>
      <section className="panel" aria-label={t.running}>
        <h2 className="panel-title">{t.running}</h2>
        {!data.running.length ? <p className="text-muted p-4">{t.noRunning}</p> : (
          <div className="overflow-x-auto" tabIndex={0}>
            <table className="grid-table">
              <thead><tr><th>{t.pair}</th><th>{t.side}</th><th className="num">{t.net}</th><th className="num">{t.risk}</th><th className="num">{t.entry}</th><th className="num">{t.now}</th><th className="num">{t.stop}</th><th className="num">{t.tp1}</th><th>{t.since}</th></tr></thead>
              <tbody>
                {data.running.map((r) => (
                  <tr key={r.id}>
                    <td><Pair {...r} /></td>
                    <td><Side d={r.direction} /></td>
                    <td className={`num ${tone(r.net ?? 0)}`}>{r.waiting ? <span className="text-muted">{t.waiting}</span> : money(r.net)}</td>
                    <td className="num">{plain(r.riskUsd, 2)}</td>
                    <td className="num">{price(r.entry)}</td>
                    <td className="num">{price(r.price)}</td>
                    <td className="num">{price(r.stop)}</td>
                    <td className="num">{price(r.tp1)}</td>
                    <td>{utc(r.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <div className="grid gap-8 lg:grid-cols-2">
        <section className="panel p-4 space-y-3" aria-label={t.rules}>
          <h2>{t.rules}</h2>
          <ul className="list-disc pl-5 space-y-1">{t.rule(data.rules).map((x) => <li key={x}>{x}</li>)}</ul>
          <a className="btn" href="/settings">{t.change}</a>
        </section>
        <section className="panel" aria-label={t.decisions}>
          <h2 className="panel-title">{t.decisions}</h2>
          <table className="grid-table">
            <thead><tr><th>{t.why}</th><th className="num">{t.signals}</th></tr></thead>
            <tbody>
              <tr><td className="font-semibold">{t.taken}</td><td className="num">{count(data.decided.taken)}</td></tr>
              {data.decided.reasons.map((r) => <tr key={r.key}><td>{t.reasons[r.key]}</td><td className="num">{count(r.n)}</td></tr>)}
            </tbody>
          </table>
          {(data.decided.notFilled > 0 || data.decided.unknown > 0) && <p className="text-note text-muted p-4">{data.decided.notFilled > 0 && t.notFilled(count(data.decided.notFilled))} {data.decided.unknown > 0 && t.unknown(count(data.decided.unknown))}</p>}
        </section>
      </div>
      {data.curve.length > 1 && (
        <section className="panel p-4">
          <h2>{t.curve}</h2>
          <p className="text-muted mb-2">{t.curveNote}</p>
          <EquityCurve label={`${t.curve}: ${money(s.net)}`} show={(v, d) => money(v, d)} trades={data.curve.map((c) => ({ entryMs: c.at, exitMs: c.at, r: c.net, symbol: "", direction: "LONG" as const, note: t.ended1(utc(c.at), money(c.net)) }))} />
        </section>
      )}
      {parts.length > 0 && (
        <section className="panel" aria-label={t.split}>
          <h2 className="panel-title">{t.split}</h2>
          <table className="grid-table">
            <thead><tr><th>{t.group}</th><th className="num">{t.trades}</th><th className="num">{t.win}</th><th className="num">{t.net}</th></tr></thead>
            <tbody>{parts.map((p) => <tr key={p.key}><td className="font-semibold">{name[p.key] ?? p.key}</td><td className="num">{count(p.trades)}</td><td className="num">{pct(p.trades ? p.wins / p.trades : null)}</td><td className={`num ${tone(p.net)}`}>{money(p.net)}</td></tr>)}</tbody>
          </table>
        </section>
      )}
      <History data={data} lang={lang} />
      <p className="text-note text-muted max-w-[100ch]">{t.note}</p>
    </div>
  );
}

const Pair = ({ symbol, tf }: { symbol: string; tf: string }) => <><span className="font-semibold">{symbol.replace("USDT", "")}</span> <span className="text-muted">{FRAME[tf] ?? tf}</span></>;

function History({ data, lang }: { data: Data; lang: Lang }) {
  const t = TEXT[lang];
  const [left, setLeft] = useState(false);
  const n = left ? data.left.length : data.closedTrades.length;
  return (
    <section className="panel" aria-label={t.list}>
      <div className="flex flex-wrap items-center gap-3 p-4">
        <h2 className="flex-1 basis-40">{t.list}</h2>
        <div className="frames" role="group" aria-label={t.list}>
          <button aria-pressed={!left} onClick={() => setLeft(false)}>{t.closedTab}</button>
          <button aria-pressed={left} onClick={() => setLeft(true)}>{t.leftTab}</button>
        </div>
      </div>
      {!n ? <p className="text-muted px-4 pb-4">{left ? t.noLeft : t.noClosed}</p> : (
        <div className="overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead>{left ? <tr><th>{t.pair}</th><th>{t.side}</th><th>{t.why}</th><th className="num">{t.score}</th><th>{t.seen}</th></tr> : <tr><th>{t.pair}</th><th>{t.side}</th><th className="num">{t.net}</th><th className="num">{t.entry}</th><th>{t.how}</th><th>{t.ended}</th></tr>}</thead>
            <tbody>
              {left
                ? data.left.map((r) => <tr key={r.id}><td><Pair {...r} /></td><td><Side d={r.direction} /></td><td>{t.reasons[r.reason as Reason] ?? r.reason}</td><td className="num">{r.score}</td><td>{utc(r.at)}</td></tr>)
                : data.closedTrades.map((r) => <tr key={r.id}><td><Pair {...r} /></td><td><Side d={r.direction} /></td><td className={`num ${tone(r.net)}`}>{money(r.net)}</td><td className="num">{price(r.fill)}</td><td>{OUTCOME[lang][r.status] ?? r.status}</td><td>{utc(r.closedAt)}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
      {n > 0 && <p className="text-note text-muted p-4">{t.newest(n, count(left ? data.decided.skipped : data.settled.trades))}</p>}
    </section>
  );
}
