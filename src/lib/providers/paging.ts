import type { Timeframe } from "@/lib/config";
import { type Candle, validateCandles } from "./types";

export type KlineArgs = { symbol: string; tf: Timeframe; startMs?: number; endMs?: number; limit: number };

/**
 * Reads candles from the newest back to `startMs`, or until there are `limit` of them. `ask` returns
 * up to `count` bars that open at or before `endMs`, in any order; without `endMs` the newest ones.
 */
export async function readBack(args: KlineArgs, pageSize: (endMs: number | undefined) => number, ask: (endMs: number | undefined, count: number) => Promise<Candle[]>): Promise<Candle[]> {
  const bars = new Map<number, Candle>();
  let end = args.endMs;
  while (bars.size < args.limit) {
    const count = Math.min(pageSize(end), args.limit - bars.size);
    const rows = await ask(end, count);
    const before = bars.size;
    for (const c of rows) bars.set(c.openTimeMs, c);
    if (bars.size === before || rows.length < count) break;
    const oldest = rows.reduce((a, c) => Math.min(a, c.openTimeMs), Infinity);
    if (args.startMs !== undefined && oldest <= args.startMs) break;
    end = oldest - 1;
  }
  const sorted = [...bars.values()]
    .filter((c) => (args.startMs === undefined || c.openTimeMs >= args.startMs) && (args.endMs === undefined || c.openTimeMs <= args.endMs))
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  return validateCandles(sorted.slice(-args.limit), args.tf);
}

/** Decimals of a price step such as "0.001". */
export const decimalsIn = (step: string): number => {
  const [digits, power] = step.toLowerCase().split("e-");
  return (digits.split(".")[1] ?? "").replace(/0+$/, "").length + Number(power ?? 0);
};
