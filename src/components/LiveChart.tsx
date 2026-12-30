"use client";

/** Candles that move with the live price, with the levels of a plan or an open trade. Times are the visitor's own. */
import { useEffect, useRef } from "react";
import { type AutoscaleInfo, CandlestickSeries, ColorType, createChart, type IChartApi, type IPriceLine, type ISeriesApi, LineSeries, type Time } from "lightweight-charts";
import { addPrice, type Bar } from "@/lib/livetrade";

export type Line = { price: number; tone: "entry" | "stop" | "target"; title: string };

/** The chart library writes times in UTC, so they are moved to the visitor's clock first. */
const local = (seconds: number) => (seconds - new Date(seconds * 1000).getTimezoneOffset() * 60) as Time;
const onChart = (b: Bar) => ({ ...b, time: local(b.time) });

export function LiveChart({ bars, ema, price, stepMs, tickSize, lines }: { bars: Bar[]; ema: Array<{ time: number; value: number }>; price: number | null; stepMs: number; tickSize: number; lines: Line[] }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const average = useRef<ISeriesApi<"Line"> | null>(null);
  const drawn = useRef<IPriceLine[]>([]);
  const last = useRef<Bar | null>(null);
  const levels = useRef<number[]>([]);

  // One chart for as long as the pair and the timeframe stay: new prices must not undo the visitor's zoom.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const css = getComputedStyle(document.documentElement);
    const c = (name: string) => css.getPropertyValue(`--${name}`).trim();
    const made = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: c("panel") }, textColor: c("muted"), fontFamily: "Archivo, system-ui, sans-serif", fontSize: 12 },
      grid: { vertLines: { color: c("rule") }, horzLines: { color: c("rule") } },
      rightPriceScale: { borderColor: c("border") },
      timeScale: { borderColor: c("border"), timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    candles.current = made.addSeries(CandlestickSeries, {
      upColor: c("bull"), downColor: c("bear"), borderVisible: false, wickUpColor: c("bull"), wickDownColor: c("bear"),
      priceFormat: { type: "price", precision: Math.max(0, Math.ceil(-Math.log10(tickSize) - 1e-9)), minMove: tickSize },
      // A stop that is off the chart cannot be judged, so levels near the candles are kept in sight. Far ones, such as a half-typed number, would flatten them.
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original();
        if (!info?.priceRange) return info;
        const { minValue, maxValue } = info.priceRange;
        const near = levels.current.filter((v) => v > minValue - (maxValue - minValue) && v < maxValue + (maxValue - minValue));
        return { ...info, priceRange: { minValue: Math.min(minValue, ...near), maxValue: Math.max(maxValue, ...near) } };
      },
    });
    average.current = made.addSeries(LineSeries, { color: c("pending"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    chart.current = made;
    return () => {
      made.remove();
      chart.current = candles.current = average.current = null;
      drawn.current = [];
      last.current = null;
    };
  }, [tickSize]);

  useEffect(() => {
    const first = last.current === null;
    candles.current?.setData(bars.map(onChart));
    average.current?.setData(ema.map((e) => ({ time: local(e.time), value: e.value })));
    last.current = bars.at(-1) ?? null;
    if (first) chart.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 90), to: bars.length + 6 });
  }, [bars, ema, tickSize]);

  useEffect(() => {
    if (price === null || !last.current) return;
    const next = addPrice(last.current, price, Date.now(), stepMs);
    if (!next) return;
    last.current = next;
    candles.current?.update(onChart(next));
  }, [price, stepMs, bars]);

  // Text, so that a new array with the same levels does not redraw them every second.
  const wanted = JSON.stringify(lines);
  useEffect(() => {
    const series = candles.current;
    if (!series) return;
    for (const l of drawn.current) series.removePriceLine(l);
    levels.current = (JSON.parse(wanted) as Line[]).map((l) => l.price);
    const css = getComputedStyle(document.documentElement);
    const color = { entry: "--accent", stop: "--bear", target: "--bull" };
    drawn.current = (JSON.parse(wanted) as Line[]).map((l) => series.createPriceLine({ price: l.price, title: l.title, color: css.getPropertyValue(color[l.tone]).trim(), lineWidth: 2, lineStyle: 2, axisLabelVisible: true }));
  }, [wanted, tickSize]);

  return <div ref={box} className="live-chart" role="img" aria-label="Carta candle dengan harga masa nyata" />;
}
