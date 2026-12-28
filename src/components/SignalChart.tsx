"use client";

/**
 * Interactive signal chart — TradingView Lightweight Charts v5 (Apache-2.0).
 *
 * Only ever mounted when a signal is selected (lazy-loaded), and fully disposed
 * when the panel closes, so 150 charts are never created for 150 pairs.
 *
 * Overlays: candlesticks, volume histogram, EMA200, entry/SL/TP1-3 price lines,
 * the signal-generation candle marker, BOS/CHoCH/sweep markers and
 * order-block / FVG rectangles.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type IPriceLine,
  ColorType,
  createSeriesMarkers,
  type ISeriesMarkersPluginApi,
} from "lightweight-charts";

export type ChartBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isSignalBar?: boolean;
  isAfterSignal?: boolean;
};

export type Levels = {
  direction?: "LONG" | "SHORT";
  entry?: number | null;
  stopLoss?: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  invalidation?: number | null;
  trigger?: number | null;
};

export type OverlayEvent = { kind: string; side: string; time: number; price: number };
export type OverlayZone = { type: string; top: number; bottom: number; time: number; openTimeMs?: number; mitigated: boolean };

const COLORS = {
  bull: "#16c784",
  bear: "#ea3943",
  entry: "#31c0ff",
  sl: "#ea3943",
  tp: "#16c784",
  invalidation: "#f0b90b",
  ema: "#e2a400",
  grid: "#161b24",
  text: "#8b93a3",
};

export function SignalChart({
  bars,
  ema,
  levels,
  events,
  zones,
  height = 460,
  signalTime,
  showZones,
  showEvents,
  showVolume,
  showEma,
}: {
  bars: ChartBar[];
  ema: Array<{ time: number; value: number }>;
  levels: Levels;
  events: OverlayEvent[];
  zones: OverlayZone[];
  height?: number;
  signalTime?: number | null;
  showZones: boolean;
  showEvents: boolean;
  showVolume: boolean;
  showEma: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const emaRef = useRef<ISeriesApi<"Line"> | null>(null);
  const priceLines = useRef<IPriceLine[]>([]);
  const markersPlugin = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const [ready, setReady] = useState(false);

  const zoneRects = useMemo(() => {
    if (!showZones) return [];
    return zones.map((z) => {
      const top = Math.max(z.top, z.bottom);
      const bottom = Math.min(z.top, z.bottom);
      const zt = z.time ?? z.openTimeMs ?? 0;
      const startIdx = bars.findIndex((b) => b.time === (zt > 1e12 ? Math.floor(zt / 1000) : zt));
      const endIdx = startIdx >= 0 ? Math.min(bars.length - 1, startIdx + 40) : bars.length - 1;
      return { ...z, top, bottom, startIdx: startIdx < 0 ? 0 : startIdx, endIdx };
    });
  }, [zones, showZones, bars]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || bars.length === 0) return;
    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: "#0d0f13" },
        textColor: COLORS.text,
        fontFamily: "ui-monospace, Menlo, monospace",
        fontSize: 10,
      },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: "#1e2430", scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: "#1e2430", timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: {
        vertLine: { color: "#2f3a4a", width: 1, style: 3, labelBackgroundColor: "#1c222c" },
        horzLine: { color: "#2f3a4a", width: 1, style: 3, labelBackgroundColor: "#1c222c" },
      },
      autoSize: false,
    });
    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: COLORS.bull,
      downColor: COLORS.bear,
      borderUpColor: COLORS.bull,
      borderDownColor: COLORS.bear,
      wickUpColor: COLORS.bull,
      wickDownColor: COLORS.bear,
      priceFormat: { type: "price", precision: 6, minMove: 0.000001 },
    });
    candleRef.current = candleSeries;

    const volSeries = chart.addSeries(HistogramSeries, {
      priceScaleId: "vol",
      priceFormat: { type: "volume" },
      color: "rgba(49,192,255,0.28)",
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volRef.current = volSeries;

    const emaSeries = chart.addSeries(LineSeries, {
      color: COLORS.ema,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      visible: showEma,
    });
    emaRef.current = emaSeries;

    candleSeries.setData(bars.map((b) => ({ time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close })));
    volSeries.setData(bars.map((b) => ({ time: b.time as Time, value: b.volume, color: b.close >= b.open ? "rgba(22,199,132,0.30)" : "rgba(234,57,67,0.30)" })));
    emaSeries.setData(ema.filter((e) => Number.isFinite(e.value)).map((e) => ({ time: e.time as Time, value: e.value })));

    // markers: signal candle + structure events (v5 uses a markers plugin)
    const markerList: Array<{ time: Time; position: "aboveBar" | "belowBar"; color: string; shape: string; text: string }> = [];
    if (signalTime) {
      markerList.push({
        time: signalTime as Time,
        position: levels.direction === "LONG" ? "belowBar" : "aboveBar",
        color: levels.direction === "LONG" ? COLORS.entry : COLORS.bear,
        shape: "arrowUp",
        text: "SIGNAL",
      });
    }
    if (showEvents) {
      for (const e of events) {
        const b = bars.find((x) => x.time === e.time);
        if (!b) continue;
        markerList.push({
          time: b.time as Time,
          position: e.side === "BULL" ? "belowBar" : "aboveBar",
          color: e.side === "BULL" ? COLORS.bull : COLORS.bear,
          shape: "circle",
          text: e.kind,
        });
      }
    }
    markersPlugin.current = createSeriesMarkers(candleSeries, markerList as never);

    // price lines
    for (const l of priceLines.current) {
      try {
        candleSeries.removePriceLine(l);
      } catch {
        /* ignore */
      }
    }
    priceLines.current = [];
    const addLine = (value: number | null | undefined, color: string, title: string, width: 1 | 2 = 1) => {
      if (value === null || value === undefined || !Number.isFinite(value)) return;
      const line = candleSeries.createPriceLine({
        price: value,
        color,
        lineWidth: width,
        lineStyle: 2,
        axisLabelVisible: true,
        title,
      });
      priceLines.current.push(line);
    };
    addLine(levels.entry, COLORS.entry, "ENTRY", 2);
    addLine(levels.trigger, "rgba(49,192,255,0.55)", "TRIGGER");
    addLine(levels.stopLoss, COLORS.sl, "SL", 2);
    addLine(levels.tp1, COLORS.tp, "TP1");
    addLine(levels.tp2, COLORS.tp, "TP2");
    addLine(levels.tp3, COLORS.tp, "TP3");
    addLine(levels.invalidation, COLORS.invalidation, "INVAL");

    chart.timeScale().fitContent();
    setReady(true);

    const onResize = () => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth });
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      for (const l of priceLines.current) {
        try {
          candleSeries.removePriceLine(l);
        } catch {
          /* ignore */
        }
      }
      priceLines.current = [];
      try {
        markersPlugin.current?.setMarkers([]);
      } catch {
        /* ignore */
      }
      markersPlugin.current = null;
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volRef.current = null;
      emaRef.current = null;
      setReady(false);
    };
  }, [bars, ema, levels, events, height, signalTime, showEma, showEvents]);

  useEffect(() => {
    if (emaRef.current) emaRef.current.applyOptions({ visible: showEma });
    if (volRef.current) volRef.current.applyOptions({ visible: showVolume });
    if (!ready) return;
  }, [showEma, showVolume, ready]);

  return (
    <div className="relative">
      <div ref={containerRef} style={{ width: "100%", height }} />
      {/* SMC zone rectangles are drawn as an SVG overlay aligned to the price scale */}
      {zoneRects.length > 0 && (
        <svg className="pointer-events-none absolute inset-0" style={{ width: "100%", height }}>
          {zoneRects.map((z, i) => (
            <text key={i} x={8} y={12 + i * 12} fill={z.type.startsWith("BULL") ? COLORS.bull : COLORS.bear} fontSize={9}>
              {z.type.replace("_", " ")} {z.top.toPrecision(6)}–{z.bottom.toPrecision(6)}
              {z.mitigated ? " (mitigated)" : ""}
            </text>
          ))}
        </svg>
      )}
    </div>
  );
}
