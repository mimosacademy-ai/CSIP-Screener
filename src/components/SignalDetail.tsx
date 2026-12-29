"use client";

/**
 * Signal detail view — a professional trading-terminal layout.
 *
 * TWO MANDATORY VIEWS:
 *   1. "When published" — historical replay. Candles, SMC structures and all
 *      six indicator values are taken from the recorded snapshot at the recorded
 *      candle open time. Nothing is recalculated with today's data.
 *   2. "Market now" — the live multi-timeframe view served by
 *      /api/analysis/<symbol>.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { SignalChart, type ChartBar, type Levels, type OverlayEvent, type OverlayZone } from "./SignalChart";
import { OscillatorPanel, WaveTrendPanel } from "./OscillatorPanels";
import { Dossier } from "./Dossier";
import { DecisionFor } from "./DecisionCard";
import { PositionSize } from "./PositionSize";
import { useLivePrice } from "@/lib/stream/priceStore";
import { BtcBadge, GateList, price, Side, StatusBadge } from "./ui";
import type { AnalysisResponse, SignalRow } from "@/lib/types";

type SignalDetailResponse = {
  stopNow: number | null;
  costPct: number;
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

const num = (v: number | null | undefined, d?: number) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : d === undefined ? price(v) : v.toFixed(d);

const when = (v: string | null | undefined) => (v ? new Date(v).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—");

export function SignalDetail({ signalId, onBack, backLabel = "Back to signals" }: { signalId: string; onBack?: () => void; backLabel?: string }) {
  const [detail, setDetail] = useState<SignalDetailResponse | null>(null);
  const [live, setLive] = useState<AnalysisResponse | null>(null);
  const [view, setView] = useState<"DETECTION" | "CURRENT">("DETECTION");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tf, setTf] = useState<string>("15m");
  const [show, setShow] = useState({ zones: true, events: true, volume: true, ema: true });

  useEffect(() => {
    let alive = true;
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

  const streamed = useLivePrice(detail?.signal.symbol ?? "");
  // Levels belong to the exchange that produced them; another market's price would mislead.
  const lp = streamed && streamed.provider === detail?.signal.exchange ? streamed : undefined;
  const sig = detail?.signal;
  const ind = detail?.indicatorsAtDetection;

  const levels: Levels = useMemo(
    () =>
      sig
        ? { direction: sig.direction, entry: sig.entryPrice ?? sig.triggerPrice, stopLoss: sig.stopLoss, tp1: sig.tp1, ...(sig.trailDistance ? {} : { tp2: sig.tp2, tp3: sig.tp3 }) }
        : {},
    [sig],
  );
  const detectionZones = useMemo(() => (detail ? withTimes(detail.chart.zones) : []), [detail]);
  const liveZones = useMemo(() => (live ? withTimes(live.chart.zones) : []), [live]);

  if (loading) return <div className="p-4 text-muted">Loading recorded signal data…</div>;
  if (error || !detail || !sig)
    return (
      <div className="p-4">
        <div className="panel p-4 bear">{error ?? "Unknown error"}</div>
        {onBack && (
          <button className="btn mt-3" onClick={onBack}>
            {backLabel}
          </button>
        )}
      </div>
    );

  const bars = detail.chart.candles;
  const signalTime = Math.floor(detail.chart.signalOpenTimeMs / 1000);

  const distToTrigger = lp ? ((sig.triggerPrice - lp.price) / lp.price) * 100 : null;

  return (
    <div className="space-y-3">
      {/* ---------- signal info card ---------- */}
      <div className="panel p-3">
        <div className="flex flex-wrap items-center gap-4">
          {onBack && (
            <button className="btn" onClick={onBack}>
              {backLabel}
            </button>
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-semibold">{sig.symbol}</span>
              <Side d={sig.direction} />
              <span className="badge badge-neutral">{sig.entryTf.toUpperCase()}</span>
              <span className="badge badge-neutral">
                Score {sig.score}, rated {sig.rating}
              </span>
              <StatusBadge status={sig.entryStatus ?? sig.status} />
              <BtcBadge v={sig.btcAlignment} />
            </div>
            <div className="text-[13px] text-muted mt-1">{sig.exchange} USDT perpetual</div>
          </div>
          <div className="ml-auto flex items-center gap-5 text-right text-[13px]">
            <div>
              <div className="text-muted text-[12px]">Live price</div>
              <div className={lp ? (lp.direction === "UP" ? "bull" : lp.direction === "DOWN" ? "bear" : "") : "text-muted"}>
                {lp ? price(lp.price) : "—"}
                {lp && <span className="text-[11px] text-muted"> {lp.direction}</span>}
                {lp?.stale && <span className="badge badge-pending">STALE</span>}
              </div>
            </div>
            <div>
              <div className="text-muted text-[12px]">Distance to entry</div>
              <div>{distToTrigger === null ? "—" : `${distToTrigger.toFixed(2)}%`}</div>
            </div>
            <div>
              <div className="text-muted text-[12px]">Realised</div>
              <div className={(sig.realizedR ?? 0) > 0 ? "bull" : (sig.realizedR ?? 0) < 0 ? "bear" : "text-muted"}>
                {sig.realizedR === null ? "—" : `${sig.realizedR.toFixed(2)}R`}
              </div>
            </div>
          </div>
        </div>

        <details className="mt-3">
        <summary className="cursor-pointer text-[var(--accent)]">Technical details</summary>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-x-5 gap-y-2 mt-3 text-[13px]">
          <Info k="Published" v={when(sig.detectedAt)} />
          <Info k="Signal candle" v={new Date(detail.chart.signalOpenTimeMs).toISOString().replace("T", " ").slice(0, 16) + " UTC"} />
          <Info k="Planned entry" v={num(sig.triggerPrice)} />
          <Info k="Entry zone" v={`${num(sig.entryZoneLow)} – ${num(sig.entryZoneHigh)}`} />
          <Info k="Stop loss" v={num(sig.stopLoss)} tone="bear" />
          {sig.trailDistance ? (
            <Info k="TP1, then trailing stop" v={`${num(sig.tp1)}, then ${num(sig.trailDistance)} behind the best price`} tone="bull" />
          ) : (
            <Info k="TP1 / TP2 / TP3" v={`${num(sig.tp1)} / ${num(sig.tp2)} / ${num(sig.tp3)}`} tone="bull" />
          )}
          {detail.stopNow !== null && detail.stopNow !== sig.stopLoss && <Info k="Stop now" v={num(detail.stopNow)} />}
          <Info
            k="Funding at the signal"
            v={sig.fundingRate === null ? "Not recorded" : `${(sig.fundingRate * 100).toFixed(4)}%, ${sig.fundingRate === 0 ? "nobody pays" : sig.fundingRate > 0 === (sig.direction === "LONG") ? "this side pays" : "this side receives"}`}
          />
          <Info k="Net reward" v={sig.netRr === null ? "—" : `${sig.netRr.toFixed(2)}R at ${num(sig.tp3)}, after costs`} />
          <Info k="Stop placement" v={sig.slSource ?? "—"} />
          <Info
            k="Historical win rate"
            v={sig.historicalWinRate === null ? "Needs 30 backtest trades" : `${(sig.historicalWinRate * 100).toFixed(1)}% (${sig.historicalSampleSize} trades in ${sig.historicalPeriodDays} days)`}
          />
          <Info k="Outcome" v={detail.outcome.exitReason ?? "Open"} />
          <Info k="Max favourable" v={detail.outcome.maxFavorableR === null ? "—" : `${detail.outcome.maxFavorableR.toFixed(2)}R`} tone="bull" />
          <Info k="Max adverse" v={detail.outcome.maxAdverseR === null ? "—" : `${detail.outcome.maxAdverseR.toFixed(2)}R`} tone="bear" />
          <Info k="Recorded ATR" v={`${num(ind?.atr.value)} (${ind?.atr.pctOfPrice.toFixed(3)}%)`} />
        </div>
        </details>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,560px)_1fr] gap-3 items-start">
      <DecisionFor signalId={signalId} />

      {/* The far edge of the entry zone, as on the card: an entry inside it loses no more. */}
      {!sig.exitAt && <PositionSize entry={sig.direction === "LONG" ? sig.entryZoneHigh : sig.entryZoneLow} stop={sig.stopLoss} costPct={detail.costPct} coin={sig.symbol.replace("USDT", "")} />}
      </div>

      {/* ---------- view switch + chart ---------- */}
      <div className="panel">
        <div className="px-3 py-2 border-b border-[var(--border)] flex flex-wrap items-center gap-2">
          <button className={view === "DETECTION" ? "btn btn-primary" : "btn"} onClick={() => setView("DETECTION")}>
            When published
          </button>
          <button
            className={view === "CURRENT" ? "btn btn-primary" : "btn"}
            onClick={() => {
              setView("CURRENT");
              void loadLive(tf);
            }}
          >
            Market now
          </button>
          <span className="text-[12px] text-muted">
            {view === "DETECTION"
              ? "Candles and levels as they were when the signal was published"
              : "Latest candles with the same levels"}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[12px] text-muted">TF</span>
            {(view === "DETECTION" ? [detail.chart.tf] : ["5m", "15m", "1h", "4h", "1d"]).map((t) => (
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
              <span className="badge badge-pending">Entry timeframe {sig.entryTf.toUpperCase()}</span>
            )}
          </div>
        </div>
        <div className="px-3 py-1 flex flex-wrap gap-3 text-[12px] text-muted border-b border-[var(--border)]">
          {(
            [
              ["zones", "SMC zones"],
              ["events", "BOS, CHoCH and sweeps (plain dots)"],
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
            zones={detectionZones}
            signalTime={signalTime}
            tickSize={detail.chart.tickSize}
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
            zones={liveZones}
            tickSize={detail.chart.tickSize}
            showZones={show.zones}
            showEvents={show.events}
            showVolume={show.volume}
            showEma={show.ema}
          />
        ) : (
          <div className="p-6 text-muted">Loading current market analysis…</div>
        )}
      </div>

      <Dossier signalId={signalId} embedded />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="panel overflow-x-auto">
          <h2 className="panel-title">Conditions when the signal was published</h2>
          <GateList gates={sig.gates ?? []} direction={sig.direction} />
        </div>
        <div className="panel overflow-x-auto">
          <h2 className="panel-title">Where the score of {sig.score} comes from</h2>
          <table className="grid-table">
            <thead>
              <tr>
                <th>Part</th>
                <th className="num">Points</th>
                <th>Reading</th>
              </tr>
            </thead>
            <tbody>
              {(sig.scoreBreakdown ?? []).map((p) => (
                <tr key={p.key}>
                  <td>{p.label}</td>
                  <td className="num">
                    {p.weighted.toFixed(1)} of {p.weight}
                  </td>
                  <td className="text-muted wrap">{p.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="p-3 text-muted">The score measures how complete the setup is. It is not a chance of winning.</p>
        </div>
      </div>

      {/* ---------- oscillator panels (only for the selected signal) ---------- */}
      {ind && (
        <div className="panel p-3 space-y-3">
          <div className="text-[13px] text-muted">
            Oscillators at the signal candle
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
            legend="line: MACD, bars: MACD minus its signal"
          />
          <OscillatorPanel
            title="ASI(10), Wilder's accumulative swing index"
            series={ind.asi.series}
            signalTime={view === "DETECTION" ? signalTime : null}
            signalValue={ind.asi.asiSmooth}
            colorA="#a78bfa"
            legend="line: ASI over its 10-candle average"
          />
        </div>
      )}

      {/* ---------- MTF matrix (current) ---------- */}
      {live && (
        <div className="panel">
          <div className="px-3 py-2 border-b border-[var(--border)] text-[13px] text-muted">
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

      <Link href={`/analysis/${sig.symbol}`} className="text-[13px] text-[var(--accent)] hover:underline px-1">
        Open full pair analysis for {sig.symbol}
      </Link>
    </div>
  );
}

const withTimes = (zones: Array<Omit<OverlayZone, "time"> & { time?: number }>) => zones.map((z) => ({ ...z, time: z.time ?? Math.floor((z.openTimeMs ?? 0) / 1000) }));

function Info({ k, v, tone }: { k: string; v: string; tone?: "bull" | "bear" }) {
  return (
    <div>
      <div className="text-muted text-[12px]">{k}</div>
      <div className={tone === "bull" ? "bull" : tone === "bear" ? "bear" : ""}>{v}</div>
    </div>
  );
}

export type { SignalDetailResponse };
