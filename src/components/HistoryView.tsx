"use client";

/** Every signal the live scanner has published, and how it ended. */
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { SignalRecordsView } from "./SignalRecordsView";
import { BtcBadge, price, Side, signed, StatusBadge, tone, utc } from "./ui";

const SignalDetail = dynamic(() => import("./SignalDetail").then((m) => m.SignalDetail), { ssr: false });

type Row = {
  signalId: string;
  symbol: string;
  timeframe: string;
  direction: string;
  score: number;
  entryStatus: string;
  btcAlignment: string | null;
  detectedAt: string;
  triggerPrice: number;
  stopLoss: number;
  realizedR: number | null;
  exitAt: string | null;
};
type Bucket = { rating: string; totalSignals: number; active: number; wins: number; losses: number; winRate: number | null; confidenceInterval: [number, number] | null; avgR: number | null; totalR: number };
type BtcGroup = Pick<Bucket, "totalSignals" | "wins" | "losses" | "winRate" | "confidenceInterval" | "avgR"> & { btc: string; smallSample: boolean };
type Response = { performance: { buckets: Bucket[]; byBtc: BtcGroup[] }; history: { rows: Row[] }; method: string };

export function HistoryView() {
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [tf, setTf] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ history: "1", ...(outcome && { outcome }), ...(tf && { tf }) });
    fetch(`/api/analytics?${q}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Response>) : Promise.reject()))
      .then((j) => {
        if (alive) {
          setData(j);
          setError(false);
        }
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [outcome, tf]);

  if (selected) {
    return (
      <div className="page">
        <SignalDetail signalId={selected} onBack={() => setSelected(null)} backLabel="Back to history" />
      </div>
    );
  }
  const buckets = data?.performance.buckets.filter((b) => b.totalSignals > 0) ?? [];
  const btc = (["WITH", "AGAINST"] as const).flatMap((k) => data?.performance.byBtc.find((b) => b.btc === k) ?? []);
  return (
    <div className="page space-y-8">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 basis-80">
          <h1>Signal history</h1>
          <p className="text-muted max-w-[70ch]">Results are paper results: this app never places orders. The filters here and the CSV are for the confirmed signals of the strict strategy, further down.</p>
        </div>
        <a className="btn" href="/api/backup?format=csv" download>
          Download CSV
        </a>
        <select aria-label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="">Open and closed</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
        </select>
        <select aria-label="Timeframe" value={tf} onChange={(e) => setTf(e.target.value)}>
          <option value="">All timeframes</option>
          <option value="15m">15m</option>
          <option value="1h">1h</option>
          <option value="4h">4h</option>
        </select>
      </div>
      <SignalRecordsView />
      {error && <p className="bear">History could not be loaded. Check that the server and database are running.</p>}
      {!data && !error && <p className="text-muted">Loading…</p>}
      {buckets.length > 0 && (
        <section>
          <h2 className="mb-2">Results by rating</h2>
          <div className="panel overflow-x-auto" tabIndex={0}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Rating</th>
                  <th className="num">Signals</th>
                  <th className="num">Open</th>
                  <th className="num">Wins</th>
                  <th className="num">Losses</th>
                  <th className="num">Reached TP1</th>
                  <th className="num">Average</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((b) => (
                  <tr key={b.rating}>
                    <td>{b.rating === "NONE" ? "Unrated" : b.rating}</td>
                    <td className="num">{b.totalSignals}</td>
                    <td className="num">{b.active}</td>
                    <td className="num">{b.wins}</td>
                    <td className="num">{b.losses}</td>
                    <td className="num">
                      {b.winRate === null ? "–" : `${b.winRate.toFixed(0)}%`}
                      {b.confidenceInterval && (
                        <span className="text-muted">
                          {" "}
                          (likely {b.confidenceInterval[0].toFixed(0)} to {b.confidenceInterval[1].toFixed(0)}%)
                        </span>
                      )}
                    </td>
                    <td className={`num ${tone(b.avgR)}`}>{signed(b.avgR, 2, "R")}</td>
                    <td className={`num ${tone(b.totalR)}`}>{b.avgR === null ? "–" : signed(b.totalR, 2, "R")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-muted mt-2 max-w-[80ch]">A win reached TP1 before the stop. Signals that never filled count as neither.</p>
        </section>
      )}
      {btc.length > 0 && (
        <section>
          <h2 className="mb-2">With or against Bitcoin</h2>
          <div className="panel overflow-x-auto" tabIndex={0}>
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th className="num">Signals</th>
                  <th className="num">Wins</th>
                  <th className="num">Losses</th>
                  <th className="num">Reached TP1</th>
                  <th className="num">Average</th>
                </tr>
              </thead>
              <tbody>
                {btc.map((b) => (
                  <tr key={b.btc}>
                    <td>
                      <BtcBadge v={b.btc} />
                    </td>
                    <td className="num">{b.totalSignals}</td>
                    <td className="num">{b.wins}</td>
                    <td className="num">{b.losses}</td>
                    <td className="num">
                      {b.winRate === null ? "–" : `${b.winRate.toFixed(0)}%`}
                      {b.confidenceInterval && (
                        <span className="text-muted">
                          {" "}
                          (likely {b.confidenceInterval[0].toFixed(0)} to {b.confidenceInterval[1].toFixed(0)}%)
                        </span>
                      )}
                    </td>
                    <td className={`num ${tone(b.avgR)}`}>{signed(b.avgR, 2, "R")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-muted mt-2 max-w-[80ch]">
            The label compares each signal with the side of EMA200 Bitcoin closed on, on the same timeframe. It does not block signals or change their score.
            {btc.some((b) => b.smallSample) && " There are too few finished trades to tell the two groups apart yet: wait for at least 30 in each."}
          </p>
        </section>
      )}
      {data && (
        <section>
          <h2 className="mb-2">Confirmed signals of the strict strategy</h2>
          {data.history.rows.length === 0 ? (
            <p className="text-muted">Nothing here yet. Signals appear as soon as the scanner publishes one.</p>
          ) : (
            <div className="panel overflow-x-auto" tabIndex={0}>
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>Published (UTC)</th>
                    <th>Pair</th>
                    <th>Side</th>
                    <th>Bitcoin</th>
                    <th>Outcome</th>
                    <th className="num">Entry</th>
                    <th className="num">Stop</th>
                    <th className="num">Score</th>
                    <th className="num">Result</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.history.rows.map((r) => (
                    <tr key={r.signalId} className="clickable" onClick={() => setSelected(r.signalId)}>
                      <td>{utc(r.detectedAt)}</td>
                      <td>
                        <span className="font-semibold">{r.symbol.replace("USDT", "")}</span> <span className="text-muted">{r.timeframe}</span>
                      </td>
                      <td>
                        <Side d={r.direction} />
                      </td>
                      <td>{r.btcAlignment ? <BtcBadge v={r.btcAlignment} /> : <span className="text-muted">–</span>}</td>
                      <td>
                        <StatusBadge status={r.entryStatus} />
                      </td>
                      <td className="num">{price(r.triggerPrice)}</td>
                      <td className="num">{price(r.stopLoss)}</td>
                      <td className="num">{r.score}</td>
                      <td className={`num ${tone(r.realizedR)}`}>{signed(r.realizedR, 2, "R")}</td>
                      <td className="num">
                        <button className="link">Open chart</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
