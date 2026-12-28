"use client";

import type { BacktestMetrics } from "@/lib/types";
import { signed, tone } from "./ui";

const MIN_SAMPLE = 30;

/** Headline figures of a replay, always with the sample they rest on. */
export function BacktestStats({ m }: { m: BacktestMetrics }) {
  if (m.closedTrades === 0) return <p className="text-muted">No setup met every condition in this period, so there is nothing to measure.</p>;
  const range = m.winRateRange ? `likely ${m.winRateRange[0].toFixed(0)}% to ${m.winRateRange[1].toFixed(0)}%` : "";
  return (
    <div className="space-y-4">
      {m.closedTrades < MIN_SAMPLE && (
        <p className="pending">Only {m.closedTrades} trades. Under {MIN_SAMPLE} the results are mostly luck, good or bad.</p>
      )}
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-4">
        <Figure k="Average per trade" v={signed(m.avgR, 2, "R")} cls={tone(m.avgR)} note="after fees, slippage and funding" />
        <Figure k="Total" v={signed(m.totalR, 1, "R")} cls={tone(m.totalR)} note={`${m.closedTrades} closed trades`} />
        <Figure k="Reached TP1" v={m.winRateTp1 === null ? "–" : `${m.winRateTp1.toFixed(0)}%`} note={range} />
        <Figure k="Profit factor" v={m.profitFactor === null ? "–" : m.profitFactor.toFixed(2)} note="above 1 makes money" />
        <Figure k="Deepest drawdown" v={`${m.maxDrawdownR.toFixed(1)}R`} note={`${m.maxConsecutiveLosses} losses in a row at worst`} />
        <Figure k="Long" v={signed(m.byDirection.LONG.avgR, 2, "R")} cls={tone(m.byDirection.LONG.avgR)} note={`${m.byDirection.LONG.trades} trades`} />
        <Figure k="Short" v={signed(m.byDirection.SHORT.avgR, 2, "R")} cls={tone(m.byDirection.SHORT.avgR)} note={`${m.byDirection.SHORT.trades} trades`} />
        <Figure k="Most recent 30%" v={signed(m.outOfSample.avgR, 2, "R")} cls={tone(m.outOfSample.avgR)} note={`${m.outOfSample.trades} trades, earlier part ${signed(m.inSample.avgR, 2, "R")}`} />
      </dl>
    </div>
  );
}

function Figure({ k, v, note, cls = "" }: { k: string; v: string; note?: string; cls?: string }) {
  return (
    <div>
      <dt className="text-muted">{k}</dt>
      <dd>
        <span className={`text-[22px] font-semibold ${cls}`} style={{ fontStretch: "88%" }}>
          {v}
        </span>
        {note && <span className="block text-[13px] text-muted">{note}</span>}
      </dd>
    </div>
  );
}
