"use client";

import { useCallback, useEffect, useState } from "react";

/** A value after its trip through JSON: dates arrive as text. */
export type Json<T> = T extends Date ? string : T extends Array<infer U> ? Array<Json<U>> : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

/** Loads an address and keeps it current. What was loaded stays on screen when a refresh fails. */
export function useApi<T>(url: string | null, everyMs = 0): { data: T | null; error: string | null; reload: () => Promise<void> } {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({ url: null, data: null, error: null });
  const reload = useCallback(async () => {
    if (!url) return;
    try {
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as T & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
      setState({ url, data: body, error: null });
    } catch (err) {
      setState((s) => ({ url, data: s.url === url ? s.data : null, error: (err as Error).message }));
    }
  }, [url]);
  useEffect(() => {
    const first = setTimeout(() => void reload(), 0);
    const t = everyMs ? setInterval(() => void reload(), everyMs) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [reload, everyMs]);
  return { data: state.url === url ? state.data : null, error: state.url === url ? state.error : null, reload };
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
