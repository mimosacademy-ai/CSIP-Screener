"use client";

import { useMemo, useState } from "react";
import type { ChartCandle, ChartEvent, ChartZone } from "@/lib/types";

export type ChartLevels = {
  direction?: "LONG" | "SHORT";
  entry?: number | null;
  stopLoss?: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  invalidation?: number | null;
};

const W = 1280;
const H = 560;
const PAD_L = 8;
const PAD_R = 76;
const PAD_T = 14;
const PAD_B = 46;

export function CandleChart({
  candles,
  ema200,
  zones,
  events,
  levels,
  tfLabel,
}: {
  candles: ChartCandle[];
  ema200: Array<{ time: number; value: number }>;
  zones: ChartZone[];
  events: ChartEvent[];
  levels: ChartLevels;
  tfLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);

  const model = useMemo(() => {
    if (!candles.length) return null;
    const values: number[] = [];
    for (const c of candles) values.push(c.high, c.low);
    const emaVals = ema200.map((e) => e.value).filter((v) => Number.isFinite(v));
    const zonesTop = zones.map((z) => z.top);
    const zonesBot = zones.map((z) => z.bottom);
    const all = [...values, ...emaVals, ...zonesTop, ...zonesBot];
    let min = Math.min(...all);
    let max = Math.max(...all);
    const span = max - min || 1;
    min -= span * 0.06;
    max += span * 0.06;
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const x = (i: number) => PAD_L + (i / Math.max(1, candles.length - 1)) * innerW;
    const y = (p: number) => PAD_T + (1 - (p - min) / (max - min)) * innerH;
    const cw = Math.max(1.5, (innerW / candles.length) * 0.62);
    const emaPath = ema200
      .map((e, i) => (Number.isFinite(e.value) ? `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(e.value).toFixed(1)}` : ""))
      .filter(Boolean)
      .join(" ");
    return { min, max, x, y, cw, innerW, innerH, emaPath };
  }, [candles, ema200, zones]);

  if (!model) return <div className="p-4 text-muted">No chart data available.</div>;
  const { min, max, x, y, cw, emaPath } = model;

  const gridLines = 6;
  const priceAt = (i: number) => min + ((gridLines - 1 - i) / (gridLines - 1)) * (max - min);
  const fmt = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(4) : v.toPrecision(6));

  const levelLines = [
    { label: "ENTRY", value: levels.entry, color: "#31c0ff" },
    { label: "SL", value: levels.stopLoss, color: "#ea3943" },
    { label: "TP1", value: levels.tp1, color: "#16c784" },
    { label: "TP2", value: levels.tp2, color: "#16c784" },
    { label: "TP3", value: levels.tp3, color: "#16c784" },
    { label: "INVAL", value: levels.invalidation, color: "#f0b90b" },
  ].filter((l) => l.value !== null && l.value !== undefined && Number.isFinite(l.value) && l.value > min && l.value < max);

  const zoneColor = (t: string) =>
    t === "BULL_OB" ? "rgba(22,199,132,0.13)" : t === "BEAR_OB" ? "rgba(234,57,67,0.13)" : t === "BULL_FVG" ? "rgba(22,199,132,0.07)" : "rgba(234,57,67,0.07)";
  const zoneStroke = (t: string) =>
    t === "BULL_OB" ? "rgba(22,199,132,0.4)" : t === "BEAR_OB" ? "rgba(234,57,67,0.4)" : t === "BULL_FVG" ? "rgba(22,199,132,0.25)" : "rgba(234,57,67,0.25)";

  const indexByTime = new Map(candles.map((c, i) => [c.openTimeMs, i]));
  const hc = hover !== null ? candles[hover] : null;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block" }}
        onMouseMove={(e) => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          const idx = Math.round(((px - PAD_L) / (W - PAD_L - PAD_R)) * (candles.length - 1));
          setHover(idx >= 0 && idx < candles.length ? idx : null);
        }}
        onMouseLeave={() => setHover(null)}
      >
        {Array.from({ length: gridLines }).map((_, i) => {
          const p = priceAt(i);
          const yy = y(p);
          return (
            <g key={i}>
              <line x1={PAD_L} x2={W - PAD_R} y1={yy} y2={yy} stroke="#161b24" strokeWidth={1} />
              <text x={W - PAD_R + 6} y={yy + 3.5} fill="#8b93a3" fontSize={10}>
                {fmt(p)}
              </text>
            </g>
          );
        })}

        {/* SMC zones */}
        {zones.map((z, i) => {
          const startIdx = indexByTime.get(z.openTimeMs);
          if (startIdx === undefined) return null;
          const x0 = x(startIdx);
          const x1 = W - PAD_R;
          const y0 = y(z.top);
          const y1 = y(z.bottom);
          return (
            <g key={`z${i}`}>
              <rect x={x0} y={Math.min(y0, y1)} width={Math.max(2, x1 - x0)} height={Math.max(1, Math.abs(y1 - y0))} fill={zoneColor(z.type)} stroke={zoneStroke(z.type)} strokeWidth={0.6} />
              <text x={x0 + 3} y={Math.min(y0, y1) + 10} fill={z.type.startsWith("BULL") ? "#16c784" : "#ea3943"} fontSize={9}>
                {z.type.replace("_", " ")}
                {z.mitigated ? " (mitigated)" : ""}
              </text>
            </g>
          );
        })}

        {/* EMA 200 */}
        <path d={emaPath} fill="none" stroke="#e2a400" strokeWidth={1.4} opacity={0.9} />

        {/* candles */}
        {candles.map((c, i) => {
          const up = c.close >= c.open;
          const col = up ? "#16c784" : "#ea3943";
          const xo = x(i);
          const yO = y(c.open);
          const yC = y(c.close);
          const yH = y(c.high);
          const yL = y(c.low);
          const top = Math.min(yO, yC);
          const h = Math.max(1, Math.abs(yC - yO));
          return (
            <g key={c.time}>
              <line x1={xo} x2={xo} y1={yH} y2={yL} stroke={col} strokeWidth={1} />
              <rect x={xo - cw / 2} y={top} width={cw} height={h} fill={col} opacity={0.95} />
            </g>
          );
        })}

        {/* structure events */}
        {events.map((ev, i) => {
          const idx = candles.findIndex((c) => c.openTimeMs === ev.time);
          if (idx < 0) return null;
          const col = ev.side === "BULL" ? "#16c784" : "#ea3943";
          const yy = y(ev.price);
          return (
            <g key={`e${i}`}>
              <line x1={x(idx) - 6} x2={x(idx) + 6} y1={yy} y2={yy} stroke={col} strokeWidth={1.4} />
              <text
                x={x(idx)}
                y={ev.side === "BULL" ? yy + 12 : yy - 6}
                fill={col}
                fontSize={8.5}
                textAnchor="middle"
              >
                {ev.kind}
              </text>
            </g>
          );
        })}

        {/* levels */}
        {levelLines.map((l, i) => (
          <g key={`l${i}`}>
            <line x1={PAD_L} x2={W - PAD_R} y1={y(l.value!)} y2={y(l.value!)} stroke={l.color} strokeWidth={1} strokeDasharray="5 4" opacity={0.85} />
            <rect x={W - PAD_R + 2} y={y(l.value!) - 7} width={70} height={14} fill={l.color} opacity={0.18} rx={2} />
            <text x={W - PAD_R + 5} y={y(l.value!) + 3.5} fill={l.color} fontSize={9.5}>
              {l.label} {fmt(l.value!)}
            </text>
          </g>
        ))}

        {/* hover crosshair */}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={PAD_T} y2={H - PAD_B} stroke="#2f3a4a" strokeWidth={0.8} />
          </g>
        )}

        <text x={PAD_L + 2} y={PAD_T - 2} fill="#8b93a3" fontSize={10}>
          {tfLabel} · EMA200 (orange) · SMC order blocks / FVG · BOS-CHoCH-sweep markers
        </text>
      </svg>

      {hc && (
        <div className="panel-2 absolute left-3 top-3 px-3 py-2 text-[13px] leading-relaxed pointer-events-none" style={{ minWidth: 190 }}>
          <div className="text-muted">{new Date(hc.openTimeMs).toISOString().replace("T", " ").slice(0, 16)} UTC</div>
          <div>
            O {fmt(hc.open)} · H {fmt(hc.high)}
          </div>
          <div>
            L {fmt(hc.low)} · C <span className={hc.close >= hc.open ? "bull" : "bear"}>{fmt(hc.close)}</span>
          </div>
          <div className="text-muted">Vol {hc.volume.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
        </div>
      )}
    </div>
  );
}
