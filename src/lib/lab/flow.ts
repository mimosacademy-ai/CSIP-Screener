/**
 * Watches one rule from the study of new signal sources (31 December 2026) on candles that did not exist when it was
 * found: pairs that takers bought most over a week, against those they sold most. It passed on the sealed years, but
 * not on less traded pairs, so only time can settle it.
 *
 * Nothing here gives a signal, changes one, or trades. It writes down each day's basket and later what became of it.
 * The rule is frozen: a number changed here starts a new record.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { archiveFunding, archiveRows, inParallel, monthlyUniverse, monthOf, monthsBetween, monthStart } from "./archive";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const FLOW_RULE = { id: "FLOW.1", pairs: 50, lookbackHours: 168, minCandles: 0.8, side: 10, delayHours: 1, holdHours: 168, costPct: 0.18, startDay: "2026-12-31", judgeDays: 364, confidence: 0.95, blockDays: 28 } as const;
const RULE_KEY = JSON.stringify(FLOW_RULE);

export type FlowCandle = { openTimeMs: number; open: number; close: number; turnover: number; takerBuy: number };
export function parseFlow(csv: string): FlowCandle[] {
  const out: FlowCandle[] = [];
  for (const line of csv.split("\n")) {
    if (!line || line.charCodeAt(0) > 57) continue;
    const c = line.split(",").map(Number);
    if (![c[0], c[1], c[4], c[7], c[10]].every(Number.isFinite) || c[1] <= 0 || c[4] <= 0 || c[10] < 0) throw new Error("a candle in the file makes no sense");
    out.push({ openTimeMs: c[0], open: c[1], close: c[4], turnover: c[7], takerBuy: c[10] });
  }
  return out;
}

const num = z.number().finite();
const legSchema = z.object({ symbol: z.string(), side: z.union([z.literal(1), z.literal(-1)]), taker: num, entry: num.nullable(), exit: num.nullable(), /** Paid by a long between entry and exit; null until published. */ funding: num.nullable() });
const basketSchema = z.object({ dayMs: num, recordedAt: z.string(), legs: z.array(legSchema) });
const recordSchema = z.object({ rule: z.string(), updatedAt: z.string(), baskets: z.array(basketSchema) });
export type FlowLeg = z.infer<typeof legSchema>;
export type FlowBasket = z.infer<typeof basketSchema>;
export type FlowRecord = z.infer<typeof recordSchema>;

export type Series = Map<number, FlowCandle>;
export const seriesOf = (rows: FlowCandle[]): Series => new Map(rows.map((c) => [c.openTimeMs, c]));

/** Share of a week's volume that takers bought, from -1 to 1. Uses nothing after the decision. */
export function takerShare(s: Series, dayMs: number): number | null {
  const n = FLOW_RULE.lookbackHours;
  if (!s.has(dayMs - HOUR) || !s.has(dayMs - (n + 1) * HOUR)) return null;
  let seen = 0, all = 0, bought = 0;
  for (let k = 1; k <= n; k++) {
    const c = s.get(dayMs - k * HOUR);
    if (c) { seen++; all += c.turnover; bought += c.takerBuy; }
  }
  return seen >= FLOW_RULE.minCandles * n && all > 0 ? (2 * bought) / all - 1 : null;
}

export function pickBasket(series: Map<string, Series>, universe: string[], dayMs: number): FlowLeg[] {
  const ranked = universe.map((symbol) => ({ symbol, taker: series.has(symbol) ? takerShare(series.get(symbol) as Series, dayMs) : null }))
    .filter((x): x is { symbol: string; taker: number } => x.taker !== null).sort((a, b) => b.taker - a.taker || a.symbol.localeCompare(b.symbol));
  if (ranked.length < 3 * FLOW_RULE.side) return [];
  const leg = (side: 1 | -1) => (x: { symbol: string; taker: number }): FlowLeg => ({ ...x, side, entry: null, exit: null, funding: null });
  return [...ranked.slice(0, FLOW_RULE.side).map(leg(1)), ...ranked.slice(-FLOW_RULE.side).map(leg(-1))];
}

export const entryMs = (dayMs: number) => dayMs + FLOW_RULE.delayHours * HOUR;
export const exitMs = (dayMs: number) => entryMs(dayMs) + FLOW_RULE.holdHours * HOUR;

/** Prices of a leg. A pair that stopped trading leaves at its last close. What is known already is never changed. */
export function priceLeg(leg: FlowLeg, s: Series, dayMs: number, dataEndMs: number): void {
  leg.entry ??= s.get(entryMs(dayMs))?.open ?? null;
  if (leg.exit !== null || leg.entry === null || dataEndMs <= exitMs(dayMs)) return;
  leg.exit = s.get(exitMs(dayMs))?.open ?? null;
  for (let t = exitMs(dayMs) - HOUR; leg.exit === null && t >= entryMs(dayMs); t -= HOUR) leg.exit = s.get(t)?.close ?? null;
}

/** Net result in percent of the position, or null while something of it is unknown. */
export function legResult(leg: FlowLeg, withFunding: boolean): number | null {
  if (leg.entry === null || leg.exit === null || (withFunding && leg.funding === null)) return null;
  return leg.side * (leg.exit / leg.entry - 1 - (withFunding ? (leg.funding as number) : 0)) * 100 - FLOW_RULE.costPct;
}

export type FlowSummary = { baskets: number; closed: number; trades: number; average: number | null; winRate: number | null; worst: number | null; confidence: number | null };
/** Weeks share prices because baskets overlap, so whole blocks of four weeks are drawn again. */
export function summarise(baskets: FlowBasket[], withFunding: boolean): FlowSummary {
  const all: number[] = [], blocks = new Map<number, [number, number]>(), first = baskets[0]?.dayMs ?? 0;
  let closed = 0;
  for (const b of baskets) {
    const r = b.legs.map((l) => legResult(l, withFunding));
    // A leg without an entry never traded. Any other unknown keeps the whole basket out: the known legs alone would favour one side.
    if (!b.legs.length || b.legs.some((l, i) => l.entry !== null && r[i] === null) || r.every((x) => x === null)) continue;
    closed++;
    const key = Math.floor((b.dayMs - first) / (FLOW_RULE.blockDays * DAY)), cell = blocks.get(key) ?? [0, 0];
    for (const x of r) if (x !== null) { all.push(x); cell[0] += x; cell[1]++; }
    blocks.set(key, cell);
  }
  const cells = [...blocks.values()];
  let confidence: number | null = null;
  if (cells.length >= 6) {
    let seed = 7, above = 0;
    const draw = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 4000; i++) {
      let sum = 0;
      for (let j = 0; j < cells.length; j++) sum += cells[Math.floor(draw() * cells.length)][0];
      if (sum > 0) above++;
    }
    confidence = above / 4000;
  }
  return { baskets: baskets.length, closed, trades: all.length, average: all.length ? all.reduce((a, x) => a + x, 0) / all.length : null, winRate: all.length ? (100 * all.filter((x) => x > 0).length) / all.length : null, worst: all.length ? all.reduce((a, x) => Math.min(a, x)) : null, confidence };
}

/** Set before the first basket: one look after a year, on results with funding. */
export function verdict(s: FlowSummary): "WATCHING" | "CONFIRMED" | "NOT_CONFIRMED" {
  if (s.closed < FLOW_RULE.judgeDays || s.average === null || s.confidence === null) return "WATCHING";
  return s.average > 0 && s.confidence >= FLOW_RULE.confidence ? "CONFIRMED" : "NOT_CONFIRMED";
}

export function report(record: FlowRecord): string {
  const pct = (x: number | null) => (x === null ? "-" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`);
  const row = (name: string, s: FlowSummary) => `| ${name} | ${s.closed} | ${s.trades} | ${pct(s.average)} | ${s.winRate === null ? "-" : `${s.winRate.toFixed(1)}%`} | ${pct(s.worst)} | ${s.confidence === null ? "-" : `${(100 * s.confidence).toFixed(1)}%`} |`;
  // The verdict looks at the first year only, so that waiting longer is not a second try.
  const full = summarise(record.baskets.slice(0, FLOW_RULE.judgeDays), true), state = { WATCHING: "Masih dipantau", CONFIRMED: "Disahkan", NOT_CONFIRMED: "Tidak disahkan" }[verdict(full)];
  const last = record.baskets.at(-1), names = (side: number) => last?.legs.filter((l) => l.side === side).map((l) => l.symbol.replace(/USDT$/, "")).join(", ") || "-";
  return [
    "# Pemantauan aliran order (FLOW.1)", "", `**${state}.** Rekod di atas kertas sahaja, bukan cadangan trade. Dikemas kini ${record.updatedAt.slice(0, 16).replace("T", " ")} UTC.`, "",
    `Bakul direkod: ${record.baskets.length}, sejak ${FLOW_RULE.startDay}. Penilaian dibuat sekali, selepas ${FLOW_RULE.judgeDays} bakul tamat.`, "",
    "| Hasil bersih setiap trade | Bakul tamat | Trade | Purata | Win rate | Paling teruk | Keyakinan |", "| --- | --- | --- | --- | --- | --- | --- |",
    row("Dengan funding (muktamad)", summarise(record.baskets, true)), row("Tanpa funding (sementara)", summarise(record.baskets, false)), "",
    `Bakul terakhir, ${last ? new Date(last.dayMs).toISOString().slice(0, 10) : "-"}:`, "", `- Long: ${names(1)}`, `- Short: ${names(-1)}`, "",
  ].join("\n");
}

/** The most traded pairs of a month, or null while the files of the month before are still being published. */
async function universeOf(cache: string, month: string): Promise<string[] | null> {
  const before = monthOf(monthStart(month) - DAY);
  const all = await monthlyUniverse(cache, [before, month], Infinity);
  return all[month].length < 0.9 * all[before].length || all[month].length < FLOW_RULE.pairs ? null : all[month].slice(0, FLOW_RULE.pairs);
}

const say = (t: string) => console.log(`${new Date().toISOString().slice(11, 19)} order flow: ${t}`);

/** Adds the baskets that are missing and fills in what became known. Safe to run at any time and any number of times. */
export async function watchFlow(out: string, cache: string, opts: { fromMs?: number; toMs?: number } = {}): Promise<FlowRecord> {
  const path = `${out}/flow.json`, now = new Date().toISOString();
  mkdirSync(out, { recursive: true });
  const record: FlowRecord = existsSync(path) ? recordSchema.parse(JSON.parse(readFileSync(path, "utf8"))) : { rule: RULE_KEY, updatedAt: now, baskets: [] };
  if (record.rule !== RULE_KEY) throw new Error("the rule changed: keep the old flow.json under another name and start a new one");
  const from = opts.fromMs ?? Date.parse(`${FLOW_RULE.startDay}T00:00:00Z`), today = Math.floor((opts.toMs ?? Date.now()) / DAY) * DAY;

  const wanted: number[] = [];
  for (let d = record.baskets.length ? record.baskets[record.baskets.length - 1].dayMs + DAY : from; d <= today; d += DAY) wanted.push(d);
  const universes = new Map<string, string[] | null>();
  for (const m of new Set(wanted.map(monthOf))) universes.set(m, await universeOf(cache, m));

  // Only what a missing price or basket needs is read.
  const span = new Map<string, [number, number]>();
  const need = (s: string, a: number, b: number) => { const x = span.get(s); span.set(s, x ? [Math.min(x[0], a), Math.max(x[1], b)] : [a, b]); };
  for (const b of record.baskets) for (const l of b.legs) if (l.exit === null) need(l.symbol, b.dayMs, exitMs(b.dayMs) + HOUR);
  for (const d of wanted) for (const s of universes.get(monthOf(d)) ?? []) need(s, d - (FLOW_RULE.lookbackHours + 1) * HOUR, exitMs(d) + HOUR);
  const series = new Map(await inParallel([...span], 12, async ([s, [a, b]]) => [s, seriesOf(await archiveRows(cache, s, "1h", a, Math.min(b, today), parseFlow))] as const));

  for (const d of wanted) {
    const universe = universes.get(monthOf(d));
    if (!universe) { say(`${new Date(d).toISOString().slice(0, 10)} waits for the monthly files`); break; }
    // The files of a day do not all appear at once. After three days the missing ones are taken to be gone.
    const ready = universe.filter((s) => series.get(s)?.has(d - HOUR)).length;
    if (ready < 0.95 * universe.length && today - d < 3 * DAY) { say(`${new Date(d).toISOString().slice(0, 10)} waits: ${ready} of ${universe.length} pairs have their last candle`); break; }
    record.baskets.push({ dayMs: d, recordedAt: now, legs: pickBasket(series, universe, d) });
  }

  // Where the data really ends. A pair is not called gone because today's files are late.
  let dataEnd = 0;
  for (const s of series.values()) for (const t of s.keys()) dataEnd = Math.max(dataEnd, t + HOUR);
  for (const b of record.baskets) for (const l of b.legs) if (l.exit === null && series.has(l.symbol)) {
    const s = series.get(l.symbol) as Series;
    const late = !s.has(exitMs(b.dayMs)) && dataEnd - exitMs(b.dayMs) < 3 * DAY;
    if (l.entry === null || !late) priceLeg(l, s, b.dayMs, late ? 0 : dataEnd);
  }

  const cached = new Map<string, Promise<Array<{ atMs: number; rate: number }> | null>>();
  const funding = (s: string, m: string) => { const k = `${s}|${m}`; const p = cached.get(k) ?? archiveFunding(cache, s, m); cached.set(k, p); return p; };
  const open = record.baskets.flatMap((b) => b.legs.filter((l) => l.exit !== null && l.funding === null).map((l) => ({ b, l })));
  await inParallel(open, 12, async ({ b, l }) => {
    let sum = 0;
    for (const m of monthsBetween(entryMs(b.dayMs), exitMs(b.dayMs) + 1)) {
      // The month is running: its file cannot exist.
      if (monthStart(m) + 31 * DAY > today && monthOf(today) === m) return;
      const rows = await funding(l.symbol, m);
      // Months later there is still no file only when the pair was gone.
      if (!rows) { if (today - monthStart(m) < 75 * DAY) return; continue; }
      for (const r of rows) { const h = Math.floor((r.atMs + 60_000) / HOUR) * HOUR; if (h > entryMs(b.dayMs) && h <= exitMs(b.dayMs)) sum += r.rate; }
    }
    l.funding = sum;
  });

  record.updatedAt = now;
  writeFileSync(path, `${JSON.stringify(recordSchema.parse(record))}\n`);
  writeFileSync(`${out}/FLOW.md`, report(record));
  say(`${record.baskets.length} baskets, ${summarise(record.baskets, false).closed} closed`);
  return record;
}
