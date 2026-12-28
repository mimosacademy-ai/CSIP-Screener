/**
 * Minimal ZIP reader (no external dependency) for Binance Vision kline archives.
 * Handles stored (method 0) and deflate (method 8) entries.
 */
import { inflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; data: Buffer };

export function readZip(buf: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let off = 0;
  while (off < buf.length - 30) {
    if (buf.readUInt32LE(off) !== 0x04034b50) {
      off++;
      continue;
    }
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.toString("utf8", off + 30, off + 30 + nameLen);
    const dataStart = off + 30 + nameLen + extraLen;
    if (compSize === 0) {
      // data descriptor follows; try central-directory lookup instead
      break;
    }
    const raw = buf.subarray(dataStart, dataStart + compSize);
    try {
      entries.push({ name, data: method === 8 ? inflateRawSync(raw) : raw });
    } catch {
      /* skip unreadable entry */
    }
    off = dataStart + compSize;
  }
  if (entries.length === 0) {
    // Fall back to the central directory (reliable for streamed archives).
    for (let i = buf.length - 22; i >= 0 && i > buf.length - 70000; i--) {
      if (buf.readUInt32LE(i) !== 0x02014b50) continue;
      const method = buf.readUInt16LE(i + 10);
      const compSize = buf.readUInt32LE(i + 20);
      const nameLen = buf.readUInt16LE(i + 28);
      const extraLen = buf.readUInt16LE(i + 30);
      const commentLen = buf.readUInt16LE(i + 32);
      const localOffset = buf.readUInt32LE(i + 42);
      if (localOffset + 30 > buf.length) continue;
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const name = buf.toString("utf8", localOffset + 30, localOffset + 30 + lNameLen);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(dataStart, dataStart + compSize);
      try {
        entries.push({ name, data: method === 8 ? inflateRawSync(raw) : raw });
      } catch {
        /* skip */
      }
      i -= commentLen + extraLen + nameLen + 46;
    }
  }
  return entries;
}

/**
 * Binance Vision kline CSV -> candles.
 * Columns: open_time, open, high, low, close, volume, close_time, quote_volume,
 *          count, taker_buy_volume, taker_buy_quote_volume, ignore
 * Timestamp units are auto-detected (ms / µs / s) because Binance has used
 * different units across archive generations.
 */
export type CsvRow = { openTime: number; closeTime: number; open: number; high: number; low: number; close: number; volume: number; quoteVolume: number };

export function parseKlineCsv(text: string): CsvRow[] {
  const out: CsvRow[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const parts = t.split(",");
    if (parts.length < 8) continue;
    if (!/^\d+$/.test(parts[0])) continue; // header row
    const openTime = normalizeTs(parts[0]);
    const closeTime = normalizeTs(parts[6]);
    const open = Number(parts[1]);
    const high = Number(parts[2]);
    const low = Number(parts[3]);
    const close = Number(parts[4]);
    const volume = Number(parts[5]);
    const quoteVolume = Number(parts[7]);
    if (![openTime, closeTime, open, high, low, close].every(Number.isFinite)) continue;
    out.push({ openTime, closeTime, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0, quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0 });
  }
  out.sort((a, b) => a.openTime - b.openTime);
  return out;
}

function normalizeTs(v: string): number {
  let n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  if (n > 1e14) n = Math.floor(n / 1000); // microseconds -> ms
  else if (n > 1e11) n = n; // already ms
  else if (n < 1e11) n = n * 1000; // seconds -> ms
  return n;
}
