/**
 * Proof of concept, not deployed and not used by the app: can an engine that never sleeps run on
 * Cloudflare's free plan? One Durable Object wakes itself by alarm, downloads the candles that
 * just closed, computes the same readings as the app (src/lib/engine/frame.ts) and keeps them in
 * its own SQLite. It publishes no signals.
 */
import { DEFAULT_SETTINGS, type Timeframe } from "@/lib/config";
import { frameOf } from "@/lib/engine/frame";
import type { Candle } from "@/lib/providers/types";

type Sql = { exec: (q: string, ...v: unknown[]) => { toArray: () => Array<Record<string, unknown>>; rowsWritten: number; rowsRead: number } };
type Ctx = { storage: { sql: Sql; setAlarm: (at: number) => Promise<void>; getAlarm: () => Promise<number | null> }; blockConcurrencyWhile: (f: () => Promise<void>) => void };
type Env = { ENGINE: { idFromName: (n: string) => unknown; get: (id: unknown) => { fetch: (r: Request) => Promise<Response> } }; EVERY_SECONDS?: string };

const SYMBOLS = "BTC ETH SOL XRP DOGE ADA LINK AVAX LTC DOT BCH UNI AAVE NEAR APT SUI ARB OP FIL ETC ATOM INJ TIA SEI WLD ENA PENDLE JUP HBAR TRX".split(" ");
const FRAMES: Array<{ tf: Timeframe; ms: number; name: string }> = [
  { tf: "15m", ms: 900_000, name: "15M" },
  { tf: "1h", ms: 3_600_000, name: "60M" },
  { tf: "4h", ms: 14_400_000, name: "4H" },
  { tf: "1d", ms: 86_400_000, name: "1D" },
];
const BARS = 499;
/** The free plan allows 50 outgoing requests per wake-up. What does not fit waits for the next one. */
const MAX_REQUESTS = 45;
const PARALLEL = 6;

export class Engine {
  private sql: Sql;
  constructor(private ctx: Ctx, private env: Env) {
    this.sql = ctx.storage.sql;
    this.sql.exec("create table if not exists series (id text primary key, open_ms integer not null, candles text not null, reading text not null)");
    this.sql.exec("create table if not exists wakes (at integer primary key, requests integer, failures integer, computed integer, rows_written integer, left_over integer, wall_ms integer)");
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
    if (url.pathname === "/series") {
      const row = this.sql.exec("select candles, reading from series where id = ?", url.searchParams.get("id")).toArray()[0];
      return row ? new Response(`{"candles":${row.candles},"reading":${row.reading}}`) : new Response("null", { status: 404 });
    }
    return Response.json({ series: this.sql.exec("select count(*) n from series").toArray()[0].n, wakes: this.sql.exec("select * from wakes order by at desc limit 50").toArray() });
  }

  async alarm() {
    const every = Number(this.env.EVERY_SECONDS ?? 300) * 1000;
    const started = Date.now();
    // Set first: a wake-up that fails must not end the engine.
    await this.ctx.storage.setAlarm(Math.floor(started / every) * every + every + 5_000 * Math.min(1, every / 300_000));

    const have = new Map(this.sql.exec("select id, open_ms from series").toArray().map((r) => [r.id as string, r.open_ms as number]));
    const due = FRAMES.flatMap((f) => SYMBOLS.map((s) => ({ ...f, symbol: s, id: `${s}USDT:${f.tf}` }))).filter((f) => (have.get(f.id) ?? 0) < Math.floor(started / f.ms) * f.ms - f.ms);
    const work = due.slice(0, MAX_REQUESTS);
    let failures = 0, computed = 0, rows = 0;
    const next = async () => {
      for (let w = work.shift(); w; w = work.shift()) {
        try {
          const res = await fetch(`https://api.pionex.com/api/v1/market/klines?symbol=${w.symbol}_USDT_PERP&interval=${w.name}&limit=500`, { signal: AbortSignal.timeout(8_000) });
          const body = (await res.json()) as { data?: { klines: Array<Record<string, string> & { time: number }> } };
          if (!res.ok || !body.data) throw new Error(`HTTP ${res.status}`);
          const candles: Candle[] = body.data.klines
            .map((k) => ({ openTimeMs: k.time, closeTimeMs: k.time + w.ms - 1, open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume, turnover: 0 }))
            .filter((c) => c.closeTimeMs < started)
            .sort((a, b) => a.openTimeMs - b.openTimeMs)
            .slice(-BARS);
          if (candles.length < 250) throw new Error("too few candles");
          const r = frameOf("PIONEX", `${w.symbol}USDT`, w.tf, candles, DEFAULT_SETTINGS);
          rows += this.sql.exec("insert or replace into series values (?, ?, ?, ?)", w.id, candles.at(-1)!.openTimeMs, JSON.stringify(candles), JSON.stringify(r)).rowsWritten;
          computed++;
        } catch {
          failures++;
        }
      }
    };
    const requests = work.length;
    // At a full hour more candles close than one wake-up may ask for.
    if (due.length > requests) await this.ctx.storage.setAlarm(started + 2_000);
    await Promise.all(Array.from({ length: PARALLEL }, next));
    this.sql.exec("insert or replace into wakes values (?, ?, ?, ?, ?, ?, ?)", started, requests, failures, computed, rows, due.length - requests, Date.now() - started);
    this.sql.exec("delete from wakes where at < ?", started - 86_400_000);
  }
}

const worker = {
  fetch: (req: Request, env: Env) => env.ENGINE.get(env.ENGINE.idFromName("main")).fetch(req),
};
export default worker;
