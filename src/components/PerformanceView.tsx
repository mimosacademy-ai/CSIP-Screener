"use client";

import Link from "next/link";
import type { performance } from "@/lib/queries";
import { type Json, useApi } from "@/lib/useApi";
import { EquityCurve } from "./EquityCurve";
import { Figure, signed, tone, words } from "./ui";

type Performance = Json<Awaited<ReturnType<typeof performance>>>;
const MIN_SAMPLE = 30;
const pct = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(0)}%`);
const minutes = (m: number | null) => (m === null ? "–" : m < 120 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);

export function PerformanceView() {
  const { data, error } = useApi<Performance>("/api/performance", 30_000);
  if (!data) return <div className="page text-muted">{error ?? "Loading…"}</div>;
  const p = data.paper;
  const idle = p.notTraded.filter((x) => x.status === "NOT_FILLED").reduce((a, x) => a + x.n, 0);
  return (
    <div className="page space-y-8">
      <div>
        <h1>{p.trades ? `Paper account ${signed(p.netPnl, 2, " USDT")} over ${p.trades} trade${p.trades === 1 ? "" : "s"}` : "No paper trade has closed yet"}</h1>
        <p className="text-muted max-w-[90ch]">{data.note}</p>
      </div>
      <section className="panel p-4 space-y-4">
        <h2>Paper trading</h2>
        {p.trades > 0 && p.trades < MIN_SAMPLE && <p className="pending">Only {p.trades} closed so far. Under {MIN_SAMPLE} trades the results are mostly luck, good or bad.</p>}
        <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
          <Figure k="Account" v={`${p.equity.toLocaleString("en-US", { maximumFractionDigits: 0 })} USDT`} note={`started at ${p.startEquity.toLocaleString("en-US")}, ${p.open} open or waiting`} />
          <Figure k="Average per trade" v={signed(p.averageR, 2, "R")} cls={tone(p.averageR)} note={`${signed(p.expectancyUsd, 2, " USDT")} after costs`} />
          <Figure k="Win rate" v={pct(p.winRate)} note={p.winRateRange ? `likely ${pct(p.winRateRange[0])} to ${pct(p.winRateRange[1])}` : undefined} />
          <Figure k="Profit factor" v={p.profitFactor === null ? "–" : p.profitFactor.toFixed(2)} note="above 1 makes money" />
          <Figure k="Deepest drawdown" v={`${p.maxDrawdownPct.toFixed(1)}%`} note="of the account at its peak" />
          <Figure k="Average time in a trade" v={minutes(p.averageMinutes)} />
          <Figure k="Costs" v={`${p.costs.toFixed(2)} USDT`} note="fees, slippage and funding" />
          <Figure k="Never filled" v={String(idle)} note="not counted as trades" />
        </dl>
        {data.curve.length > 1 && <EquityCurve trades={data.curve.map((c) => ({ entryMs: Date.parse(c.at), exitMs: Date.parse(c.at), r: c.r, symbol: c.symbol, direction: c.direction as "LONG" | "SHORT" }))} />}
      </section>

      {p.trades > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
          <Breakdown title="By pair" rows={data.byPair} />
          <Breakdown title="By market" rows={data.byRegime} format={words} />
          <Breakdown title="By strategy version" rows={data.byVersion} />
          <Breakdown title="By rating" rows={data.byRating} />
        </div>
      )}

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
        <div className="panel p-4">
          <h2 className="mb-2">Chance of winning by rating</h2>
          {data.calibration.length === 0 && <p className="text-muted">A rating needs 100 closed trades before its win rate is shown as a chance. Until then the score only measures how complete a setup is.</p>}
          <ul className="space-y-1">
            {data.calibration.map((c) => (
              <li key={c.rating}>
                {c.rating}: {c.probability === null ? <span className="text-muted">not enough data, {c.needed} more trades needed</span> : `${pct(c.probability)} of ${c.trades} trades won`}
              </li>
            ))}
          </ul>
        </div>
        <div className="panel p-4 space-y-2">
          <h2>Backtests and live trading</h2>
          <p className="text-muted">
            Backtests replay old candles and are kept apart from the paper account.{" "}
            <Link className="text-[var(--accent)] hover:underline" href="/backtest">
              Open backtests
            </Link>
          </p>
          <p className="text-muted">{data.live.note}</p>
        </div>
      </section>
    </div>
  );
}

function Breakdown({ title, rows, format = (v) => v }: { title: string; rows: Performance["byPair"]; format?: (v: string) => string }) {
  return (
    <div className="panel overflow-x-auto">
      <h2 className="panel-title">{title}</h2>
      <table className="grid-table">
        <thead>
          <tr>
            <th>Group</th>
            <th className="num">Trades</th>
            <th className="num">Win rate</th>
            <th className="num">Average</th>
            <th className="num">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{format(r.key)}</td>
              <td className="num">{r.trades}</td>
              <td className="num">{pct(r.winRate)}</td>
              <td className={`num ${tone(r.averageR)}`}>{signed(r.averageR, 2, "R")}</td>
              <td className={`num ${tone(r.netPnl)}`}>{signed(r.netPnl, 2, " USDT")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
