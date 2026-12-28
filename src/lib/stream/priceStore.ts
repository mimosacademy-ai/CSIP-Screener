"use client";

/**
 * Centralized client-side price store.
 *
 * ONE EventSource for the whole application (never one per table row).
 * Components subscribe selectively with useSyncExternalStore so a price update
 * only re-renders the rows that actually changed.
 */
import { useSyncExternalStore } from "react";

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

export function startPriceStream() {
  if (typeof window === "undefined") return;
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
        const payload = JSON.parse(ev.data) as {
          type: "meta" | "prices";
          provider?: string;
          connected?: boolean;
          rows?: Array<{ symbol: string; price: number; prevPrice?: number; ts: number; provider: string }>;
        };
        const dirty = new Set<string>();
        if (payload.type === "meta") {
          s.meta.connected = payload.connected ?? s.meta.connected;
          if (payload.provider) s.meta.provider = payload.provider;
        } else if (payload.rows?.length) {
          s.meta.lastMessageAt = Date.now();
          s.meta.connected = true;
          s.meta.messages += payload.rows.length;
          if (payload.provider) s.meta.provider = payload.provider;
          const now = Date.now();
          for (const r of payload.rows) {
            const cur = s.prices.get(r.symbol);
            const prev = cur ? cur.price : (r.prevPrice ?? r.price);
            const changed = !cur || cur.price !== r.price;
            const direction: LivePrice["direction"] =
              !changed ? (cur?.direction ?? "FLAT") : r.price > prev ? "UP" : r.price < prev ? "DOWN" : "FLAT";
            s.prices.set(r.symbol, {
              symbol: r.symbol,
              price: r.price,
              prevPrice: prev,
              direction,
              updatedAt: r.ts || now,
              provider: r.provider,
              stale: now - (r.ts || now) > STALE_MS,
              changePct24h: r.price !== undefined ? (cur?.changePct24h ?? null) : null,
            });
            if (changed) dirty.add(r.symbol);
          }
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
        v.stale = isStale;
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

export function stopPriceStream() {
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
