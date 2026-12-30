/**
 * What a developing setup would look like if its unfinished candle closed at the current price. It is a look
 * ahead for the page only: it is kept in memory, never judged and never published, because a condition that
 * holds inside a candle can be gone when the candle closes.
 */
import type { Timeframe } from "@/lib/config";
import { formingCandle } from "@/lib/stream/candleStream";
import { getCandles } from "./candles";
import { analyzeFrame } from "./frame";
import { analyzeMultiTimeframe } from "./mtf";
import { getEffectiveSettings } from "./presets";
import type { SetupView } from "./setups";
import { evaluateCandidate } from "./signal";

export type Preview = { met: number; of: number; missing: string[]; full: boolean; at: number; closesAt: number };
/** Each one reads a chart again, so only the closest setups get it. */
export const PREVIEWS = 12;
const EVERY_MS = 60_000;

const g = globalThis as typeof globalThis & { __previews?: { at: number; busy: boolean; list: Map<string, Preview> } };
const state = () => (g.__previews ??= { at: 0, busy: false, list: new Map() });
export const previewKey = (s: Pick<SetupView, "symbol" | "timeframe" | "direction">) => `${s.symbol}:${s.timeframe}:${s.direction}`;

export function previewOf(s: Pick<SetupView, "symbol" | "timeframe" | "direction">, now = Date.now()): Preview | null {
  const p = state().list.get(previewKey(s));
  return p && now < p.closesAt && now - p.at < 3 * EVERY_MS ? p : null;
}

export async function previewSetup(s: Pick<SetupView, "symbol" | "timeframe" | "direction">, now = Date.now()): Promise<Preview | null> {
  const tf = s.timeframe as Timeframe;
  if (tf !== "15m") return null; // the socket carries this timeframe
  const settings = await getEffectiveSettings(tf);
  const closed = await getCandles(s.symbol, tf, settings.candlesPerTimeframe[tf]);
  const live = formingCandle(closed.provider, s.symbol, now);
  const last = closed.candles.at(-1);
  if (!live || closed.stale || !last || live.candle.openTimeMs !== last.closeTimeMs + 1) return null;
  const mtf = await analyzeMultiTimeframe(s.symbol, settings);
  if (mtf.provider !== closed.provider) return null;
  const analyses = { ...mtf.analyses, [tf]: analyzeFrame([...closed.candles.slice(1), live.candle], tf, settings) };
  const rec = evaluateCandidate(tf, s.direction, { ...mtf, analyses }, settings, { symbol: s.symbol, tickSize: 0, pricePrecision: 8 });
  const chart = rec.gates.filter((x) => !/^(Data|Stop|Reward|Minimum)/.test(x.name));
  return { met: chart.filter((x) => x.pass).length, of: chart.length, missing: rec.gates.filter((x) => !x.pass).map((x) => x.name), full: rec.setup, at: now, closesAt: live.candle.closeTimeMs };
}

/** Renews the previews in the background, once a minute at most and only while someone asks. */
export function renewPreviews(setups: SetupView[], now = Date.now()): void {
  const st = state();
  if (st.busy || now - st.at < EVERY_MS) return;
  st.busy = true;
  st.at = now;
  void (async () => {
    const list = new Map<string, Preview>();
    for (const s of setups.slice(0, PREVIEWS)) {
      const p = await previewSetup(s).catch(() => null);
      if (p) list.set(previewKey(s), p);
      await new Promise((r) => setTimeout(r, 0)); // lets prices and requests through in between
    }
    st.list = list;
  })().finally(() => {
    st.busy = false;
  });
}
