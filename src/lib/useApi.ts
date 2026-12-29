"use client";

import { useCallback, useEffect, useState } from "react";
import { whileVisible } from "./visible";

/** A value after its trip through JSON: dates arrive as text. */
export type Json<T> = T extends Date ? string : T extends Array<infer U> ? Array<Json<U>> : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

/** Loads an address and keeps it current. What was loaded stays on screen when a refresh fails; `at` tells when it was read. */
export function useApi<T>(url: string | null, everyMs = 0): { data: T | null; error: string | null; reload: () => Promise<void>; at: number } {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null; at: number }>({ url: null, data: null, error: null, at: 0 });
  const reload = useCallback(async () => {
    if (!url) return;
    try {
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as T & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
      setState({ url, data: body, error: null, at: Date.now() });
    } catch (err) {
      setState((s) => ({ url, data: s.url === url ? s.data : null, error: (err as Error).message, at: s.url === url ? s.at : 0 }));
    }
  }, [url]);
  useEffect(() => {
    // Read again on return to the page, so what is on screen is never from before it was left.
    return whileVisible(() => {
      const first = setTimeout(() => void reload(), 0);
      const t = everyMs ? setInterval(() => void reload(), everyMs) : undefined;
      return () => {
        clearTimeout(first);
        clearInterval(t);
      };
    });
  }, [reload, everyMs]);
  return { data: state.url === url ? state.data : null, error: state.url === url ? state.error : null, reload, at: state.url === url ? state.at : 0 };
}

export async function send(url: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? null : (j.error ?? `The server answered ${res.status}`);
  } catch {
    return "The server could not be reached. Try again.";
  }
}
