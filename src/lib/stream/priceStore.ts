"use client";

/**
 * Centralized client-side price store.
 *
 * ONE EventSource for the whole application (never one per table row).
 * Components subscribe selectively with useSyncExternalStore so a price update
 * only re-renders the rows that actually changed.
 */
import { useSyncExternalStore } from "react";
import { whileVisible } from "@/lib/visible";
import type { PriceFrame } from "./feed";
import { type FeedState, pageState } from "./status";

export type LivePrice = {
  symbol: string;
  price: number;
  prevPrice: number;
  direction: "UP" | "DOWN" | "FLAT";
  updatedAt: number;
  provider: string;
  stale: boolean;
  changePct24h?: number | null;
};

export type StreamMeta = {
  connected: boolean;
  provider: string;
  lastMessageAt: number | null;
  messages: number;
  reconnects: number;
  symbols: number;
  staleSymbols: number;
  staleThresholdMs: number;
  /** As the server last described its own connection. */
  state: FeedState | null;
  failover: boolean;
  primary: string | null;
  trouble: { exchange: string; detail: string; retryAt: number | null; upSince: number | null } | null;
  sinceAt: number;
};

type State = {
  prices: Map<string, LivePrice>;
  meta: StreamMeta;
  dirty: Set<string>;
  listeners: Set<() => void>;
  /** A copy for readers of the whole list. */
  shown: ReadonlyMap<string, LivePrice>;
};

const globalForStore = globalThis as typeof globalThis & { __priceStore?: State };

function state(): State {
  if (!globalForStore.__priceStore) {
    globalForStore.__priceStore = {
      prices: new Map(),
      meta: {
        connected: false,
        provider: "—",
        lastMessageAt: null,
        messages: 0,
        reconnects: 0,
        symbols: 0,
        staleSymbols: 0,
        staleThresholdMs: 30_000,
        state: null,
        failover: false,
        primary: null,
        trouble: null,
        sinceAt: Date.now(),
      },
      dirty: new Set(),
      listeners: new Set(),
      shown: new Map(),
    };
  }
  return globalForStore.__priceStore;
}

const STALE_MS = 30_000;

/** Applies one frame. Pairs it does not mention are confirmed as unchanged, except the ones listed as old. */
export function applyFrame(prices: Map<string, LivePrice>, frame: PriceFrame, now: number, dirty: Set<string>) {
  const old = new Set(frame.old);
  for (const [symbol, price] of frame.rows) {
    const cur = prices.get(symbol);
    const prevPrice = cur?.price ?? price;
    const direction = price > prevPrice ? "UP" : price < prevPrice ? "DOWN" : (cur?.direction ?? "FLAT");
    prices.set(symbol, { symbol, price, prevPrice, direction, updatedAt: old.has(symbol) ? now - STALE_MS - 1 : now, provider: frame.provider, stale: old.has(symbol), changePct24h: cur?.changePct24h ?? null });
    dirty.add(symbol);
  }
  for (const [symbol, p] of prices) {
    if (p.provider !== frame.provider) {
      prices.delete(symbol); // another exchange's price
      dirty.add(symbol);
    } else if (old.has(symbol)) {
      if (p.stale) continue;
      prices.set(symbol, { ...p, stale: true, updatedAt: Math.min(p.updatedAt, now - STALE_MS - 1) });
      dirty.add(symbol);
    } else {
      p.updatedAt = now;
      if (!p.stale) continue;
      prices.set(symbol, { ...p, stale: false });
      dirty.add(symbol);
    }
  }
}

/** A new object each time: React compares the old one with the new one to see whether to draw again. */
function setMeta(patch: Partial<StreamMeta>) {
  const s = state();
  s.meta = { ...s.meta, ...patch };
}

function notify(dirty: Set<string>) {
  const s = state();
  if (dirty.size) s.shown = new Map(s.prices);
  for (const l of s.listeners) l();
  dirty.clear();
}

let es: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;
let staleTimer: ReturnType<typeof setInterval> | null = null;
let endWatch: (() => void) | null = null;

let address = "/api/stream/prices";

/** Opens the stream while the page can be seen. `also` names pairs that are needed even when they are not scanned. */
export function startPriceStream(also: string[] = []) {
  if (typeof window === "undefined" || endWatch) return;
  address = `/api/stream/prices${also.length ? `?also=${also.map(encodeURIComponent).join(",")}` : ""}`;
  endWatch = whileVisible(() => {
    openStream();
    return closeStream;
  });
}

export function stopPriceStream() {
  endWatch?.();
  endWatch = null;
}

function openStream() {
  if (es) return;
  const s = state();
  setMeta({ connected: false, sinceAt: Date.now() });
  const open = () => {
    es = new EventSource(address);
    es.onopen = () => {
      setMeta({ connected: true });
      backoff = 1000;
      notify(new Set());
    };
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data) as ({ type: "meta" } & Pick<StreamMeta, "provider" | "connected" | "state" | "failover" | "primary" | "trouble">) | PriceFrame;
        const dirty = new Set<string>();
        if (payload.type === "meta") {
          const { provider, state: feed, failover, primary, trouble } = payload;
          // Prices of another exchange are gone at once, not when its first frame arrives.
          if (provider !== s.meta.provider) for (const [k, v] of s.prices) if (v.provider !== provider) { s.prices.delete(k); dirty.add(k); }
          setMeta({ connected: true, provider, state: feed, failover, primary, trouble });
        } else {
          applyFrame(s.prices, payload, Date.now(), dirty);
          // A frame that only lists old prices is not news from the market.
          const current = s.prices.size > (payload.old?.length ?? 0);
          setMeta({ connected: true, provider: payload.provider, messages: s.meta.messages + 1, symbols: s.prices.size, ...(current ? { lastMessageAt: Date.now() } : {}) });
        }
        notify(dirty);
      } catch {
        /* ignore malformed frame */
      }
    };
    es.onerror = () => {
      setMeta({ connected: false, reconnects: s.meta.reconnects + 1 });
      notify(new Set());
      es?.close();
      es = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        backoff = Math.min(30_000, backoff * 2);
        open();
      }, backoff);
    };
  };
  open();

  // Staleness sweep (no messages arriving != live data)
  staleTimer = setInterval(() => {
    const now = Date.now();
    let stale = 0;
    const dirty = new Set<string>();
    for (const [k, v] of s.prices) {
      const isStale = now - v.updatedAt > STALE_MS;
      if (isStale !== v.stale) {
        s.prices.set(k, { ...v, stale: isStale }); // a new object, or the row would not be drawn again
        dirty.add(k);
      }
      if (isStale) stale++;
    }
    if (stale !== s.meta.staleSymbols) setMeta({ staleSymbols: stale });
    notify(dirty);
  }, 5000);
}

function closeStream() {
  if (es) {
    es.close();
    es = null;
  }
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (staleTimer) clearInterval(staleTimer);
}

/** Live price for one symbol. Re-renders only when that symbol's value changes. */
export function useLivePrice(symbol: string): LivePrice | undefined {
  return useSyncExternalStore(
    (cb) => {
      const s = state();
      s.listeners.add(cb);
      return () => s.listeners.delete(cb);
    },
    () => state().prices.get(symbol) ?? EMPTY,
    () => undefined,
  ) as LivePrice | undefined;
}

/** All prices, for a list that reads many of them. A new Map whenever one changed, and the same one otherwise. */
export function usePrices(): ReadonlyMap<string, LivePrice> {
  return useSyncExternalStore(subscribe, () => state().shown, () => NONE);
}
const NONE: ReadonlyMap<string, LivePrice> = new Map();
const subscribe = (cb: () => void) => {
  const s = state();
  s.listeners.add(cb);
  return () => s.listeners.delete(cb);
};

const EMPTY: LivePrice | undefined = undefined;

/** Connection metadata for the diagnostics panel. */
export function useStreamMeta(): StreamMeta {
  return useSyncExternalStore(
    (cb) => {
      const s = state();
      s.listeners.add(cb);
      return () => s.listeners.delete(cb);
    },
    () => state().meta,
    () => state().meta,
  );
}

/** What this page may call its prices at `now`. */
export const stateAt = (m: StreamMeta, now: number): FeedState =>
  pageState({ now, server: m.state, linked: m.connected, heardAt: m.lastMessageAt, sinceAt: m.sinceAt, staleMs: STALE_MS });

export function getPriceCacheSize(): number {
  return state().prices.size;
}
