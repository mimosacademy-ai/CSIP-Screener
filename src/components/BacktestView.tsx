"use client";

/** Replays the live strategy over stored candles and shows where setups drop out. */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BacktestMetrics, BacktestRow } from "@/lib/types";
import type { ReplayTrade } from "@/lib/engine/replay";
import { BacktestStats } from "./BacktestStats";
import { ChancePanel } from "./ChancePanel";
import { EquityCurve } from "./EquityCurve";
import { price, Side, signed, StatusBadge, tone, utc } from "./ui";

type Job = { id: number; status: string; total: number; progress: number; errorMessage: string | null };
type Response = { tf: string; days: number; preset: string; combined: BacktestMetrics | null; rows: BacktestRow[]; jobs: Job[] };

export function BacktestView() {
  const [tf, setTf] = useState("1h");
  const [days, setDays] = useState(90);
  const [pairs, setPairs] = useState(20);
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/backtest?tf=${tf}&days=${days}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setData((await res.json()) as Response);
    } catch {
      setError("Results could not be loaded. Check that the server is running.");
    }
  }, [tf, days]);

  const running = data?.jobs.find((j) => j.status === "RUNNING") ?? null;
  const isRunning = running !== null;
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = isRunning ? setInterval(() => void load(), 2_000) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load, isRunning]);

  const run = async () => {
    setStarting(true);
    setError(null);
    const res = await fetch("/api/backtest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limit: pairs, periodDays: days, entryTf: tf }),
    });
    if (!res.ok) setError(((await res.json()) as { error?: string }).error ?? "The backtest did not start.");
    await load();
    setStarting(false);
  };

  const m = data?.combined ?? null;
  const tested = data?.rows.filter((r) => r.sufficientData) ?? [];
  const trades = useMemo(() => (data?.rows ?? []).flatMap((r) => r.trades ?? []).sort((a, b) => b.exitMs - a.exitMs), [data]);

  return (
    <div className="page space-y-8">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="flex-1 basis-80">
          <h1>Backtest</h1>
          <p className="text-muted max-w-[70ch]">
            Replays the same rules the live scanner uses, one closed candle at a time, on real exchange candles. 1R is the amount risked per trade.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Timeframe" value={tf} onChange={(e) => setTf(e.target.value)}>
            <option value="15m">15m</option>
            <option value="1h">1h</option>
            <option value="4h">4h</option>
          </select>
          <select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[30, 90, 180, 365].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
          <select aria-label="Pairs" value={pairs} onChange={(e) => setPairs(Number(e.target.value))}>
            {[10, 20, 40, 60].map((n) => (
              <option key={n} value={n}>
                Top {n} pairs
              </option>
            ))}
          </select>
          <button className="btn btn-primary" onClick={() => void run()} disabled={starting || isRunning}>
            {isRunning ? `Testing ${running.progress} of ${running.total} pairs` : "Run backtest"}
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="bear">
          {error}
        </p>
      )}

      {!data ? (
        <p className="text-muted">Loading…</p>
      ) : !m ? (
        <p className="text-muted">
          No result for {tf} over {days} days yet. Run the backtest to get one; 20 pairs take under a minute.
        </p>
      ) : (
        <>
          <section className="panel min-w-0 p-4 sm:p-5">
            <h2 className="mb-4">
              {tested.length} pairs on {data.tf}, {data.days} days, {data.preset} preset
            </h2>
            <BacktestStats m={m} />
          </section>

          {m.closedTrades > 0 && (
            <section className="panel min-w-0 p-4 sm:p-5">
              <h2>Compared with chance</h2>
              <p className="text-muted mb-4 max-w-[80ch]">
                The same setups, with the same direction, stop size and costs, moved together to other times in the period.
              </p>
              <ChancePanel m={m} />
            </section>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
            {m.closedTrades > 0 && (
              <section className="panel min-w-0 p-4 sm:p-5">
                <h2>Running total</h2>
                <p className="text-muted mb-2">Every trade risks the same amount, no compounding.</p>
                <EquityCurve trades={trades} />
              </section>
            )}
            <section className="panel min-w-0 p-4 sm:p-5">
              <h2>Where setups drop out</h2>
              <p className="text-muted mb-4">Each step keeps only the SMC signals that also meet the next condition.</p>
              <Funnel steps={m.funnel} />
            </section>
          </div>

          <section>
            <h2 className="mb-2">By pair</h2>
            <PairTable rows={tested} />
          </section>

          <section>
            <h2 className="mb-2">Trades</h2>
            <TradeTable trades={trades} />
          </section>

          <details className="text-muted">
            <summary className="cursor-pointer text-[var(--text)]">How the replay fills and closes trades</summary>
            <ul className="mt-2 space-y-1 list-disc pl-5 max-w-[80ch]">
              {m.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}

function Funnel({ steps }: { steps: BacktestMetrics["funnel"] }) {
  const top = steps[0]?.count || 1;
  return (
    <ol className="space-y-3">
      {steps.map((s) => (
        <li key={s.name} title={`${((s.count / top) * 100).toFixed(1)}% of SMC signals`}>
          <div className="mb-1">{s.name}</div>
          <div className="flex items-center gap-2">
            <span className="h-4 rounded-r-[4px] bg-[var(--accent)]" style={{ width: `${(s.count / top) * 82}%`, minWidth: s.count ? 3 : 0 }} />
            <span className="num">{s.count.toLocaleString("en-US")}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

function PairTable({ rows }: { rows: BacktestRow[] }) {
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <table className="grid-table">
        <thead>
          <tr>
            <th>Pair</th>
            <th className="num">Trades</th>
            <th className="num">Reached TP1</th>
            <th className="num">Average</th>
            <th className="num">Total</th>
            <th className="num">Deepest drawdown</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.symbol}>
              <td className="font-semibold">{r.symbol.replace("USDT", "")}</td>
              <td className="num">{r.metrics.closedTrades}</td>
              <td className="num">{r.metrics.closedTrades && r.metrics.winRateTp1 !== null ? `${r.metrics.wins} of ${r.metrics.wins + r.metrics.losses}` : "–"}</td>
              <td className={`num ${tone(r.metrics.avgR)}`}>{r.metrics.closedTrades ? signed(r.metrics.avgR, 2, "R") : "–"}</td>
              <td className={`num ${tone(r.metrics.totalR)}`}>{r.metrics.closedTrades ? signed(r.metrics.totalR, 2, "R") : "–"}</td>
              <td className="num">{r.metrics.closedTrades ? `${r.metrics.maxDrawdownR.toFixed(1)}R` : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TradeTable({ trades }: { trades: ReplayTrade[] }) {
  const [limit, setLimit] = useState(25);
  if (!trades.length) return <p className="text-muted">No trades in this period.</p>;
  return (
    <div className="panel overflow-x-auto" tabIndex={0}>
      <table className="grid-table">
        <thead>
          <tr>
            <th>Entered (UTC)</th>
            <th>Pair</th>
            <th>Side</th>
            <th className="num">Entry</th>
            <th className="num">Stop</th>
            <th className="num">Exit</th>
            <th>Outcome</th>
            <th className="num">Candles held</th>
            <th className="num">Result</th>
          </tr>
        </thead>
        <tbody>
          {trades.slice(0, limit).map((t) => (
            <tr key={`${t.symbol}${t.entryMs}${t.direction}`}>
              <td>{utc(t.entryMs)}</td>
              <td className="font-semibold">{t.symbol.replace("USDT", "")}</td>
              <td>
                <Side d={t.direction} />
              </td>
              <td className="num">{price(t.entry)}</td>
              <td className="num">{price(t.stop)}</td>
              <td className="num">{price(t.exit)}</td>
              <td>
                <StatusBadge status={t.status} />
              </td>
              <td className="num">{t.holdBars}</td>
              <td className={`num ${tone(t.r)}`}>{signed(t.r, 2, "R")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {trades.length > limit && (
        <div className="p-3">
          <button className="btn" onClick={() => setLimit(limit + 100)}>
            Show more ({trades.length - limit} left)
          </button>
        </div>
      )}
    </div>
  );
}
