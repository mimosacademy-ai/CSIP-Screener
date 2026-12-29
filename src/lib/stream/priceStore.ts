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
};

type State = {
  prices: Map<string, LivePrice>;
  meta: StreamMeta;
  dirty: Set<string>;
  listeners: Set<() => void>;
  snapshot: number;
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
      },
      dirty: new Set(),
      listeners: new Set(),
      snapshot: 0,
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

function notify(dirty: Set<string>) {
  const s = state();
  s.snapshot++;
  for (const l of s.listeners) l();
  dirty.clear();
}

let es: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;
let staleTimer: ReturnType<typeof setInterval> | null = null;
let endWatch: (() => void) | null = null;

/** Opens the stream while the page can be seen. */
export function startPriceStream() {
  if (typeof window === "undefined" || endWatch) return;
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
  const open = () => {
    es = new EventSource("/api/stream/prices");
    es.onopen = () => {
      s.meta.connected = true;
      backoff = 1000;
      notify(new Set());
    };
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data) as { type: "meta"; provider: string; connected: boolean } | PriceFrame;
        const dirty = new Set<string>();
        if (payload.type === "meta") {
          s.meta.connected = payload.connected;
          s.meta.provider = payload.provider;
        } else {
          applyFrame(s.prices, payload, Date.now(), dirty);
          s.meta.lastMessageAt = Date.now();
          s.meta.connected = true;
          s.meta.messages++;
          s.meta.provider = payload.provider;
          s.meta.symbols = s.prices.size;
        }
        if (dirty.size || payload.type === "meta") notify(dirty);
      } catch {
        /* ignore malformed frame */
      }
    };
    es.onerror = () => {
      s.meta.connected = false;
      s.meta.reconnects++;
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
    s.meta.staleSymbols = stale;
    if (s.meta.lastMessageAt && now - s.meta.lastMessageAt > STALE_MS && s.meta.connected) {
      s.meta.connected = false;
    }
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

export function getPriceCacheSize(): number {
  return state().prices.size;
}
