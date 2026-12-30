"use client";

/** How much of the market is really being watched, and what became of every pair in the last scan. */
import { useEffect, useState } from "react";
import type { CoverageBrief } from "@/lib/coverage";
import { usePrices, useStreamMeta } from "@/lib/stream/priceStore";
import { exchangeName } from "@/lib/stream/status";
import type { Json } from "@/lib/useApi";
import { ago, Figure, utc, words } from "./ui";

type Brief = Json<CoverageBrief>;
const STREAM: Record<string, string> = { STREAMING: "Connected", CONNECTING: "Connecting", RECONNECTING: "Reconnecting", OFF: "Off" };

export function CoveragePanel({ data: d, error, at }: { data: Brief | null; error: string | null; at: number }) {
  const [now, setNow] = useState(0);
  const meta = useStreamMeta();
  const prices = usePrices();
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  if (!d) return <p className="text-muted">{error ? `Market coverage could not be read. ${error}` : "Reading market coverage…"}</p>;
  // Ages are counted from the server's own clock, so a wrong clock on the visitor's side changes nothing.
  const since = now ? Math.max(0, now - at) : 0;
  const age = (t: number | null) => (t === null ? null : d.at - t + since);
  const r = d.report;
  const s = d.stream;
  const newest = Math.max(d.prices.lastMessageAt ?? 0, s.lastMessageAt ?? 0) || null;
  const live = [...prices.values()].filter((p) => !p.stale).length;
  const receiving = s.status === "STREAMING";
  const short = d.current && r !== null && r.monitored < d.target;
  return (
    <section aria-label="Market coverage" className="border-b border-[var(--border)] pb-6">
      <h2 className="mb-3">Market coverage</h2>
      {!d.current && (
        <p role="status" className="pending mb-4 max-w-[80ch]">
          {d.lastScan?.at ? `The last full check of the market was ${ago((d.lastScan.ageMs ?? 0) + since)} ago, so its counts are not shown as current. A new check ${d.scanning ? "is running" : "starts by itself"}.` : "The first check of the market has not finished yet. It takes about three minutes, because the candle history of every pair is read once."}
        </p>
      )}
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-8 gap-y-5">
        <Figure k="Target" v={`${d.target} pairs`} note="USDT perpetuals, most traded first" />
        <Figure k="Discovered" v={r ? String(r.eligible) : "–"} note={r ? `qualify, of ${r.discovered} listed contracts` : "waiting for a check"} />
        <Figure k="Subscribed" v={`${s.subscribed} of ${s.wanted}`} note="candle streams" cls={s.subscribed < s.wanted ? "pending" : ""} />
        <Figure k="Monitored now" v={`${s.receiving} of ${s.wanted}`} note={s.silent.length ? `silent: ${s.silent.slice(0, 5).map((x) => x.replace("USDT", "")).join(", ")}${s.silent.length > 5 ? ` and ${s.silent.length - 5} more` : ""}` : "candles received in time"} cls={s.receiving < s.wanted ? "pending" : ""} />
        <Figure k="Analysed" v={r && d.current ? `${r.analysed} of ${r.charts}` : "–"} note={r && d.current ? `charts, ${r.fresh} on their newest closed candle` : "no current check"} cls={r && r.errors + r.outdated > 0 ? "pending" : ""} />
        <Figure k="Data freshness" v={newest ? `${ago(age(newest))} ago` : "No data"} note={`${meta.provider ? live : d.prices.current} of ${d.prices.followed} prices current`} />
        <Figure k="Last analysis" v={d.lastScan?.at ? `${ago((d.lastScan.ageMs ?? 0) + since)} ago` : "None yet"} note={d.lastScan?.durationMs ? `took ${(d.lastScan.durationMs / 1000).toFixed(1)}s, finished ${utc(d.lastScan.at).slice(11)} UTC` : undefined} />
        <Figure k="WebSocket" v={STREAM[s.status] ?? words(s.status)} note={receiving ? `${s.reconnects} reconnections since start` : (s.lastError ?? "candles are read over REST meanwhile")} cls={receiving ? "" : "pending"} />
        <Figure k="Data provider" v={d.provider.active ? exchangeName(d.provider.active) : "None"} note={d.provider.failover && d.provider.primary ? `backup, ${exchangeName(d.provider.primary)} is not reachable` : words(d.provider.status)} cls={d.provider.failover ? "pending" : ""} />
        <Figure k="Pair list" v={d.listChosenAt ? `${ago(age(d.listChosenAt))} old` : "–"} note="chosen again every 15 minutes" />
      </dl>
      {short && r && (
        <p className="text-muted mt-4">
          Only {r.monitored} pairs qualify now. Left out: {r.excluded.lowTurnover} with too little volume, {r.excluded.nonTradable} not trading, {r.excluded.quoteMismatch} not quoted in USDT, {r.excluded.otherMarket} of a market you switched off, {r.excluded.missingTicker} without a price.
        </p>
      )}
      {r && d.current && <Funnel d={d} r={r} />}
    </section>
  );
}

/** From the exchange's list to a signal, so that few signals can be told apart from a scanner that is not looking. */
function Funnel({ d, r }: { d: Brief; r: NonNullable<Brief["report"]> }) {
  const c = r.candidates;
  const conditions = Object.entries(r.failing).sort((a, b) => b[1] - a[1]);
  const steps: Array<[string, number, string]> = [
    ["Insufficient data", r.insufficient, "Coins too young for the candles the strategy needs"],
    ["Calculation or connection errors", r.errors, "Could not be read in this check; tried again in the next"],
    ["Out of date", r.outdated, "Candles were missing or late, so no conclusion was drawn"],
    ["Charts analysed", r.analysed, "Read completely on closed candles"],
    ["Raw candidates", c.raw, "A fresh SMC signal on either side"],
    ["Every condition met", c.ready, "Only these can become a signal"],
    ["On hold", c.onHold, "Pairs with a wide spread, a very large move or a recent listing"],
    ["Judged by the panel", c.judged, `${c.rejected} rejected, ${c.waiting} asked to wait, ${c.noData} without enough data${c.notJudged ? `, ${c.notJudged} not judged` : ""}`],
    ["Published in this check", c.published, "New confirmed signals"],
    ["Open signals now", d.signals.open, `${d.signals.waiting} waiting for entry, ${d.signals.running} triggered${d.signals.overLimit ? `, ${d.signals.overLimit} beyond the practice account's limits` : ""}`],
    ["Expired in 24 hours", d.signals.expired24h, `${d.signals.invalidated24h} more were invalidated before entry`],
  ];
  return (
    <details className="mt-5">
      <summary className="cursor-pointer link">What happened to every pair in the last check</summary>
      <div className="grid lg:grid-cols-2 gap-6 mt-3">
        <div className="panel overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead>
              <tr>
                <th>Step</th>
                <th className="num">Count</th>
                <th>Meaning</th>
              </tr>
            </thead>
            <tbody>
              {steps.map(([name, n, note]) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td className="num">{n}</td>
                  <td className="text-muted !whitespace-normal">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel overflow-x-auto" tabIndex={0}>
          <table className="grid-table">
            <thead>
              <tr>
                <th>Condition</th>
                <th className="num">Charts that fail it</th>
                <th className="num">Fail only this</th>
              </tr>
            </thead>
            <tbody>
              {conditions.map(([name, n]) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td className="num">{n}</td>
                  <td className="num">{r.onlyFailing[name] ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-note text-muted mt-2">Counted on the side each chart is closest to. One chart can fail several conditions. Signals hidden by your filters are counted above each list.</p>
    </details>
  );
}
