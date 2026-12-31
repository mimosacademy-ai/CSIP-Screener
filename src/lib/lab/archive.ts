/**
 * Candles from Binance's public archive of USD-M futures (data.binance.vision). It is a store of files made for this:
 * no key, no request weight and no connection to the trading API, so research never costs the scanner anything.
 *
 * Delisted pairs are still in it. The pairs of a month are chosen by the volume of the month before, so a study does
 * not quietly leave out the ones that died.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";
import type { CandleLike } from "@/lib/indicators/core";
import { marketOf } from "@/lib/markets";
import { NOT_CRYPTO } from "./not-crypto";

/** The bucket behind data.binance.vision, which also lists its files. */
const BASE = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision";
const ROOT = "data/futures/um";
const DAY = 86_400_000;

/** The one file inside an archive, checked against its own checksum. */
export function unzipOne(zip: Buffer): Buffer {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  const dir = zip.readUInt32LE(end + 16);
  if (zip.readUInt32LE(dir) !== 0x02014b50) throw new Error("the zip directory is damaged");
  const method = zip.readUInt16LE(dir + 10), crc = zip.readUInt32LE(dir + 16), packed = zip.readUInt32LE(dir + 20), at = zip.readUInt32LE(dir + 42);
  const from = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  const body = zip.subarray(from, from + packed);
  const out = method === 0 ? Buffer.from(body) : method === 8 ? inflateRawSync(body) : null;
  if (!out) throw new Error(`zip method ${method} is not supported`);
  if (crc32(out) !== crc) throw new Error("the checksum does not match");
  return out;
}

/** Rows of a kline file. Some have a header, some do not. */
export function parseKlines(csv: string): Array<CandleLike & { volume: number; turnover: number }> {
  const out: Array<CandleLike & { volume: number; turnover: number }> = [];
  for (const line of csv.split("\n")) {
    if (!line || line.charCodeAt(0) > 57) continue;
    const c = line.split(",");
    const n = c.slice(0, 8).map(Number);
    if (n.length < 8 || n.some((x) => !Number.isFinite(x)) || n[2] < n[3] || n[3] <= 0) throw new Error("a candle in the file makes no sense");
    out.push({ openTimeMs: n[0], open: n[1], high: n[2], low: n[3], close: n[4], volume: n[5], closeTimeMs: n[6], turnover: n[7] });
  }
  return out;
}

async function get(url: string): Promise<Buffer | null> {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (err) {
      if (k >= 4) throw new Error(`${url}: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** k));
    }
  }
}

/** One file, from disk when it was fetched before. A file that does not exist is remembered only when `settled`. */
async function file(cache: string, path: string, settled: boolean): Promise<Buffer | null> {
  const local = `${cache}/${path.replaceAll("/", "_")}`;
  if (existsSync(local)) {
    const b = readFileSync(local);
    return b.length ? b : null;
  }
  const b = await get(`${BASE}/${path}`);
  if (b || settled) {
    mkdirSync(cache, { recursive: true });
    writeFileSync(`${local}.part`, b ?? Buffer.alloc(0));
    renameSync(`${local}.part`, local);
  }
  return b;
}

export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const monthStart = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
export const nextMonth = (m: string) => monthOf(monthStart(m) + 32 * DAY);
export function monthsBetween(fromMs: number, toMs: number): string[] {
  const out: string[] = [];
  for (let m = monthOf(fromMs); monthStart(m) < toMs; m = nextMonth(m)) out.push(m);
  return out;
}

/** Closed candles of a pair. Whole months where the archive has them, single days for the month still running. */
export const archiveCandles = (cache: string, symbol: string, tf: string, fromMs: number, toMs: number): Promise<CandleLike[]> => archiveRows(cache, symbol, tf, fromMs, toMs, parseKlines);

/** The same files, for a reader that needs other columns of them. */
export async function archiveRows<R extends { openTimeMs: number }>(cache: string, symbol: string, tf: string, fromMs: number, toMs: number, parse: (csv: string) => R[]): Promise<R[]> {
  const parts = await inParallel(monthsBetween(fromMs, toMs), 8, async (m) => {
    const end = monthStart(nextMonth(m));
    const whole = await file(cache, `${ROOT}/monthly/klines/${symbol}/${tf}/${symbol}-${tf}-${m}.zip`, Date.now() - end > 10 * DAY);
    if (whole) return parse(unzipOne(whole).toString("latin1"));
    if (Date.now() - end >= 10 * DAY) return [];
    const days: number[] = [];
    for (let d = Math.max(monthStart(m), Math.floor(fromMs / DAY) * DAY); d < Math.min(toMs, end, Date.now()); d += DAY) days.push(d);
    return (await inParallel(days, 8, async (d) => {
      const one = await file(cache, `${ROOT}/daily/klines/${symbol}/${tf}/${symbol}-${tf}-${dayOf(d)}.zip`, false);
      return one ? parse(unzipOne(one).toString("latin1")) : [];
    })).flat();
  });
  const out = parts.flat();
  return out.filter((c) => c.openTimeMs >= fromMs && c.openTimeMs < toMs);
}

/** Funding paid in a month, or null while its file is not published. That happens after the month ends. */
export async function archiveFunding(cache: string, symbol: string, month: string): Promise<Array<{ atMs: number; rate: number }> | null> {
  const z = await file(cache, `${ROOT}/monthly/fundingRate/${symbol}/${symbol}-fundingRate-${month}.zip`, false);
  if (!z) return null;
  const rows = unzipOne(z).toString("latin1").split("\n").filter((l) => l && l.charCodeAt(0) <= 57).map((l) => l.split(",").map(Number));
  if (rows.some((r) => !Number.isFinite(r[0]) || !Number.isFinite(r[2]))) throw new Error("a funding row makes no sense");
  return rows.map((r) => ({ atMs: r[0], rate: r[2] }));
}

/** Runs of candles without a hole. A pair that was taken off and came back is not one series. */
export function unbroken(candles: CandleLike[], stepMs: number): CandleLike[][] {
  const out: CandleLike[][] = [];
  for (const c of candles) {
    const run = out.at(-1);
    if (run && c.openTimeMs === (run.at(-1) as CandleLike).openTimeMs + stepMs) run.push(c);
    else out.push([c]);
  }
  return out;
}

/** Every USDT pair the archive has. */
export async function archivePairs(): Promise<string[]> {
  const out: string[] = [];
  for (let marker = ""; ; ) {
    const page = (await get(`${BASE}/?delimiter=/&prefix=${ROOT}/monthly/klines/&marker=${encodeURIComponent(marker)}`))?.toString("utf8") ?? "";
    const found = [...page.matchAll(/<Prefix>data\/futures\/um\/monthly\/klines\/([^/<]+)\/<\/Prefix>/g)].map((m) => m[1]);
    out.push(...found);
    if (!page.includes("<IsTruncated>true</IsTruncated>") || !found.length) break;
    marker = `${ROOT}/monthly/klines/${found.at(-1)}/`;
  }
  return out.filter((s) => /^[A-Z0-9]+USDT$/.test(s));
}

/** The months for which the archive has daily candles of a pair. Asked once, so that thousands of files that do not exist are never asked for. */
async function monthsOf(symbol: string): Promise<Set<string>> {
  const page = (await get(`${BASE}/?prefix=${ROOT}/monthly/klines/${symbol}/1d/`))?.toString("utf8") ?? "";
  return new Set([...page.matchAll(/-1d-(\d{4}-\d{2})\.zip<\/Key>/g)].map((m) => m[1]));
}

/** Tied to the dollar, or an index of other pairs. The scanner leaves the same kinds out. */
const NOT_A_COIN = /^(USDC|BUSD|TUSD|FDUSD|USDP|DAI|USDE|USD1|RLUSD|XUSD|USTC|BTCDOM|DEFI|FOOTBALL|BLUEBIRD|ALL|EUR|GBP|AUD)USDT$/;
const isCoin = (symbol: string) => !NOT_A_COIN.test(symbol) && marketOf(symbol) === "crypto" && !NOT_CRYPTO.has(symbol.slice(0, -4));

/** The most traded pairs of each month by the volume of the month before, which is all that was known then. */
export async function monthlyUniverse(cache: string, months: string[], size: number, only: (symbol: string) => boolean = () => true): Promise<Record<string, string[]>> {
  const symbols = (await archivePairs()).filter((s) => isCoin(s) && only(s));
  const has = new Map(await inParallel(symbols, 32, async (s) => [s, await monthsOf(s)] as const));
  const out: Record<string, string[]> = {};
  for (const m of months) {
    const before = monthOf(monthStart(m) - DAY);
    const volume = await inParallel(symbols.filter((s) => has.get(s)?.has(before)), 32, async (s) => {
      const z = await file(cache, `${ROOT}/monthly/klines/${s}/1d/${s}-1d-${before}.zip`, false);
      if (!z) return { s, v: 0 };
      const days = parseKlines(unzipOne(z).toString("latin1"));
      // The scanner wants thirty days of listing before it gives a signal.
      return { s, v: days.length < 28 ? 0 : days.reduce((a, d) => a + d.turnover, 0) };
    });
    out[m] = volume.filter((x) => x.v > 0).sort((a, b) => b.v - a.v).slice(0, size).map((x) => x.s);
  }
  return out;
}

export async function inParallel<A, B>(list: A[], width: number, work: (a: A, i: number) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await work(list[i], i);
    }
  }));
  return out;
}
