"use client";

/** Every graded signal as it was written down. Opening one shows what was known when it was given; none of that changes later. */
import { Fragment, useEffect, useState } from "react";
import type { SignalRecord, SignalRecords } from "@/lib/engine/signalRecords";
import type { Json } from "@/lib/useApi";
import { STRATEGY } from "./Opportunities";
import { price, Side, signed, tone, utc, words } from "./ui";

type Row = Json<SignalRecord>;
const FRAME: Record<string, string> = { "15m": "M15", "1h": "H1", "4h": "H4" };
const STAGE: Record<string, string> = { TP_HIT: "bull", SL_HIT: "bear", ACTIVE: "bull", PENDING_ENTRY: "pending", UNRESOLVED: "pending" };
const SHOW = [["all", "All"], ["open", "Open"], ["won", "Won"], ["lost", "Lost"], ["unfilled", "Never entered"]] as const;
const stage = (s: string) => words(s).replace(/^(Tp|Sl)\b/, (x) => x.toUpperCase());

export function SignalRecordsView() {
  const [tf, setTf] = useState(""), [show, setShow] = useState("all"), [symbol, setSymbol] = useState("");
  const [data, setData] = useState<{ rows: Row[]; next: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (before: string | null, signal?: AbortSignal) => {
    const res = await fetch(`/api/records?${new URLSearchParams({ tf, show, symbol, ...(before ? { before } : {}) })}`, { cache: "no-store", signal });
    if (!res.ok) throw new Error(`The server answered ${res.status}`);
    return (await res.json()) as Json<SignalRecords>;
  };
  useEffect(() => {
    const stop = new AbortController();
    // Typing a name should not ask once for every letter.
    const wait = setTimeout(() => {
      load(null, stop.signal).then((d) => { setData(d); setError(null); }, (e: Error) => { if (e.name !== "AbortError") setError(e.message); });
    }, symbol ? 300 : 0);
    return () => { clearTimeout(wait); stop.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tf, show, symbol]);
  const more = async () => {
    if (!data?.next) return;
    setBusy(true);
    try { const d = await load(data.next); setData({ rows: [...data.rows, ...d.rows], next: d.next }); setError(null); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return (
    <section className="space-y-3" aria-label="All graded signals">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 basis-60">All graded signals</h2>
        <input aria-label="Find a pair" placeholder="Pair" className="w-28" value={symbol} onChange={(e) => setSymbol(e.target.value)} />
        <select aria-label="Timeframe of graded signals" value={tf} onChange={(e) => setTf(e.target.value)}>
          <option value="">All timeframes</option>
          {Object.entries(FRAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Which graded signals" value={show} onChange={(e) => setShow(e.target.value)}>
          {SHOW.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <p className="text-muted max-w-[90ch]">What was known when a signal was given is written once. When it ends, the result is added and never changed again.</p>
      {error && <p className="bear">{error}</p>}
      {!data && !error && <p className="text-muted">Loading…</p>}
      {data && data.rows.length === 0 && <p className="text-muted">No signal matches.</p>}
      {data && data.rows.length > 0 && (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead><tr><th>Candle closed (UTC)</th><th>Pair</th><th>Side</th><th>Strategy</th><th className="num">Score</th><th>Stage</th><th className="num">Entry</th><th className="num">Stop</th><th className="num">Result</th><th /></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <Fragment key={r.id}>
                  <tr className="clickable" data-open={open === r.id || undefined} onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <td>{utc(r.candleClosedAt)}</td>
                    <td><span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{FRAME[r.tf] ?? r.tf}</span></td>
                    <td><Side d={r.direction} /></td>
                    <td>{STRATEGY.en[r.strategy as keyof typeof STRATEGY.en] ?? words(r.strategy)}</td>
                    <td className="num">{r.score} {r.grade}</td>
                    <td><span className={`badge badge-${STAGE[r.stage] ?? "neutral"}`}>{stage(r.stage)}</span></td>
                    <td className="num">{price(r.entry)}</td><td className="num">{price(r.stop)}</td>
                    <td className={`num ${tone(r.r)}`}>{signed(r.r, 2, "R")}</td>
                    <td className="num"><button className="link" aria-expanded={open === r.id}>{open === r.id ? "Close" : "Details"}</button></td>
                  </tr>
                  {open === r.id && <tr><td colSpan={10} className="wrap"><Detail r={r} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.next && <button className="btn" disabled={busy} onClick={() => void more()}>{busy ? "Loading…" : "Older signals"}</button>}
    </section>
  );
}

function Detail({ r }: { r: Row }) {
  const facts: Array<[string, string]> = [
    ["ID", r.id], ["Exchange", words(r.exchange)], ["Rules", `${r.strategyLabel}, ${r.rules}${r.configId ? `, ${r.configId}` : ""}`], ["Market", r.regime ? words(r.regime) : "Not recorded"],
    ["Entry", `${price(r.zone[0])} to ${price(r.zone[1])}`], ["Targets", `${r.targets.map(price).join(", ")}${r.trails ? "; after the first the stop follows the price" : ""}`], ["Reward to risk", `${r.rr?.toFixed(1) ?? "–"}${r.netRr !== null ? `, ${r.netRr.toFixed(1)} after costs` : ""}`], ["Costs taken off", `${r.costPct.toFixed(2)}% of the entry`],
    ["Expires", `${utc(r.expiresAt)} without an entry`], ["Invalid when", "the stop trades first, or the structure turns before the entry"], ["Written down", `${utc(r.recordedAt)}${r.late ? ", more than a candle late" : ""}`], ["Read up to", utc(r.evaluatedTo)],
    ["How it stands", words(r.status)], ["Entered", r.filledAt ? `${price(r.fill)} at ${utc(r.filledAt)}` : "–"], ["Left", r.endedAt && r.exit !== null ? `${price(r.exit)} at ${utc(r.endedAt)}` : r.endedAt ? utc(r.endedAt) : "–"], ["Best and worst", r.filledAt ? `${signed(r.best, 2, "R")}, ${signed(r.worst, 2, "R")}` : "–"],
  ];
  return (
    <div className="space-y-3 py-2 max-w-[110ch]">
      <dl className="grid sm:grid-cols-2 xl:grid-cols-4 gap-x-6 gap-y-2">{facts.map(([k, v]) => <div key={k}><dt className="text-note text-muted">{k}</dt><dd className="break-words">{v}</dd></div>)}</dl>
      <p>For: {r.supports.join(", ") || "nothing recorded"}. Against: {r.against.join(", ") || "nothing recorded"}.{r.missing.length > 0 && ` Not known: ${r.missing.join(", ")}.`}{r.conditions.length > 0 && ` State: ${r.conditions.map(words).join(", ")}.`}</p>
      {r.readings && <p className="text-note text-muted">Indicators at that candle: close {price(r.readings.close)}, EMA 20/50/200 {r.readings.ema.map(price).join(" / ")}, RSI {r.readings.rsi?.toFixed(1) ?? "–"}, MACD histogram {r.readings.macd[1] ?? "–"}, ATR {price(r.readings.atr)}, volume {r.readings.volume?.toFixed(2) ?? "–"} times its usual.</p>}
      {r.ambiguous && <p className="pending text-note">One candle touched both the stop and a target. The stop was counted first, because the order inside a candle is not known.</p>}
    </div>
  );
}
