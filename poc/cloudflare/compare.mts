/** Reads every series the local proof of concept stored and computes it again in Node. Run: npx tsx poc/cloudflare/compare.mts [address] */
import { DEFAULT_SETTINGS, type Timeframe } from "../../src/lib/config";
import { frameOf } from "../../src/lib/engine/frame";

/**
 * Everything must be equal; only the last digits of a number may differ. The two engines round the
 * smoothing of the stochastic differently, by less than one part in ten million million.
 */
function agrees(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
    return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((k) => agrees(x[k], y[k]));
  }
  return a === b;
}

const at = process.argv[2] ?? "http://localhost:8799";
const symbols = "BTC ETH SOL XRP DOGE ADA LINK AVAX LTC DOT BCH UNI AAVE NEAR APT SUI ARB OP FIL ETC ATOM INJ TIA SEI WLD ENA PENDLE JUP HBAR TRX".split(" ");
let same = 0, different = 0, missing = 0;
for (const s of symbols) for (const tf of ["15m", "1h", "4h", "1d"] as Timeframe[]) {
  const res = await fetch(`${at}/series?id=${s}USDT:${tf}`);
  if (!res.ok) { missing++; continue; }
  const { candles, reading } = await res.json();
  if (agrees(reading, JSON.parse(JSON.stringify(frameOf("PIONEX", `${s}USDT`, tf, candles, DEFAULT_SETTINGS))))) same++;
  else different++;
}
console.log(`${same} the same, ${different} different, ${missing} missing`);
process.exit(different || missing ? 1 : 0);
