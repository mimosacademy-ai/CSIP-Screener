"use client";

/** Signals and judged setups, best first. Sorting and filters never change what is actionable. */
import { useMemo, useState } from "react";
import { EXCHANGES } from "@/lib/config";
import type { RankedRow } from "@/lib/queries";
import { exchangeName } from "@/lib/stream/status";
import { useApi } from "@/lib/useApi";
import { ago, LivePrice, price, Side, signed, tone, Validity, words } from "./ui";

type Key = "rank" | "symbol" | "direction" | "rating" | "score" | "netRr" | "ageMs";
const RATINGS = ["A+", "A", "B", "NONE"];
const STATUS = [
  ["OPEN", "Open signals"],
  ["REVIEW", "Under review"],
  ["REJECTED", "Rejected"],
  ["ENDED", "Ended"],
  ["ALL", "Everything"],
] as const;
const EMPTY: Record<string, string> = {
  OPEN: "No open signal. One is published only when every condition is met on a closed candle and the panel and the risk manager agree.",
  REVIEW: "The panel is not looking at any setup right now.",
  REJECTED: "No setup has been rejected yet.",
  ENDED: "No signal has ended yet.",
  ALL: "No setup has been found yet.",
};
const VALIDITIES = ["VALID TO ENTER", "WAITING FOR ENTRY", "ACTIVE", "NO LIVE DATA", "ENTRY MISSED", "EXPIRED", "INVALIDATED", "CANCELLED", "CLOSED"];

const value = (r: RankedRow, k: Key): number | string => (k === "rating" ? RATINGS.indexOf(r.rating) : k === "rank" ? (r.rank ?? 1e9) : (r[k] ?? -1e9));

export function RankedSignals({ onOpen }: { onOpen: (r: { signalId: string; published: boolean }) => void }) {
  const [f, setF] = useState({ status: "OPEN", direction: "", rating: "", tf: "", exchange: "", validity: "" });
  const [sort, setSort] = useState<{ key: Key; down: boolean } | null>(null);
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
  const { data, error } = useApi<{ rows: RankedRow[] }>(`/api/ranked?${query}`, 15_000);
  const rows = useMemo(() => {
    const list = [...(data?.rows ?? [])];
    if (sort) list.sort((a, b) => { const [x, y] = [value(a, sort.key), value(b, sort.key)]; return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1); });
    return list;
  }, [data, sort]);
  const filtered = Boolean(f.direction || f.rating || f.tf || f.exchange || f.validity);

  const head = (key: Key, label: string, right = false) => (
    <th className={right ? "num" : undefined} aria-sort={sort?.key === key ? (sort.down ? "descending" : "ascending") : undefined}>
      <button className="sort" onClick={() => setSort((s) => (s?.key !== key ? { key, down: key === "score" || key === "netRr" } : s.down === (key === "score" || key === "netRr") ? { key, down: !s.down } : null))}>
        {label}
        <span aria-hidden>{sort?.key === key ? (sort.down ? "▾" : "▴") : ""}</span>
      </button>
    </th>
  );
  const pick = (key: keyof typeof f, label: string, options: Array<readonly [string, string]>) => (
    <select aria-label={label} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  );

  return (
    <section>
      <div className="flex flex-wrap items-end gap-2 mb-2">
        <div className="flex-1 basis-72">
          <h2>Signal record</h2>
          <p className="text-muted">Every signal and judged setup, by status. Judged and ended ones go back 300 entries.</p>
        </div>
        <div className="filters">
          {pick("status", "Status", [...STATUS])}
          {pick("direction", "Side", [["", "Long and short"], ["LONG", "Long"], ["SHORT", "Short"]])}
          {pick("rating", "Rating", [["", "All ratings"], ["A+", "A+"], ["A", "A"], ["B", "B"], ["NONE", "Below B"]])}
          {pick("tf", "Timeframe", [["", "All timeframes"], ["15m", "15m"], ["1h", "1h"], ["4h", "4h"]])}
          {pick("exchange", "Exchange", [["", "All exchanges"], ...EXCHANGES.map((id) => [id, exchangeName(id)] as [string, string])])}
          {pick("validity", "Validity", [["", "Any validity"], ...VALIDITIES.map((v) => [v, words(v)] as const)])}
        </div>
      </div>
      {!data ? (
        <p className="text-muted">{error ?? "Loading…"}</p>
      ) : rows.length === 0 ? (
        <p className="text-muted max-w-[80ch]">{filtered ? "No signal matches these filters." : EMPTY[f.status]}</p>
      ) : (
        <div className="panel overflow-x-auto" tabIndex={0}>
          <table className="grid-table screener">
            <thead>
              <tr>
                {head("symbol", "Pair")}
                {head("rank", "Rank", true)}
                {head("direction", "Side")}
                {head("rating", "Rating")}
                {head("score", "Score", true)}
                <th>Validity</th>
                <th className="num">Price</th>
                <th className="num">Entry</th>
                <th className="num">Stop</th>
                <th className="num">Targets</th>
                {head("netRr", "Reward", true)}
                <th className="num">Result</th>
                <th>Panel</th>
                {head("ageMs", "Age", true)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.signalId} className="clickable" onClick={() => onOpen(r)}>
                  <td title={`${words(r.exchange)} USDT perpetual`}>
                    <button className="text-left" onClick={(e) => { e.stopPropagation(); onOpen(r); }}>
                      <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.timeframe}</span>
                    </button>
                  </td>
                  <td className="num">{r.rank ?? "–"}</td>
                  <td>
                    <Side d={r.direction} />
                  </td>
                  <td>{r.rating === "NONE" ? <span className="text-muted">Below B</span> : <span className="font-semibold">{r.rating}</span>}</td>
                  <td className="num">{r.score}</td>
                  <td>{r.validity ? <Validity v={r.validity} title={r.reason} /> : <span className="text-muted" title={r.reason}>{words(r.decision ?? r.state)}</span>}</td>
                  <td className="num">
                    <LivePrice symbol={r.symbol} fallback={r.price} exchange={r.exchange} />
                  </td>
                  <td className="num">{r.fill !== null ? `Filled ${price(r.fill)}` : r.zoneLow !== null ? `${price(r.zoneLow)} to ${price(r.zoneHigh)}` : price(r.entry)}</td>
                  <td className="num">{price(r.stop)}</td>
                  <td className="num">{r.trail ? `${price(r.tp1)}, then trails` : `${price(r.tp1)}, ${price(r.tp2)}, ${price(r.tp3)}`}</td>
                  <td className="num">{r.netRr === null ? "–" : `${r.netRr.toFixed(2)}R`}</td>
                  <td className={`num ${tone(r.resultR ?? r.openR)}`}>{r.resultR !== null ? signed(r.resultR, 2, "R") : r.fill !== null ? signed(r.openR, 2, "R") : "–"}</td>
                  <td title={r.consensus ? `For: ${r.consensus.for.map(words).join(", ") || "none"}\nAgainst: ${r.consensus.against.map(words).join(", ") || "none"}\nNeutral: ${r.consensus.neutral.map(words).join(", ") || "none"}` : undefined}>
                    {r.consensus ? `${r.consensus.for.length} for, ${r.consensus.against.length} against` : <span className="text-muted">No record</span>}
                  </td>
                  <td className="num text-muted">{ago(r.ageMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-note text-muted mt-2">The score measures how complete a setup is. Neither the score nor agreement between agents is a chance of winning. The strategy lost money in its test, so use these signals for practice only.</p>
    </section>
  );
}
