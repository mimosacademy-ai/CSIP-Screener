"use client";

/**
 * Oscillator panels: WaveTrend (VuManChu), MACD, ASI(10).
 * Rendered lazily and only for the selected signal — never per table row.
 * All series values come from the recorded snapshot at the signal bar.
 */
import { useMemo } from "react";

const W = 900;
const H = 130;

function buildPath(values: Array<{ time: number; value: number }>, zero?: number) {
  const nums = values.map((v) => v.value).filter((v) => Number.isFinite(v));
  if (!nums.length) return null;
  const rawMin = Math.min(...nums, zero ?? Infinity);
  const rawMax = Math.max(...nums, zero ?? -Infinity);
  let min = Math.min(rawMin, 0);
  let max = Math.max(rawMax, 0);
  const span = max - min || 1;
  min -= span * 0.1;
  max += span * 0.1;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * (W - 46) + 2;
  const y = (v: number) => ((1 - (v - min) / (max - min)) * (H - 22) + 6);
  return { x, y, min, max };
}

export function OscillatorPanel({
  title,
  series,
  zeroLine = 0,
  bands,
  signalTime,
  colorA = "var(--accent)",
  colorB = "var(--pending)",
  histogram,
  signalValue,
  legend,
}: {
  title: string;
  series: Array<{ time: number; value: number }>;
  zeroLine?: number;
  bands?: Array<{ value: number; label: string }>;
  signalTime?: number | null;
  colorA?: string;
  colorB?: string;
  histogram?: Array<{ time: number; value: number }>;
  signalValue?: number | null;
  legend?: string;
}) {
  const model = useMemo(() => buildPath(series, zeroLine), [series, zeroLine]);
  if (!model) return <div className="p-3 text-muted text-note">{title}: no data</div>;
  const { x, y } = model;
  const path = series
    .map((v, i) => (Number.isFinite(v.value) ? `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v.value).toFixed(1)}` : ""))
    .filter(Boolean)
    .join(" ");
  const signalIdx = signalTime ? series.findIndex((s) => s.time === signalTime) : -1;
  const histMax = histogram?.length ? Math.max(...histogram.map((h) => Math.abs(h.value))) || 1 : 1;
  const zeroY = y(zeroLine);

  return (
    <div className="panel-2 p-2">
      <div className="flex items-baseline gap-3 mb-1">
        <span className="text-note text-muted">{title}</span>
        {signalValue !== null && signalValue !== undefined && Number.isFinite(signalValue) && (
          <span className="text-note">At the signal: {signalValue.toPrecision(6)}</span>
        )}
        {legend && <span className="text-note text-muted ml-auto">{legend}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
        {bands?.map((b, i) => (
          <g key={`b${i}`}>
            <line x1={0} x2={W - 44} y1={y(b.value)} y2={y(b.value)} stroke="var(--border)" strokeDasharray="3 3" strokeWidth={0.8} />
            <text x={W - 42} y={y(b.value) + 3} fill="var(--muted)" fontSize={9}>
              {b.label}
            </text>
          </g>
        ))}
        <line x1={0} x2={W - 44} y1={zeroY} y2={zeroY} stroke="var(--faint)" strokeWidth={0.8} />
        {histogram?.map((h, i) => {
          const yy = y(zeroLine);
          const hv = y(h.value);
          const hgt = Math.abs(hv - yy);
          return (
            <rect
              key={`h${i}`}
              x={x(i) - Math.max(0.6, (W - 46) / histogram.length / 2)}
              y={Math.min(yy, hv)}
              width={Math.max(1, (W - 46) / histogram.length)}
              height={Math.max(0.5, hgt)}
              fill={h.value >= 0 ? "var(--bull)" : "var(--bear)"}
              opacity={Math.abs(h.value) / histMax > 0.66 ? 0.6 : 0.35}
            />
          );
        })}
        <path d={path} fill="none" stroke={colorA} strokeWidth={1.4} />
        <text x={W - 42} y={zeroY + 3} fill="var(--muted)" fontSize={9}>
          {zeroLine}
        </text>
        {signalIdx >= 0 && (
          <g>
            <line x1={x(signalIdx)} x2={x(signalIdx)} y1={0} y2={H - 16} stroke="var(--pending)" strokeWidth={1} strokeDasharray="3 2" />
            <text x={x(signalIdx) + 3} y={H - 4} fill="var(--pending)" fontSize={9}>
              Signal
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

export function WaveTrendPanel({
  wt1,
  wt2,
  signalTime,
  wt1Val,
  wt2Val,
  obLevel,
  osLevel,
}: {
  wt1: Array<{ time: number; value: number }>;
  wt2: Array<{ time: number; value: number }>;
  signalTime?: number | null;
  wt1Val: number | null;
  wt2Val: number | null;
  obLevel: number;
  osLevel: number;
}) {
  const model = useMemo(() => {
    const all = [...wt1, ...wt2].map((v) => v.value).filter(Number.isFinite);
    if (!all.length) return null;
    let min = Math.min(...all, osLevel);
    let max = Math.max(...all, obLevel);
    const span = max - min || 1;
    min -= span * 0.12;
    max += span * 0.12;
    const x = (i: number) => (i / Math.max(1, wt1.length - 1)) * (W - 46) + 2;
    const y = (v: number) => (1 - (v - min) / (max - min)) * (H - 22) + 6;
    return { x, y };
  }, [wt1, wt2, obLevel, osLevel]);
  if (!model) return <div className="p-3 text-muted text-note">WaveTrend: no data</div>;
  const { x, y } = model;
  const p1 = wt1.map((v, i) => (Number.isFinite(v.value) ? `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v.value).toFixed(1)}` : "")).filter(Boolean).join(" ");
  const p2 = wt2.map((v, i) => (Number.isFinite(v.value) ? `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v.value).toFixed(1)}` : "")).filter(Boolean).join(" ");
  const signalIdx = signalTime ? wt1.findIndex((s) => s.time === signalTime) : -1;

  return (
    <div className="panel-2 p-2">
      <div className="flex items-baseline gap-3 mb-1">
        <span className="text-note text-muted">WaveTrend (WT1 / WT2)</span>
        <span className="text-note">WT1 {wt1Val?.toFixed(2) ?? "—"}, WT2 {wt2Val?.toFixed(2) ?? "—"}</span>
        <span className="text-note text-muted ml-auto">Overbought {obLevel}, oversold {osLevel}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
        <rect x={0} y={y(obLevel)} width={W - 44} height={Math.max(0, y(osLevel) - y(obLevel))} fill="var(--accent)" fillOpacity={0.08} />
        <line x1={0} x2={W - 44} y1={y(0)} y2={y(0)} stroke="var(--faint)" strokeWidth={0.8} />
        <line x1={0} x2={W - 44} y1={y(obLevel)} y2={y(obLevel)} stroke="var(--border)" strokeDasharray="3 3" />
        <line x1={0} x2={W - 44} y1={y(osLevel)} y2={y(osLevel)} stroke="var(--border)" strokeDasharray="3 3" />
        <path d={p1} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
        <path d={p2} fill="none" stroke="var(--pending)" strokeWidth={1.2} opacity={0.9} />
        <text x={W - 42} y={y(obLevel) + 3} fill="var(--muted)" fontSize={9}>
          {obLevel}
        </text>
        <text x={W - 42} y={y(osLevel) + 3} fill="var(--muted)" fontSize={9}>
          {osLevel}
        </text>
        <text x={W - 42} y={y(0) + 3} fill="var(--muted)" fontSize={9}>
          0
        </text>
        {signalIdx >= 0 && (
          <g>
            <line x1={x(signalIdx)} x2={x(signalIdx)} y1={0} y2={H - 16} stroke="var(--pending)" strokeWidth={1} strokeDasharray="3 2" />
            <circle cx={x(signalIdx)} cy={y(wt1[signalIdx]?.value ?? 0)} r={3} fill="var(--pending)" />
            <text x={x(signalIdx) + 3} y={H - 4} fill="var(--pending)" fontSize={9}>
              Signal
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}
