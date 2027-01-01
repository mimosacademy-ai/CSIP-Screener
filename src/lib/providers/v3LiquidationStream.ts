import type { LiquidationRow } from "@/lib/v3/microstructure";
import type { V3SocketLike } from "./v3Exchange";

export const LIQUIDATION_WINDOW_MS = 60 * 60_000;
export const LIQUIDATION_MAX_AGE_MS = 15 * 60_000;
export const BINANCE_LIQUIDATION_WS = process.env.BINANCE_LIQUIDATION_WS_URL ?? "wss://fstream.binance.com/market/ws/!forceOrder@arr";

export type NativeLiquidationSample = {
  rows: LiquidationRow[];
  receivedAtMs: number;
  observationMs: number;
  connectedAtMs: number;
};

type ForceOrder = { e?: string; st?: number; o?: { s?: string; S?: string; X?: string; z?: string; ap?: string; T?: number } };
type BybitEvent = { topic?: string; op?: string; ret_msg?: string; data?: Array<{ s?: string; S?: string; v?: string; p?: string; T?: number }> };
type Buffered = { row: LiquidationRow; receivedAtMs: number };

/** One public liquidation socket per venue, with bounded per-instrument samples. */
export class NativeLiquidationStream {
  private socket: V3SocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private maintenance: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private connectedAtMs: number | null = null;
  private lastPongMs: number | null = null;
  private lastMessageMs: number | null = null;
  private attempts = 0;
  private readonly symbols = new Set<string>();
  private readonly buffers = new Map<string, Buffered[]>();
  private readonly now: () => number;
  private readonly makeSocket: (url: string) => V3SocketLike;

  constructor(private readonly opts: {
    venue: "BINANCE" | "BYBIT";
    url: string;
    socketFactory?: (url: string) => V3SocketLike;
    now?: () => number;
  }) {
    this.now = opts.now ?? Date.now;
    this.makeSocket = opts.socketFactory ?? ((url) => new WebSocket(url) as unknown as V3SocketLike);
  }

  get state() {
    return {
      connected: this.connectedAtMs !== null, connectedAtMs: this.connectedAtMs,
      attempts: this.attempts, lastMessageMs: this.lastMessageMs,
      bufferedRows: [...this.buffers.values()].reduce((a, b) => a + b.length, 0),
    };
  }

  start(symbol: string): void {
    if (!/^[A-Z0-9]{2,28}USDT$/.test(symbol)) return;
    this.closed = false;
    if (this.opts.venue === "BYBIT" && !this.symbols.has(symbol)) {
      // Never allow unbounded subscriptions. Evict the oldest requested contract.
      if (this.symbols.size >= 256) {
        const oldest = this.symbols.values().next().value!;
        this.symbols.delete(oldest);
        this.buffers.delete(oldest);
        this.send("unsubscribe", [oldest]);
      }
      this.symbols.add(symbol);
      this.send("subscribe", [symbol]);
    } else if (this.opts.venue === "BYBIT") {
      this.symbols.delete(symbol);
      this.symbols.add(symbol);
    }
    if (!this.socket && !this.reconnectTimer) this.connect();
  }

  private send(op: "subscribe" | "unsubscribe", symbols: string[]): void {
    if (this.connectedAtMs === null) return;
    try {
      this.socket?.send(JSON.stringify({ op, args: symbols.map((s) => `allLiquidation.${s}`) }));
    } catch {
      if (this.socket) this.disconnect(this.socket);
    }
  }

  private retry(): void {
    if (this.closed || this.reconnectTimer) return;
    this.attempts++;
    const delay = Math.min(60_000, 1000 * 2 ** Math.min(this.attempts, 6)) * (0.8 + Math.random() * 0.4);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
    this.reconnectTimer.unref?.();
  }

  private connect(): void {
    if (this.closed || this.socket) return;
    let socket: V3SocketLike;
    try { socket = this.makeSocket(this.opts.url); } catch { this.retry(); return; }
    this.socket = socket;
    const startedAtMs = this.now();
    this.maintenance = setInterval(() => {
      if (this.socket !== socket) return;
      const now = this.now();
      if (this.connectedAtMs === null || now - startedAtMs >= 23 * 3_600_000
        || (this.opts.venue === "BYBIT" && this.lastPongMs !== null && now - this.lastPongMs > 45_000)) {
        this.disconnect(socket);
      } else if (this.opts.venue === "BYBIT") {
        try { socket.send(JSON.stringify({ op: "ping" })); } catch { this.disconnect(socket); }
      }
    }, 20_000);
    this.maintenance.unref?.();
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.connectedAtMs = this.lastPongMs = this.now();
      if (this.opts.venue === "BYBIT") {
        // The full subscription list stays below the linear WebSocket argument limit.
        this.send("subscribe", [...this.symbols]);
      }
    };
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket || this.connectedAtMs === null) return;
      try {
        if (this.opts.venue === "BINANCE") this.ingestBinance(JSON.parse(String(data)) as ForceOrder);
        else this.ingestBybit(JSON.parse(String(data)) as BybitEvent);
      } catch { /* Malformed frames never produce evidence. */ }
    };
    socket.onerror = socket.onclose = () => this.disconnect(socket);
  }

  private ingestBinance(event: ForceOrder): void {
    const o = event?.o;
    if (event?.e !== "forceOrder" || (event.st !== undefined && event.st !== 1) || !o
      || o.X !== "FILLED" || (o.S !== "BUY" && o.S !== "SELL")) return;
    this.record(o.s, o.T, Number(o.z), Number(o.ap), o.S === "SELL");
  }

  private ingestBybit(event: BybitEvent): void {
    if (event?.op === "pong" || (event?.op === "ping" && event.ret_msg === "pong")) {
      this.lastPongMs = this.now();
      this.attempts = 0;
      return;
    }
    if (!Array.isArray(event?.data)) return;
    for (const d of event.data) {
      if (!d.s || !this.symbols.has(d.s) || event.topic !== `allLiquidation.${d.s}` || (d.S !== "Buy" && d.S !== "Sell")) continue;
      // S is the liquidated position side. Bybit reports bankruptcy price, not fill price.
      this.record(d.s, d.T, Number(d.v), Number(d.p), d.S === "Buy");
    }
  }

  private record(symbol: string | undefined, ts: number | undefined, qty: number, price: number, long: boolean): void {
    const now = this.now();
    const usd = qty * price;
    if (!symbol || !/^[A-Z0-9]{2,28}USDT$/.test(symbol) || typeof ts !== "number" || !Number.isFinite(ts)
      || this.connectedAtMs === null || ts < this.connectedAtMs - 5_000 || ts > now
      || !(qty > 0 && price > 0) || !Number.isFinite(usd)) return;
    this.lastMessageMs = now;
    this.attempts = 0;
    if (!this.buffers.has(symbol) && this.buffers.size >= 512) this.buffers.delete(this.buffers.keys().next().value!);
    const buffer = this.buffers.get(symbol) ?? [];
    const row = { timestampMs: ts, price, longLiquidationUsd: long ? usd : 0, shortLiquidationUsd: long ? 0 : usd };
    // Suppress identical Binance snapshots. Bybit has no event ID; identical rows in a batch can be distinct.
    if (this.opts.venue === "BINANCE" && buffer.some(({ row: r }) => r.timestampMs === ts && r.price === price
      && r.longLiquidationUsd === row.longLiquidationUsd && r.shortLiquidationUsd === row.shortLiquidationUsd)) return;
    buffer.push({ row, receivedAtMs: now });
    if (buffer.length > 256) buffer.shift();
    this.buffers.delete(symbol);
    this.buffers.set(symbol, buffer);
  }

  sample(symbol: string, windowMs = LIQUIDATION_WINDOW_MS): NativeLiquidationSample | null {
    if (this.connectedAtMs === null) return null;
    const now = this.now();
    const buffer = (this.buffers.get(symbol) ?? []).filter(({ row }) => row.timestampMs >= now - windowMs && row.timestampMs <= now);
    if (!buffer.length) return null;
    const sorted = buffer.sort((a, b) => a.row.timestampMs - b.row.timestampMs);
    return {
      rows: sorted.map(({ row }) => row), observationMs: sorted.at(-1)!.row.timestampMs,
      receivedAtMs: Math.max(...sorted.map((r) => r.receivedAtMs)), connectedAtMs: this.connectedAtMs,
    };
  }

  private disconnect(socket: V3SocketLike): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.connectedAtMs = this.lastMessageMs = this.lastPongMs = null;
    this.buffers.clear(); // Never score observations from before a known connection gap.
    if (this.maintenance) clearInterval(this.maintenance);
    this.maintenance = null;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    try { socket.close(); } catch { /* Already closed. */ }
    this.retry();
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.socket) this.disconnect(this.socket);
    this.symbols.clear();
  }
}
