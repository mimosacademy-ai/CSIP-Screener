/** The indicator values the screener shows for one frame, taken from the strategy's own reading. */
import type { Direction, Timeframe } from "@/lib/config";
import type { ScreenReading } from "@/lib/types";
import type { MtfResult } from "./mtf";

type Dated = { side: Direction; age: number };
const SIDES = ["LONG", "SHORT"] as const;
const newest = <T extends Dated>(list: T[]): T | null => [...list].sort((a, b) => a.age - b.age)[0] ?? null;

export function screenReading(mtf: MtfResult, tf: Timeframe): ScreenReading | null {
  const a = mtf.analyses[tf];
  const row = mtf.rows.find((r) => r.tf === tf);
  if (!a || !row) return null;
  const { LONG, SHORT } = a.legs;
  const dir = (long: boolean, short: boolean) => (long ? 1 : short ? -1 : 0);
  const triggers = SIDES.flatMap((side) => {
    const v = a.legs[side].vmc;
    return v.trigger && v.age !== null ? [{ side, age: v.age, trigger: v.trigger }] : [];
  });
  const signals = SIDES.flatMap((side) => {
    const age = a.legs[side].smc.age;
    return age === null ? [] : [{ side, age }];
  });
  const divergence = newest(triggers.filter((t) => t.trigger === "DIVERGENCE"));
  return {
    trend: row.direction === "BULLISH" || row.direction === "BEARISH" ? row.direction : "NEUTRAL",
    frames: Object.fromEntries(mtf.rows.map((r) => [r.tf, r.direction])),
    ema: { side: a.emaSide, distancePct: a.emaSide === 0 ? null : row.ema200.distancePct },
    smc: { structure: row.smc.lastStructure, signal: newest(signals) },
    wt: { wt1: LONG.vmc.wt1, wt2: LONG.vmc.wt2 },
    cipher: newest(triggers),
    divergence: divergence && { side: divergence.side, age: divergence.age },
    macd: dir(LONG.macd.agrees, SHORT.macd.agrees),
    asi: dir(LONG.asi.agrees, SHORT.asi.agrees),
    atrPct: LONG.atrPct,
    closeTimeMs: a.closeTimeMs,
  };
}
