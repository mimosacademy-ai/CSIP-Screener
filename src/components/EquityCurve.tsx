"use client";

import { useMemo, useState } from "react";
import type { ReplayTrade } from "@/lib/engine/replay";
import { signed, utc } from "./ui";

type Point = Pick<ReplayTrade, "entryMs" | "exitMs" | "r" | "symbol" | "direction"> & { /** Said on hover in place of the trade. */ note?: string };
const W = 900;
const H = 260;
const PAD = { l: 48, r: 64, t: 14, b: 26 };

const inR = (v: number, digits: number) => signed(v, digits, "R");
/** Running total in R, or in whatever `show` writes, one step per closed trade, placed by exit time. */
export function EquityCurve({ trades, label, show = inR }: { trades: Point[]; label?: string; show?: (v: number, digits: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const model = useMemo(() => {
    const pts = [...trades]
      .sort((a, b) => a.exitMs - b.exitMs)
      .reduce<Array<{ t: number; y: number; trade: Point }>>((a, trade) => [...a, { t: trade.exitMs, y: (a.at(-1)?.y ?? 0) + trade.r, trade }], []);
    const t0 = Math.min(...trades.map((t) => t.entryMs));
    const t1 = pts[pts.length - 1].t;
    const lo = Math.min(0, ...pts.map((p) => p.y));
    const hi = Math.max(0, ...pts.map((p) => p.y));
    const raw = (hi - lo || 1) / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw)!;
    const min = Math.floor(lo / step) * step;
    const max = Math.ceil(hi / step) * step || step;
    const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
    const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - min) / (max - min)) * (H - PAD.t - PAD.b);
    const line = `M${x(t0)},${y(0)}` + pts.map((p) => `L${x(p.t).toFixed(1)},${y(p.y).toFixed(1)}`).join("");
    const dates = [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * (t1 - t0));
    return { pts, x, y, line, ticks, dates, step };
  }, [trades]);

  const { pts, x, y, line, ticks, dates, step } = model;
  const last = pts[pts.length - 1];
  const p = hover === null ? null : pts[hover];
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    pts.forEach((q, i) => {
      if (Math.abs(x(q.t) - px) < Math.abs(x(pts[best].t) - px)) best = i;
    });
    setHover(best);
  };
  return (
    <div className="relative overflow-x-auto" tabIndex={0}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[640px] h-auto" role="img" aria-label={label ?? `Running total over ${pts.length} trades, ending at ${show(last.y, 1)}`} onPointerMove={move} onPointerLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke={Math.abs(t) < 1e-9 ? "var(--faint)" : "var(--border)"} />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" fontSize="12" fill="var(--muted)">
              {show(t, step < 1 ? 1 : 0)}
            </text>
          </g>
        ))}
        {dates.map((d, i) => (
          <text key={d} x={x(d)} y={H - 6} textAnchor={i === 0 ? "start" : "middle"} fontSize="12" fill="var(--muted)">
            {new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
          </text>
        ))}
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {p && <line x1={x(p.t)} x2={x(p.t)} y1={PAD.t} y2={H - PAD.b} stroke="var(--faint)" />}
        <circle cx={x((p ?? last).t)} cy={y((p ?? last).y)} r="4.5" fill="var(--accent)" stroke="var(--panel)" strokeWidth="2" />
        {!p && (
          <text x={x(last.t) + 10} y={y(last.y) + 4} fontSize="13" fontWeight="600" fill="var(--text)">
            {show(last.y, 1)}
          </text>
        )}
      </svg>
      {p && (
        <div className="absolute top-2 pointer-events-none panel-2 px-3 py-2 text-note" style={x(p.t) > W / 2 ? { left: "6%" } : { right: "8%" }}>
          <div className="font-semibold">{show(p.y, 1)}{p.trade.note ? "" : " in total"}</div>
          <div className="text-muted">
            {p.trade.note ?? `${p.trade.symbol.replace("USDT", "")} ${p.trade.direction.toLowerCase()} closed ${show(p.trade.r, 2)}`}
          </div>
          {!p.trade.note && <div className="text-muted">{utc(p.t)} UTC</div>}
        </div>
      )}
    </div>
  );
}
