"use client";

/**
 * Signal detail view — a professional trading-terminal layout.
 *
 * TWO MANDATORY VIEWS:
 *   1. "SIGNAL AT DETECTION" — historical replay. Candles, SMC structures and all
 *      six indicator values are taken from the recorded snapshot at the recorded
 *      candle open time. Nothing is recalculated with today's data.
 *   2. "CURRENT MARKET ANALYSIS" — the live multi-timeframe view served by
 *      /api/analysis/<symbol>.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SignalChart, type ChartBar, type Levels, type OverlayEvent, type OverlayZone } from "./SignalChart";
import { OscillatorPanel, WaveTrendPanel } from "./OscillatorPanels";
import { useLivePrice } from "@/lib/stream/priceStore";
import type { AnalysisResponse, MatrixResponse, SignalRow } from "@/lib/types";

type SignalDetailResponse = {
  signal: SignalRow;
  chart: {
    tf: string;
    tfMs: number;
    signalIndex: number;
    signalOpenTimeMs: number;
    tickSize: number;
    provider: string;
    candles: Array<ChartBar & { isSignalBar?: boolean; isAfterSignal?: boolean }>;
    ema200: Array<{ time: number; value: number }>;
    zones: OverlayZone[];
    events: OverlayEvent[];
  };
  indicatorsAtDetection: {
    candleOpenTimeMs: number;
    close: number;
    open: number;
    high: number;
    low: number;
    volume: number;
    ema200: { value: number | null; above: boolean };
    atr: { value: number | null; pctOfPrice: number };
    smc: {
      direction: string;
      marketTrend: number;
      bullBOS: boolean;
      bearBOS: boolean;
      bullCHoCH: boolean;
      bearCHoCH: boolean;
      bullSweep: boolean;
      bearSweep: boolean;
      bullSweepActive: boolean;
      bearSweepActive: boolean;
      bullDisplacement: boolean;
      bearDisplacement: boolean;
      lastSwingHigh: number | null;
      lastSwingLow: number | null;
      buySignal: boolean;
      sellSignal: boolean;
      events: OverlayEvent[];
      zones: OverlayZone[];
    };
    vuManChu: {
      wt1: number | null;
      wt2: number | null;
      wtVwap: number | null;
      oversold: boolean;
      overbought: boolean;
      crossUp: boolean;
      crossDown: boolean;
      bullishDivergence: boolean;
      bearishDivergence: boolean;
      goldBuy: boolean;
      rsi: number | null;
      rsiMFI: number | null;
      stochK: number | null;
      stochD: number | null;
      wt1Series: Array<{ time: number; value: number }>;
      wt2Series: Array<{ time: number; value: number }>;
    };
    asi: { si: number | null; asi: number | null; asiSmooth: number | null; series: Array<{ time: number; value: number }> };
    macd: {
      macd: number | null;
      signal: number | null;
      histogram: number | null;
      crossUp: boolean;
      crossDown: boolean;
      macdSeries: Array<{ time: number; value: number }>;
      signalSeries: Array<{ time: number; value: number }>;
      histSeries: Array<{ time: number; value: number }>;
    };
  };
  outcome: {
    status: string;
    exitReason: string | null;
    exitPrice: number | null;
    realizedR: number | null;
    maxFavorableR: number | null;
    maxAdverseR: number | null;
    barsAfterSignal: number;
    subsequentHigh: number | null;
    subsequentLow: number | null;
    subsequentClose: number | null;
  };
  settings: { emaPeriod: number; atrPeriod: number; vuManChu: { obLevel: number; osLevel: number }; tpR: [number, number, number]; slAtrBuffer: number };
};

const num = (v: number | null | undefined, d = 6) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : Math.abs(v) >= 1000 ? v.toFixed(2) : v.toFixed(d);

const when = (v: string | null | undefined) => (v ? new Date(v).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—");

type MatrixRowState = { component: string; direction: string; status: string; contribution: string; detail: string; pass: boolean };

export function SignalDetail({ signalId, onBack }: { signalId: string; onBack?: () => void }) {
  const [detail, setDetail] = useState<SignalDetailResponse | null>(null);
  const [live, setLive] = useState<AnalysisResponse | null>(null);
  const [matrix, setMatrix] = useState<MatrixResponse | null>(null);
  const [view, setView] = useState<"DETECTION" | "CURRENT">("DETECTION");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tf, setTf] = useState<string>("15m");
  const [show, setShow] = useState({ zones: true, events: true, volume: true, ema: true });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/signal/${signalId}`, { cache: "no-store" });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error ?? res.statusText);
        if (alive) {
          setDetail(j as SignalDetailResponse);
          setTf((j as SignalDetailResponse).chart.tf);
        }
        setError(null);
      } catch (err) {
        if (alive) setError((err as Error).message);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [signalId]);

  const loadLive = useCallback(async (timeframe?: string) => {
    if (!detail) return;
    try {
      const res = await fetch(`/api/analysis/${detail.signal.symbol}${timeframe ? `?tf=${timeframe}` : ""}`, { cache: "no-store" });
      if (res.ok) setLive((await res.json()) as AnalysisResponse);
    } catch {
      /* keep last */
    }
  }, [detail]);

  useEffect(() => {
    if (view === "CURRENT" && detail && !live) void loadLive(tf);
  }, [view, detail, live, tf, loadLive]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/matrix", { cache: "no-store" });
        if (res.ok) setMatrix((await res.json()) as MatrixResponse);
      } catch {
        /* optional */
      }
    })();
  }, []);

  const lp = useLivePrice(detail?.signal.symbol ?? "");
  const sig = detail?.signal;
  const ind = detail?.indicatorsAtDetection;

  const matrixRows: MatrixRowState[] = useMemo(() => {
    if (!detail || !ind) return [];
    const dir = sig!.direction;
    const want = dir === "LONG" ? "BULLISH" : "BEARISH";
    const confirmed = (d: string) => (d === want ? "CONFIRMED" : d === (want === "BULLISH" ? "BEARISH" : "BULLISH") ? "FAILED" : "PENDING");
    const wtCross = dir === "LONG" ? ind.vuManChu.crossUp : ind.vuManChu.crossDown;
    const wtStatus = wtCross ? "CONFIRMED" : ind.vuManChu.oversold || ind.vuManChu.overbought ? "CONFIRMED" : "PENDING";
    return [
      {
        component: "Ultimate SMC",
        direction: ind.smc.direction,
        status: confirmed(ind.smc.direction),
        contribution: `${dir === "LONG" ? ind.smc.bullBOS && ind.smc.bullSweepActive : ind.smc.bearBOS && ind.smc.bearSweepActive ? "25.0" : "12.5"}`,
        detail: [
          ind.smc.bullBOS && "bull BOS",
          ind.smc.bearBOS && "bear BOS",
          ind.smc.bullCHoCH && "bull CHoCH",
          ind.smc.bearCHoCH && "bear CHoCH",
          ind.smc.bullSweep && "sell-side sweep",
          ind.smc.bearSweep && "buy-side sweep",
          ind.smc.bullDisplacement && "bull displacement",
          ind.smc.bearDisplacement && "bear displacement",
        ]
          .filter(Boolean)
          .join(", ") || "no structural event at this bar",
        pass: ind.smc.direction === want,
      },
      {
        component: "VuManChu Cipher B",
        direction: ind.vuManChu.overbought ? "BEARISH" : ind.vuManChu.oversold ? "BULLISH" : ind.vuManChu.wtVwap && ind.vuManChu.wtVwap > 0 ? "BULLISH" : "NEUTRAL",
        status: wtStatus,
        contribution: "20.0",
        detail: `WT1 ${num(ind.vuManChu.wt1, 2)} WT2 ${num(ind.vuManChu.wt2, 2)} · ${wtCross ? "WaveTrend crossover" : "no crossover at this bar"}${ind.vuManChu.bullishDivergence ? " · bull divergence" : ""}${ind.vuManChu.bearishDivergence ? " · bear divergence" : ""}`,
        pass: wtStatus === "CONFIRMED",
      },
      {
        component: `EMA${detail.settings.emaPeriod}`,
        direction: ind.ema200.above ? "BULLISH" : "BEARISH",
        status: ind.ema200.above === (dir === "LONG") ? "CONFIRMED" : "FAILED",
        contribution: "10.0",
        detail: `EMA ${num(ind.ema200.value)} · price ${num(ind.close)} is ${ind.ema200.above ? "above" : "below"}`,
        pass: ind.ema200.above === (dir === "LONG"),
      },
      {
        component: `ASI(10)`,
        direction: (ind.asi.asiSmooth ?? 0) > 0 ? "BULLISH" : "BEARISH",
        status: (dir === "LONG" ? (ind.asi.asiSmooth ?? 0) > 0 : (ind.asi.asiSmooth ?? 0) < 0) ? "CONFIRMED" : "FAILED",
        contribution: "10.0",
        detail: `ASI ${num(ind.asi.asiSmooth, 2)} · raw SI ${num(ind.asi.si, 2)} (Wilder formula, T = 3% of price)`,
        pass: dir === "LONG" ? (ind.asi.asiSmooth ?? 0) > 0 : (ind.asi.asiSmooth ?? 0) < 0,
      },
      {
        component: "MACD 12/26/9",
        direction: (ind.macd.macd ?? 0) > (ind.macd.signal ?? 0) ? "BULLISH" : "BEARISH",
        status: (dir === "LONG" ? ind.macd.crossUp : ind.macd.crossDown) ? "CONFIRMED" : (dir === "LONG" ? (ind.macd.macd ?? 0) > (ind.macd.signal ?? 0) : (ind.macd.macd ?? 0) < (ind.macd.signal ?? 0)) ? "PENDING" : "FAILED",
        contribution: "10.0",
        detail: `MACD ${num(ind.macd.macd, 4)} signal ${num(ind.macd.signal, 4)} hist ${num(ind.macd.histogram, 4)}${dir === "LONG" && ind.macd.crossUp ? " · bullish crossover" : ""}${dir === "SHORT" && ind.macd.crossDown ? " · bearish crossover" : ""}`,
        pass: dir === "LONG" ? (ind.macd.macd ?? 0) > (ind.macd.signal ?? 0) : (ind.macd.macd ?? 0) < (ind.macd.signal ?? 0),
      },
      {
        component: `ATR${detail.settings.atrPeriod}`,
        direction: "VOLATILITY",
        status: ind.atr.pctOfPrice > 0.05 && ind.atr.pctOfPrice < 5 ? "SUITABLE" : "UNSUABLE",
        contribution: "5.0",
        detail: `ATR ${num(ind.atr.value)} = ${ind.atr.pctOfPrice.toFixed(3)}% of price · stop uses ${detail.settings.slAtrBuffer}×ATR buffer`,
        pass: ind.atr.pctOfPrice > 0.05 && ind.atr.pctOfPrice < 5,
      },
    ];
  }, [detail, ind, sig]);

  if (loading) return <div className="p-4 text-muted">Loading recorded signal data…</div>;
  if (error || !detail || !sig)
    return (
      <div className="p-4">
        <div className="panel p-4 bear">{error ?? "Unknown error"}</div>
        {onBack && (
          <button className="btn mt-3" onClick={onBack}>
            ← Back
          </button>
        )}
      </div>
    );

  const bars = detail.chart.candles;
  const levels: Levels = {
    direction: sig.direction,
    entry: sig.entryPrice ?? sig.triggerPrice,
    stopLoss: sig.stopLoss,
    tp1: sig.tp1,
    tp2: sig.tp2,
    tp3: sig.tp3,
    invalidation: sig.invalidationLevel,
    trigger: sig.triggerPrice,
  };
  const signalTime = Math.floor(detail.chart.signalOpenTimeMs / 1000);

  const distToTrigger = lp ? ((sig.triggerPrice - lp.price) / lp.price) * 100 : null;

  return (
    <div className="p-3 space-y-3">
      {/* ---------- signal info card ---------- */}
      <div className="panel p-3">
        <div className="flex flex-wrap items-center gap-4">
          {onBack && (
            <button className="btn" onClick={onBack}>
              ← Scanner
            </button>
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold">{sig.symbol}</span>
              <span className={`badge ${sig.direction === "LONG" ? "badge-bull" : "badge-bear"}`}>{sig.direction}</span>
              <span className="badge badge-neutral">{sig.entryTf.toUpperCase()}</span>
              <span className="badge badge-neutral">
                {sig.score} · {sig.rating}
              </span>
              <span className="badge badge-pending">{sig.status.replace(/_/g, " ")}</span>
            </div>
            <div className="text-[11px] text-muted mt-1">
              {sig.signalId} · {sig.exchange} · {sig.marketType} · provider {detail.chart.provider}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-5 text-right text-[11px]">
            <div>
              <div className="text-muted uppercase text-[10px]">Live price</div>
              <div className={lp ? (lp.direction === "UP" ? "bull" : lp.direction === "DOWN" ? "bear" : "") : "text-muted"}>
                {lp ? num(lp.price, 4) : "—"}
                {lp && <span className="text-[9px] text-muted"> {lp.direction}</span>}
                {lp?.stale && <span className="badge badge-pending">STALE</span>}
              </div>
            </div>
            <div>
              <div className="text-muted uppercase text-[10px]">Distance to trigger</div>
              <div>{distToTrigger === null ? "—" : `${distToTrigger.toFixed(2)}%`}</div>
            </div>
            <div>
              <div className="text-muted uppercase text-[10px]">Realised</div>
              <div className={(sig.realizedR ?? 0) > 0 ? "bull" : (sig.realizedR ?? 0) < 0 ? "bear" : "text-muted"}>
                {sig.realizedR === null ? "—" : `${sig.realizedR.toFixed(2)}R`}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-x-5 gap-y-2 mt-3 text-[11px]">
          <Info k="Detection time" v={when(sig.detectedAt)} />
          <Info k="Confirmation time" v={when(sig.confirmedAt)} />
          <Info k="Signal candle" v={new Date(detail.chart.signalOpenTimeMs).toISOString().replace("T", " ").slice(0, 16) + " UTC"} />
          <Info k="Trigger price" v={`${num(sig.triggerPrice)} (${sig.triggerType})`} />
          <Info k="Entry zone" v={`${num(sig.entryZoneLow)} – ${num(sig.entryZoneHigh)}`} />
          <Info k="Stop loss" v={num(sig.stopLoss)} tone="bear" />
          <Info k="TP1 / TP2 / TP3" v={`${num(sig.tp1)} / ${num(sig.tp2)} / ${num(sig.tp3)}`} tone="bull" />
          <Info k="R multiples" v={`${sig.rrTp1.toFixed(2)} / ${sig.rrTp2.toFixed(2)} / ${sig.rrTp3.toFixed(2)}R`} />
          <Info k="Invalidation" v={num(sig.invalidationLevel)} />
          <Info k="SL source" v={sig.slSource ?? "—"} />
          <Info k="Score / rating" v={`${sig.score} · ${sig.rating}`} />
          <Info
            k="Historical win rate"
            v={sig.historicalWinRate === null ? "BACKTEST PENDING" : `${(sig.historicalWinRate * 100).toFixed(1)}% (${sig.historicalSampleSize} trades / ${sig.historicalPeriodDays}d)`}
          />
          <Info k="Outcome" v={detail.outcome.exitReason ?? "open"} />
          <Info k="Max favourable" v={detail.outcome.maxFavorableR === null ? "—" : `${detail.outcome.maxFavorableR.toFixed(2)}R`} tone="bull" />
          <Info k="Max adverse" v={detail.outcome.maxAdverseR === null ? "—" : `${detail.outcome.maxAdverseR.toFixed(2)}R`} tone="bear" />
          <Info k="Recorded ATR" v={`${num(ind?.atr.value)} (${ind?.atr.pctOfPrice.toFixed(3)}%)`} />
        </div>
      </div>

      {/* ---------- view switch + chart ---------- */}
      <div className="panel">
        <div className="px-3 py-2 border-b border-[#1e2430] flex flex-wrap items-center gap-2">
          <button className={view === "DETECTION" ? "btn btn-primary" : "btn"} onClick={() => setView("DETECTION")}>
            SIGNAL AT DETECTION
          </button>
          <button
            className={view === "CURRENT" ? "btn btn-primary" : "btn"}
            onClick={() => {
              setView("CURRENT");
              void loadLive(tf);
            }}
          >
            CURRENT MARKET ANALYSIS
          </button>
          <span className="text-[10px] text-muted">
            {view === "DETECTION"
              ? "Historical replay of the recorded conditions — nothing recalculated with today's data"
              : "Live multi-timeframe analysis — clearly separate from the original signal"}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[10px] text-muted uppercase">TF</span>
            {["5m", "15m", "1h", "4h", "1d"].map((t) => (
              <button
                key={t}
                className={tf === t ? "btn btn-primary" : "btn"}
                onClick={() => {
                  setTf(t);
                  if (view === "CURRENT") void loadLive(t);
                }}
              >
                {t.toUpperCase()}
              </button>
            ))}
            {sig.entryTf && (
              <span className="badge badge-pending">RECOMMENDED ENTRY TF: {sig.entryTf.toUpperCase()}</span>
            )}
          </div>
        </div>
        <div className="px-3 py-1 flex flex-wrap gap-3 text-[10px] text-muted border-b border-[#1e2430]">
          {(
            [
              ["zones", "SMC zones"],
              ["events", "BOS / CHoCH / sweep"],
              ["volume", "Volume"],
              ["ema", `EMA${detail.settings.emaPeriod}`],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={show[k]}
                onChange={(e) => setShow({ ...show, [k]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
        {view === "DETECTION" ? (
          <SignalChart
            bars={bars}
            ema={detail.chart.ema200}
            levels={levels}
            events={detail.chart.events}
            zones={detail.chart.zones.map((z) => ({ ...z, time: z.time ?? Math.floor((z.openTimeMs ?? 0) / 1000) }))}
            signalTime={signalTime}
            showZones={show.zones}
            showEvents={show.events}
            showVolume={show.volume}
            showEma={show.ema}
          />
        ) : live ? (
          <SignalChart
            bars={live.chart.candles}
            ema={live.chart.ema200}
            levels={levels}
            events={live.chart.events}
            zones={live.chart.zones.map((z) => ({ ...z, time: z.time ?? Math.floor((z.openTimeMs ?? 0) / 1000) }))}
            showZones={show.zones}
            showEvents={show.events}
            showVolume={show.volume}
            showEma={show.ema}
          />
        ) : (
          <div className="p-6 text-muted">Loading current market analysis…</div>
        )}
      </div>

      {/* ---------- confirmation matrix + trigger analysis ---------- */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="panel xl:col-span-2">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase tracking-wider text-muted">
            Signal confirmation matrix {view === "DETECTION" ? "· values from the recorded snapshot" : "· live values"}
          </div>
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>Component</th>
                <th style={{ textAlign: "left" }}>Direction</th>
                <th style={{ textAlign: "left" }}>Status</th>
                <th style={{ textAlign: "right" }}>Contribution</th>
                <th style={{ textAlign: "left" }}>Detail</th>
              </tr>
            </thead>
            <tbody>
              {matrixRows.map((r) => (
                <tr key={r.component}>
                  <td>{r.component}</td>
                  <td className={r.direction === "BULLISH" ? "bull" : r.direction === "BEARISH" ? "bear" : "text-muted"}>{r.direction}</td>
                  <td>
                    <span className={`badge ${r.pass ? "badge-bull" : r.status === "PENDING" ? "badge-pending" : "badge-bear"}`}>{r.status}</span>
                  </td>
                  <td style={{ textAlign: "right" }} className="text-muted">
                    {r.contribution}
                  </td>
                  <td className="text-muted" style={{ whiteSpace: "normal" }}>
                    {r.detail}
                  </td>
                </tr>
              ))}
              <tr>
                <td className="font-medium">TOTAL</td>
                <td className={sig.direction === "LONG" ? "bull" : "bear"}>{sig.direction}</td>
                <td>
                  <span className={`badge ${sig.score >= 80 ? "badge-bull" : sig.score >= 60 ? "badge-pending" : "badge-bear"}`}>
                    {sig.score} / 100 · {sig.rating}
                  </span>
                </td>
                <td style={{ textAlign: "right" }}>100.0</td>
                <td className="text-muted" style={{ whiteSpace: "normal" }}>
                  {matrixRows.filter((r) => r.pass).length} confirmed · {matrixRows.filter((r) => !r.pass).length} not confirmed
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase tracking-wider text-muted">Signal explanation</div>
          <div className="p-3 space-y-2 text-[11px]">
            <div className="text-[#e6e9ef]">{buildNarrative(sig, detail, matrixRows)}</div>
            <div>
              <div className="text-muted uppercase text-[10px] mb-1">Why this signal appeared</div>
              {(sig.reasons ?? []).map((r, i) => (
                <div key={i} className="bull">
                  ✓ {r}
                </div>
              ))}
            </div>
            <div>
              <div className="text-muted uppercase text-[10px] mb-1">What could invalidate it</div>
              {(sig.gates ?? [])
                .filter((g) => !g.pass)
                .map((g, i) => (
                  <div key={i} className="bear">
                    ✗ {g.name}: {g.reason}
                  </div>
                ))}
              {sig.invalidationLevel && (
                <div className="pending">
                  • Price closing beyond {num(sig.invalidationLevel)} invalidates the structure.
                </div>
              )}
            </div>
            <div>
              <div className="text-muted uppercase text-[10px] mb-1">Score breakdown</div>
              {(sig.scoreBreakdown ?? []).map((b, i) => (
                <div key={i} className="text-muted">
                  {b.label}: {b.raw}/100 × {b.weight}% = {b.weighted.toFixed(1)}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ---------- oscillator panels (only for the selected signal) ---------- */}
      {ind && (
        <div className="panel p-3 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">
            Oscillator panels {view === "DETECTION" ? "· recorded at the signal bar" : "· current"}
          </div>
          <WaveTrendPanel
            wt1={ind.vuManChu.wt1Series}
            wt2={ind.vuManChu.wt2Series}
            signalTime={view === "DETECTION" ? signalTime : null}
            wt1Val={ind.vuManChu.wt1}
            wt2Val={ind.vuManChu.wt2}
            obLevel={detail.settings.vuManChu.obLevel}
            osLevel={detail.settings.vuManChu.osLevel}
          />
          <OscillatorPanel
            title="MACD 12/26/9"
            series={ind.macd.macdSeries}
            histogram={ind.macd.histSeries}
            signalTime={view === "DETECTION" ? signalTime : null}
            signalValue={ind.macd.macd}
            legend="MACD line (cyan) · histogram · zero line"
          />
          <OscillatorPanel
            title="ASI(10) — Wilder accumulative swing index"
            series={ind.asi.series}
            signalTime={view === "DETECTION" ? signalTime : null}
            signalValue={ind.asi.asiSmooth}
            colorA="#a78bfa"
            legend="10-bar smoothed ASI · slope = directional confirmation"
          />
        </div>
      )}

      {/* ---------- MTF matrix (current) ---------- */}
      {live && (
        <div className="panel">
          <div className="px-3 py-2 border-b border-[#1e2430] text-[11px] uppercase tracking-wider text-muted">
            Multi-timeframe matrix (current market)
          </div>
          <table className="grid-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>TF</th>
                <th style={{ textAlign: "left" }}>Direction</th>
                <th style={{ textAlign: "right" }}>Score</th>
                <th style={{ textAlign: "left" }}>EMA200</th>
                <th style={{ textAlign: "left" }}>SMC</th>
                <th style={{ textAlign: "right" }}>WT2</th>
                <th style={{ textAlign: "right" }}>RSI</th>
                <th style={{ textAlign: "right" }}>ASI</th>
                <th style={{ textAlign: "right" }}>ATR%</th>
                <th style={{ textAlign: "left" }}>Candle</th>
              </tr>
            </thead>
            <tbody>
              {live.mtf.rows.map((r) => (
                <tr key={r.tf}>
                  <td>{r.label}</td>
                  <td className={r.direction === "BULLISH" ? "bull" : r.direction === "BEARISH" ? "bear" : "text-muted"}>{r.direction}</td>
                  <td style={{ textAlign: "right" }}>{r.score}</td>
                  <td className={r.ema200.above ? "bull" : "bear"}>{r.ema200.above ? "above" : "below"}</td>
                  <td className="text-muted">{r.smc.lastStructure ?? "—"}</td>
                  <td style={{ textAlign: "right" }}>{r.vuManChu.wt2?.toFixed(2)}</td>
                  <td style={{ textAlign: "right" }}>{r.vuManChu.rsi?.toFixed(1)}</td>
                  <td style={{ textAlign: "right" }}>{r.asi.value?.toFixed(2)}</td>
                  <td style={{ textAlign: "right" }}>{r.atr.pctOfPrice?.toFixed(3)}</td>
                  <td className="text-muted">{new Date(r.closeTimeMs).toISOString().slice(0, 16).replace("T", " ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {matrix?.provider && (
        <div className="text-[10px] text-muted px-1">
          Datasource: {matrix.provider.active} ({matrix.provider.status}) · turnover source {matrix.provider.turnoverSource} · Binance mode{" "}
          {matrix.provider.binanceMode} · generated {new Date(matrix.generatedAt).toISOString().slice(11, 19)} UTC
        </div>
      )}
      <Link href={`/analysis/${sig.symbol}`} className="text-[11px] text-[#31c0ff] hover:underline px-1">
        Open full pair analysis for {sig.symbol} →
      </Link>
    </div>
  );
}

function buildNarrative(sig: SignalRow, detail: SignalDetailResponse, rows: MatrixRowState[]): string {
  const dir = sig.direction;
  const smc = rows.find((r) => r.component === "Ultimate SMC");
  const vmc = rows.find((r) => r.component.startsWith("VuManChu"));
  const ema = rows.find((r) => r.component.startsWith("EMA"));
  const macd = rows.find((r) => r.component.startsWith("MACD"));
  const atr = rows.find((r) => r.component.startsWith("ATR"));
  const parts: string[] = [];
  parts.push(
    `${dir} setup ${dir === "LONG" ? "identified after bullish" : "identified after bearish"} market structure confirmation${
      smc?.detail ? ` (${smc.detail})` : ""
    }.`,
  );
  if (vmc) parts.push(`${detail.chart.tf.toUpperCase()} ${vmc.direction === "BULLISH" ? "WaveTrend and MFI support upward" : "WaveTrend and MFI support downward"} momentum.`);
  if (macd) parts.push(`MACD is ${macd.direction.toLowerCase()}${macd.status === "CONFIRMED" ? " with a crossover at the signal bar" : ""}.`);
  if (ema) parts.push(`Price ${ema.direction === "BULLISH" ? "remains above" : "remains below"} EMA${detail.settings.emaPeriod}.`);
  if (atr) parts.push(`ATR${detail.settings.atrPeriod} volatility is ${atr.status.toLowerCase()} for a short-term setup.`);
  const confirmed = rows.filter((r) => r.pass).length;
  parts.push(`${confirmed} of ${rows.length} components confirmed at detection.`);
  return parts.join(" ");
}

function Info({ k, v, tone }: { k: string; v: string; tone?: "bull" | "bear" }) {
  return (
    <div>
      <div className="text-muted uppercase text-[10px]">{k}</div>
      <div className={tone === "bull" ? "bull" : tone === "bear" ? "bear" : ""}>{v}</div>
    </div>
  );
}

export type { SignalDetailResponse };
