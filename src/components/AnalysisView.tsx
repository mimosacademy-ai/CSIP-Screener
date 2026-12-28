"use client";

/** Full pair analysis view (separate from the inline signal detail). */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SignalChart } from "./SignalChart";
import { WaveTrendPanel, OscillatorPanel } from "./OscillatorPanels";
import { BacktestStats } from "./BacktestStats";
import { GateList, price, Side } from "./ui";
import type { AnalysisResponse } from "@/lib/types";

const num = (v: number | null | undefined, d?: number) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : d === undefined ? price(v) : v.toFixed(d);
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
      setTf(j.chart.tf);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Levels are drawn only for a complete setup; a partial one has nothing to trade yet.
  const levels = useMemo(() => {
    const c = data?.decision.recommended;
    return c && c.setup ? { direction: c.direction, entry: c.entryPrice, stopLoss: c.stopLoss, tp1: c.tp1, tp2: c.tp2, tp3: c.tp3 } : {};
  }, [data]);
  const zones = useMemo(() => (data?.chart.zones ?? []).map((z) => ({ ...z, time: Math.floor(z.openTimeMs / 1000) })), [data]);

  const runBt = async () => {
    setBtBusy(true);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ symbols: [symbol], wait: true }),
      });
      const j = await res.json();
      setBtMsg(j.error ?? (j.errors?.length ? `Finished with problems: ${j.errors.join("; ")}` : null));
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
        <div className="panel p-4 bear">No analysis: {error}</div>
        <Link href="/" className="btn inline-block">
          Back to setups
        </Link>
      </div>
    );
  if (!data) return null;

  const rec = data.decision.recommended ?? data.decision.bestCandidate;

  return (
    <div className="page space-y-3">
      <div className="panel p-3 flex flex-wrap items-center gap-4">
        <Link href="/" className="btn">
          Back to setups
        </Link>
        <div>
          <div className="text-lg font-semibold">{data.instrument.symbol}</div>
          <div className="text-[13px] text-muted">
            {data.instrument.exchange} · rank #{data.instrument.rank} · 24h turnover {(data.instrument.turnover24h / 1e6).toFixed(1)}M USDT{""}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-5 text-right text-[13px]">
          <div>
            <div className="text-muted text-[12px]">Decision</div>
            <div className={data.decision.action === "LONG" ? "bull" : data.decision.action === "SHORT" ? "bear" : "pending"}>
              {data.decision.action} {data.decision.recommendedTf ? `· ${data.decision.recommendedTf.toUpperCase()}` : ""}
            </div>
          </div>
          <div>
            <div className="text-muted text-[12px]">Score</div>
            <div>
              {data.decision.score} · {data.decision.rating}
            </div>
          </div>
          <div>
            <div className="text-muted text-[12px]">24h</div>
            <div className={(data.instrument.priceChangePct24h ?? 0) >= 0 ? "bull" : "bear"}>{fmtPct(data.instrument.priceChangePct24h)}</div>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="px-3 py-2 border-b border-[var(--border)] flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-muted">Price chart</span>
          {["5m", "15m", "1h", "4h", "1d"].map((t) => (
            <button key={t} className={tf === t ? "btn btn-primary" : "btn"} onClick={() => { setTf(t); void load(t); }}>
              {t.toUpperCase()}
            </button>
          ))}
          <span className="text-[12px] text-muted">
            {data.chart.candles.length} closed bars {data.chart.stale ? <span className="pending">· out of date</span> : ""}
          </span>
        </div>
        <SignalChart
          bars={data.chart.candles}
          ema={data.chart.ema200}
          levels={levels}
          events={data.chart.events}
          zones={zones}
          tickSize={data.instrument.tickSize}
          showZones
          showEvents
          showVolume
          showEma
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="panel">
          <div className="px-3 py-2 border-b border-[var(--border)] text-[13px] text-muted">Technical indicator panel ({tf.toUpperCase()})</div>
          <div className="p-2 space-y-1 text-[13px]">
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

        <div className="panel overflow-x-auto">
          <div className="px-3 py-2 border-b border-[var(--border)] text-[13px] text-muted">Multi-timeframe matrix</div>
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>TF</th>
                <th style={{ textAlign: "left" }}>Dir</th>
                <th style={{ textAlign: "right" }}>Agree</th>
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
                  <td style={{ textAlign: "right" }}>{r.score / 20} of 5</td>
                  <td className={r.ema200.above ? "bull" : "bear"}>{r.ema200.above ? "above" : "below"}</td>
                  <td className="text-muted">{r.smc.lastStructure ?? "—"}</td>
                  <td style={{ textAlign: "right" }}>{num(r.vuManChu.rsi, 1)}</td>
                  <td style={{ textAlign: "right" }}>{num(r.atr.pctOfPrice, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-3 py-2 text-[13px] text-muted">{data.mtf.alignment.summary}</div>
          {data.mtf.failures.length > 0 && <div className="px-3 pb-2 text-[13px] pending">Data gaps: {data.mtf.failures.join(" · ")}</div>}
        </div>

        <div className="panel">
          <div className="px-3 py-2 border-b border-[var(--border)] text-[13px] text-muted">Closest setup</div>
          {!rec ? (
            <p className="p-3 text-muted">Not enough candles for a reading.</p>
          ) : (
            <>
              <p className="p-3 pb-1">
                <Side d={rec.direction} /> {rec.tf}, score {rec.score}
                {rec.setup ? `. Entry ${num(rec.entryPrice)}, stop ${num(rec.stopLoss)}, targets ${num(rec.tp1)}, ${num(rec.tp2)} and ${num(rec.tp3)}.` : ". Not a trade yet: every condition below must be met."}
              </p>
              <GateList gates={rec.gates} direction={rec.direction} />
            </>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-3">
          <span className="text-[13px] text-muted">
            Historical performance {data.backtest ? `· ${data.backtest.direction} ${data.backtest.entryTf.toUpperCase()} ${data.backtest.periodDays}d` : "· not computed"}
          </span>
          <button className="btn ml-auto" onClick={runBt} disabled={btBusy}>
            {btBusy ? "Replaying history…" : "Run historical test"}
          </button>
        </div>
        <div className="p-3 text-[13px]">
          {btMsg && <div className="pending mb-2">{btMsg}</div>}
          {!data.backtest ? (
            <p className="text-muted">Not tested yet. Run the test to replay the strategy on this pair.</p>
          ) : !data.backtest.sufficientData ? (
            <p className="pending">The exchange does not keep enough candles for this pair.</p>
          ) : (
            <BacktestStats m={data.backtest.metrics} />
          )}
        </div>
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
