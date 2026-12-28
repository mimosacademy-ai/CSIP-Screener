"use client";

/** Full pair analysis view (separate from the inline signal detail). */
import { useEffect, useState } from "react";
import Link from "next/link";
import { SignalChart } from "./SignalChart";
import { WaveTrendPanel, OscillatorPanel } from "./OscillatorPanels";
import { useMemo } from "react";
import type { AnalysisResponse } from "@/lib/types";

const num = (v: number | null | undefined, d = 4) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : Math.abs(v) >= 1000 ? v.toFixed(2) : v.toFixed(d);
const fmtPct = (v: number | null | undefined, d = 2) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;

export function AnalysisView({ symbol }: { symbol: string }) {
  const [data, setData] = useState<AnalysisResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tf, setTf] = useState("15m");
  const [btMsg, setBtMsg] = useState<string | null>(null);
  const [btBusy, setBtBusy] = useState(false);

  const load = async (timeframe?: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/analysis/${symbol}${timeframe ? `?tf=${timeframe}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText);
      const j = (await res.json()) as AnalysisResponse;
      setData(j);
      setTf(j.entryTf);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(tf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  const runBt = async () => {
    setBtBusy(true);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ symbols: [symbol] }),
      });
      const j = await res.json();
      setBtMsg(j.errors?.length ? `Completed with errors: ${j.errors.join("; ")}` : `Backtest completed.`);
      await load(tf);
    } catch (err) {
      setBtMsg(`Backtest failed: ${(err as Error).message}`);
    } finally {
      setBtBusy(false);
    }
  };

  if (loading) return <div className="p-6 text-muted">Running multi-timeframe analysis for {symbol}…</div>;
  if (error)
    return (
      <div className="p-6 space-y-3">
        <div className="panel p-4 bear">DATA UNAVAILABLE — {error}</div>
        <Link href="/" className="btn inline-block">
          ← Back to scanner
        </Link>
      </div>
    );
  if (!data) return null;

  const rec = data.decision.recommended ?? data.decision.bestCandidate;
  const levels = rec
    ? {
        direction: rec.direction,
        entry: rec.entryPrice,
        stopLoss: rec.stopLoss,
        tp1: rec.tp1,
        tp2: rec.tp2,
        tp3: rec.tp3,
        invalidation: rec.invalidationLevel,
        trigger: rec.triggerPrice,
      }
    : {};

  return (
    <div className="p-3 space-y-3">
      <div className="panel p-3 flex flex-wrap items-center gap-4">
        <Link href="/" className="btn">
          ← Scanner
        </Link>
        <div>
          <div className="text-lg font-semibold">{data.instrument.symbol}</div>
          <div className="text-[11px] text-muted">
            {data.instrument.exchange} · provider {data.provider} · rank #{data.instrument.rank} · 24h turnover {num(data.instrument.turnover24h, 0)}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-5 text-right text-[11px]">
          <div>
            <div className="text-muted uppercase text-[10px]">Decision</div>
            <div className={data.decision.action === "LONG" ? "bull" : data.decision.action === "SHORT" ? "bear" : "pending"}>
              {data.decision.action} {data.decision.recommendedTf ? `· ${data.decision.recommendedTf.toUpperCase()}` : ""}
            </div>
          </div>
          <div>
            <div className="text-muted uppercase text-[10px]">Score</div>
            <div>
              {data.decision.score} · {data.decision.rating}
            </div>
          </div>
          <div>
            <div className="text-muted uppercase text-[10px]">24h</div>
            <div className={(data.instrument.priceChangePct24h ?? 0) >= 0 ? "bull" : "bear"}>{fmtPct(data.instrument.priceChangePct24h)}</div>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="px-3 py-2 border-b border-[#1e2430] flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase text-muted">Price chart</span>
          {["5m", "15m", "1h", "4h", "1d"].map((t) => (
            <button key={t} className={tf === t ? "btn btn-primary" : "btn"} onClick={() => { setTf(t); void load(t); }}>
              {t.toUpperCase()}
            </button>
          ))}
          <span className="text-[10px] text-muted">
            {data.chart.candles.length} closed bars · source {data.chart.source} {data.chart.stale ? <span className="pending">· STALE MARKET DATA</span> : ""}
          </span>
        </div>
        <SignalChart
          bars={data.chart.candles}
          ema={data.chart.ema200}
          levels={levels}
          events={data.chart.events}
          zones={data.chart.zones.map((z) => ({ ...z, time: Math.floor(z.openTimeMs / 1000) }))}
          showZones
          showEvents
          showVolume
          showEma
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase text-muted">Technical indicator panel ({tf.toUpperCase()})</div>
          <div className="p-2 space-y-1 text-[11px]">
            {data.mtf.rows.filter((r) => r.tf === tf).map((r) => (
              <div key={r.tf} className="space-y-1">
                <Line k="Ultimate SMC" v={`${r.smc.lastStructure ?? "no structure yet"} · trend ${r.smc.marketTrend} · sweeps ${r.smc.bullSweepActive ? "sell-side" : r.smc.bearSweepActive ? "buy-side" : "none"}`} />
                <Line k="VuManChu WaveTrend" v={`${r.vuManChu.direction} · WT1 ${num(r.vuManChu.wt1, 2)} WT2 ${num(r.vuManChu.wt2, 2)} · RSI ${num(r.vuManChu.rsi, 1)} · MFI ${num(r.vuManChu.rsiMFI, 1)}${r.vuManChu.divergence ? ` · ${r.vuManChu.divergence} divergence` : ""}`} />
                <Line k={`EMA${data.settings.emaPeriod}`} v={`${r.ema200.direction} · ${fmtPct(r.ema200.distancePct)} from EMA`} />
                <Line k="ASI(10)" v={`${r.asi.direction} · ${num(r.asi.value, 2)} · slope ${num(r.asi.slope, 2)}`} />
                <Line k="MACD 12/26/9" v={`${r.macd.direction} · MACD ${num(r.macd.macd)} · hist ${num(r.macd.histogram)}`} />
                <Line k={`ATR${data.settings.atrPeriod}`} v={`${num(r.atr.value)} (${num(r.atr.pctOfPrice, 3)}% of price)`} />
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase text-muted">Multi-timeframe matrix</div>
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>TF</th>
                <th style={{ textAlign: "left" }}>Dir</th>
                <th style={{ textAlign: "right" }}>Score</th>
                <th style={{ textAlign: "left" }}>EMA</th>
                <th style={{ textAlign: "left" }}>SMC</th>
                <th style={{ textAlign: "right" }}>RSI</th>
                <th style={{ textAlign: "right" }}>ATR%</th>
              </tr>
            </thead>
            <tbody>
              {data.mtf.rows.map((r) => (
                <tr key={r.tf}>
                  <td>{r.label}</td>
                  <td className={r.direction === "BULLISH" ? "bull" : r.direction === "BEARISH" ? "bear" : "text-muted"}>{r.direction}</td>
                  <td style={{ textAlign: "right" }}>{r.score}</td>
                  <td className={r.ema200.above ? "bull" : "bear"}>{r.ema200.above ? "above" : "below"}</td>
                  <td className="text-muted">{r.smc.lastStructure ?? "—"}</td>
                  <td style={{ textAlign: "right" }}>{num(r.vuManChu.rsi, 1)}</td>
                  <td style={{ textAlign: "right" }}>{num(r.atr.pctOfPrice, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-3 py-2 text-[11px] text-muted">{data.mtf.alignment.summary}</div>
          {data.mtf.failures.length > 0 && <div className="px-3 pb-2 text-[11px] pending">Data gaps: {data.mtf.failures.join(" · ")}</div>}
        </div>

        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase text-muted">Trade recommendation</div>
          {!rec ? (
            <div className="p-3 text-[11px] text-muted">No qualifying setup.</div>
          ) : (
            <div className="p-3 space-y-2 text-[11px]">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                <Line k="Trigger" v={`${num(rec.triggerPrice)} (${rec.triggerType})`} />
                <Line k="Stop loss" v={num(rec.stopLoss)} tone="bear" />
                <Line k="TP1 / TP2 / TP3" v={`${num(rec.tp1)} / ${num(rec.tp2)} / ${num(rec.tp3)}`} tone="bull" />
                <Line k="Structural RR" v={rec.rrStructural === null ? "unobstructed" : `${rec.rrStructural.toFixed(2)}R`} />
                <Line k="Historical win rate" v={btLabel(data.backtest, rec.direction)} />
              </div>
              <div>
                <div className="text-muted uppercase text-[10px] mb-1">Confirmation</div>
                {rec.reasons.map((r, i) => (
                  <div key={i} className="bull">✓ {r}</div>
                ))}
              </div>
              <div>
                <div className="text-muted uppercase text-[10px] mb-1">Conflicts</div>
                {rec.conflicts.map((r, i) => (
                  <div key={i} className="pending">! {r}</div>
                ))}
              </div>
              <div>
                <div className="text-muted uppercase text-[10px] mb-1">Safety gates</div>
                {rec.gates.map((g, i) => (
                  <div key={i} className={g.pass ? "bull" : "bear"}>{g.pass ? "PASS" : "FAIL"} · {g.name}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {data.decision.explanation.length > 0 && (
        <div className="panel p-3 text-[11px] space-y-1">
          {data.decision.explanation.map((e, i) => (
            <div key={i} className={e.startsWith("✓") ? "bull" : e.startsWith("!") ? "pending" : e.startsWith("✗") ? "bear" : ""}>{e}</div>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="px-3 py-2 border-b border-[#1e2430] flex items-center gap-3">
          <span className="text-[11px] uppercase text-muted">
            Historical performance {data.backtest ? `· ${data.backtest.direction} ${data.backtest.entryTf.toUpperCase()} ${data.backtest.periodDays}d` : "· not computed"}
          </span>
          <button className="btn ml-auto" onClick={runBt} disabled={btBusy}>
            {btBusy ? "Replaying history…" : "Run historical test"}
          </button>
        </div>
        <div className="p-3 text-[11px]">
          {btMsg && <div className="pending mb-2">{btMsg}</div>}
          {!data.backtest ? (
            <div className="pending">BACKTEST PENDING — no completed historical test for this configuration yet.</div>
          ) : !data.backtest.sufficientData ? (
            <div className="pending">INSUFFICIENT HISTORICAL DATA</div>
          ) : (
            <BtTable m={data.backtest.metrics} />
          )}
        </div>
      </div>
    </div>
  );
}

function btLabel(bt: AnalysisResponse["backtest"], direction: string) {
  if (!bt || !bt.sufficientData || bt.sampleSize < 10) return "BACKTEST PENDING";
  const m = bt.metrics.byDirection?.[direction] ?? null;
  const wr = direction === "BOTH" ? bt.metrics.winRateTp1 : (m?.winRateTp1 ?? bt.metrics.winRateTp1);
  const n = direction === "BOTH" ? bt.metrics.closedTrades : (m?.closed ?? bt.metrics.closedTrades);
  return `${wr.toFixed(1)}% (${n} trades / ${bt.periodDays}d)`;
}

function BtTable({ m }: { m: NonNullable<AnalysisResponse["backtest"]>["metrics"] }) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1">
        <Line k="Completed trades" v={String(m.closedTrades)} />
        <Line k="Wins / losses" v={`${m.wins} / ${m.losses}`} />
        <Line k="Win rate TP1" v={`${m.winRateTp1.toFixed(1)}%`} />
        <Line k="Win rate TP2" v={`${m.winRateTp2.toFixed(1)}%`} />
        <Line k="Win rate TP3" v={`${m.winRateTp3.toFixed(1)}%`} />
        <Line k="Average R" v={`${m.avgR.toFixed(3)}R`} />
        <Line k="Profit factor" v={Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : "∞"} />
        <Line k="Max drawdown" v={`${m.maxDrawdownR.toFixed(2)}R`} />
        <Line k="Consec. W / L" v={`${m.maxConsecutiveWins} / ${m.maxConsecutiveLosses}`} />
        <Line k="Expired" v={String(m.expired)} />
        <Line k="Ambiguous candles" v={String(m.ambiguousCandles)} />
        <Line k="Cost / trade" v={`${m.costPerTradePct.toFixed(3)}%`} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <div className="text-muted uppercase text-[10px] mb-1">In-sample vs out-of-sample</div>
          <div>IS: {m.inSample.trades} trades · {m.inSample.winRateTp1.toFixed(1)}% · {m.inSample.avgR.toFixed(2)}R</div>
          <div>OOS: {m.outOfSample.trades} trades · {m.outOfSample.winRateTp1.toFixed(1)}% · {m.outOfSample.avgR.toFixed(2)}R</div>
        </div>
        <div>
          <div className="text-muted uppercase text-[10px] mb-1">Walk-forward segments</div>
          {m.walkForward.map((w) => (
            <div key={w.segment}>Seg {w.segment}: {w.trades} trades · {w.winRateTp1.toFixed(1)}% · {w.avgR.toFixed(2)}R</div>
          ))}
        </div>
      </div>
      <div>
        <div className="text-muted uppercase text-[10px] mb-1">Execution assumptions</div>
        {m.assumptions.map((a, i) => (
          <div key={i} className="text-muted">· {a}</div>
        ))}
      </div>
    </div>
  );
}

function Line({ k, v, tone }: { k: string; v: string; tone?: "bull" | "bear" }) {
  return (
    <div>
      <span className="text-muted">{k}: </span>
      <span className={tone === "bull" ? "bull" : tone === "bear" ? "bear" : ""}>{v}</span>
    </div>
  );
}
