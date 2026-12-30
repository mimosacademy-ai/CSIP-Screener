"use client";

/** Setups that are not signals: those close to one, and pairs where something is going on. Never mixed with confirmed signals. */
import { useMemo, useState } from "react";
import Link from "next/link";
import type { Coverage } from "@/lib/coverage";
import { CHART_CONDITIONS } from "@/lib/engine/setups";
import type { Json } from "@/lib/useApi";
import { LivePrice, price, Side, signed, utc } from "./ui";

type Row = Json<Coverage>["developing"][number];
type Watch = Json<Coverage>["watchlist"][number];
export type SetupData = { developing: Row[]; watchlist: Watch[]; current: boolean };
type Filters = { pair: string; tf: string; side: string; score: string; status: string; age: string };
const NONE: Filters = { pair: "", tf: "", side: "", score: "", status: "", age: "" };
/** Rows drawn at once. The button below each list shows the rest. */
const SHOWN = 20;
const LONG_AGO = 100;

const statusOf = (r: Watch) => (r.hold ? "HOLD" : r.ready ? "READY" : "FORMING");
const coin = (s: string) => s.replace("USDT", "");

export function SetupLists({ data, error, at }: { data: SetupData | null; error: string | null; at: number }) {
  const [f, setF] = useState(NONE);
  const keep = useMemo(() => {
    const oldest = at - Number(f.age || LONG_AGO) * 3_600_000;
    return (r: Watch) =>
      (!f.pair || r.symbol.includes(f.pair.trim().toUpperCase())) && (!f.tf || r.timeframe === f.tf) && (!f.side || r.direction === f.side) && r.score >= Number(f.score) && (!f.status || statusOf(r) === f.status) && (!f.age || (r.candleCloseMs ?? 0) >= oldest);
  }, [f, at]);
  const pick = (key: keyof Filters, label: string, options: Array<readonly [string, string]>) => (
    <select aria-label={label} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  );
  const wait = !data ? (error ? `Setups could not be read. ${error}` : "Loading…") : !data.current ? "Shown after the next check of the market, because the last one is too old." : null;
  return (
    <div className="space-y-12">
      <section aria-label="Developing setups">
        <Head title="Developing setups" total={data?.current ? data.developing.length : null} kept={data?.developing.filter(keep).length ?? 0} text={`Not yet confirmed. At least 5 of ${CHART_CONDITIONS} chart conditions hold on the last closed candle, and something is still missing. Do not enter on these.`}>
          <div className="filters">
            <input aria-label="Find a setup" placeholder="Find a pair" value={f.pair} onChange={(e) => setF({ ...f, pair: e.target.value })} className="w-32" />
            {pick("tf", "Setup timeframe", [["", "All timeframes"], ["15m", "M15"], ["1h", "H1"], ["4h", "H4"]])}
            {pick("side", "Setup direction", [["", "Long and short"], ["LONG", "Long"], ["SHORT", "Short"]])}
            {pick("score", "Setup score", [["", "Any score"], ["50", "50 and above"], ["60", "60 and above"], ["70", "70 and above"]])}
            {pick("status", "Setup status", [["", "Any status"], ["FORMING", "Still forming"], ["READY", "Waiting for approval"], ["HOLD", "Pair on hold"]])}
            {pick("age", "Candle age", [["", "Any age"], ["0.5", "Last 30 minutes"], ["1", "Last hour"], ["4", "Last 4 hours"]])}
          </div>
        </Head>
        {wait ? <p className="text-muted">{wait}</p> : <Developing rows={data!.developing.filter(keep)} any={data!.developing.length > 0} />}
      </section>
      <section aria-label="Market watchlist">
        <Head title="Market watchlist" total={data?.current ? data.watchlist.length : null} kept={data?.watchlist.filter(keep).length ?? 0} text="Something is going on, but too little of a setup is there. The filters above apply here too." />
        {wait ? <p className="text-muted">{wait}</p> : <Watchlist rows={data!.watchlist.filter(keep)} any={data!.watchlist.length > 0} />}
      </section>
    </div>
  );
}

function Head({ title, total, kept, text, children }: { title: string; total: number | null; kept: number; text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3 mb-2">
      <div className="flex-1 basis-72">
        <h2>
          {title}
          {total !== null && <span className="text-muted font-normal"> {total}</span>}
        </h2>
        <p className="text-muted max-w-[80ch]">
          {text}
          {total !== null && kept < total && ` ${total - kept} hidden by the filters.`}
        </p>
      </div>
      {children}
    </div>
  );
}

function More({ left, onMore }: { left: number; onMore: () => void }) {
  return left > 0 ? (
    <div className="p-3">
      <button className="btn" onClick={onMore}>
        Show the other {left}
      </button>
    </div>
  ) : null;
}

const Pair = ({ r }: { r: Watch }) => (
  <Link className="link" href={`/analysis/${r.symbol}`} prefetch={false}>
    <span className="font-semibold">{coin(r.symbol)}</span> <span className="text-muted">{r.timeframe}</span>
  </Link>
);

function Developing({ rows, any }: { rows: Row[]; any: boolean }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className="text-muted">{any ? "No setup matches these filters." : "No setup is close to a signal on the last closed candles."}</p>;
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <table className="grid-table screener">
        <thead>
          <tr>
            <th>Pair</th>
            <th>Possible side</th>
            <th>Status</th>
            <th className="num">Conditions met</th>
            <th className="num">Score</th>
            <th className="num">Price</th>
            <th>Waiting for</th>
            <th>Still missing</th>
            <th>If the candle closed now</th>
            <th className="num">Candle closed</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, all ? undefined : SHOWN).map((r) => (
            <tr key={`${r.symbol}:${r.timeframe}`}>
              <td>
                <Pair r={r} />
              </td>
              <td>
                <Side d={r.direction} />
              </td>
              <td>
                <span className="badge badge-pending" title={r.hold ?? undefined}>
                  Not yet confirmed
                </span>
              </td>
              <td className="num" title={r.met.join(", ")}>
                {r.met.length} of {CHART_CONDITIONS}
              </td>
              <td className="num">{r.score}</td>
              <td className="num">
                <LivePrice symbol={r.symbol} fallback={r.price} />
              </td>
              <td className="!whitespace-normal min-w-[180px]">
                {r.trigger ? (
                  <>
                    <span className="font-semibold">{price(r.trigger.price)}{r.trigger.high ? ` to ${price(r.trigger.high)}` : ""}</span>
                    <span className="block text-note text-muted">{r.trigger.label}</span>
                  </>
                ) : (
                  <span className="text-muted">No single price</span>
                )}
              </td>
              <td className="!whitespace-normal min-w-[320px]">
                <ul>
                  {r.missing.map((m) => (
                    <li key={m.name}>
                      {m.name} <span className="text-note text-muted">{m.reason}</span>
                    </li>
                  ))}
                </ul>
              </td>
              <td className="!whitespace-normal min-w-[150px] text-muted">{r.preview ? `${r.preview.met} of ${r.preview.of} would hold${r.preview.full ? ", a full setup" : ""}. Not final until ${utc(r.preview.closesAt).slice(11)} UTC.` : "–"}</td>
              <td className="num text-muted">{r.candleCloseMs ? `${utc(r.candleCloseMs + 1).slice(11)} UTC` : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && <More left={rows.length - SHOWN} onMore={() => setAll(true)} />}
    </div>
  );
}

function Watchlist({ rows, any }: { rows: Watch[]; any: boolean }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className="text-muted">{any ? "No pair matches these filters." : "Nothing stands out on the last closed candles."}</p>;
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <table className="grid-table screener">
        <thead>
          <tr>
            <th>Pair</th>
            <th>Leaning</th>
            <th className="num">Price</th>
            <th className="num">24 hours</th>
            <th className="num">Conditions met</th>
            <th>Why it is here</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, all ? undefined : SHOWN).map((r) => (
            <tr key={`${r.symbol}:${r.timeframe}`}>
              <td>
                <Pair r={r} />
              </td>
              <td className={r.direction === "LONG" ? "bull" : "bear"}>{r.direction === "LONG" ? "▲ Long" : "▼ Short"}</td>
              <td className="num">
                <LivePrice symbol={r.symbol} fallback={r.price} />
              </td>
              <td className="num">{signed(r.change24h, 1, "%")}</td>
              <td className="num">
                {r.met.length} of {CHART_CONDITIONS}
              </td>
              <td className="!whitespace-normal min-w-[240px] text-muted">
                {r.why}
                {r.hold ? `. On hold: ${r.hold}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && <More left={rows.length - SHOWN} onMore={() => setAll(true)} />}
    </div>
  );
}
