"use client";

/** The visitor's own trades. Kept in this browser only: they are never sent to the server. */
import { useSyncExternalStore } from "react";
import type { OwnTrade } from "@/lib/livetrade";

const KEY = "own-trades";
const NONE: OwnTrade[] = [];
let raw: string | null = null;
let current = NONE;
const listeners = new Set<() => void>();

const numbers = ["entry", "stop", "target", "quantity", "costPct", "riskUsdt", "openedAt"] as const;
export const validTrade = (t: OwnTrade) => t && typeof t.id === "string" && typeof t.symbol === "string" && (t.direction === "LONG" || t.direction === "SHORT") && numbers.every((k) => Number.isFinite(t[k])) && (t.exit === undefined || Number.isFinite(t.exit)) && (t.closedAt === undefined || Number.isFinite(t.closedAt)) && (t.lesson === undefined || typeof t.lesson === "string");

/** A copy that can be put back, on this device or another. */
export const journalFile = (trades: OwnTrade[]) => JSON.stringify({ kind: "confluence-trades", version: 1, trades });

/** Adds the trades of a copy that are not noted here yet. What is noted here is never changed. */
export function mergeJournal(text: string, now: OwnTrade[]): { list: OwnTrade[]; added: number; refused: number } | null {
  let file: { kind?: string; trades?: unknown } | null;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (file?.kind !== "confluence-trades" || !Array.isArray(file.trades)) return null;
  const have = new Set(now.map((t) => t.id)), fresh: OwnTrade[] = [];
  let refused = 0;
  for (const t of file.trades as OwnTrade[]) {
    if (!validTrade(t)) refused++;
    else if (!have.has(t.id)) {
      have.add(t.id);
      fresh.push(t);
    }
  }
  return { list: [...now, ...fresh], added: fresh.length, refused };
}

/** Always from storage, so that a second tab never writes over what the first one saved. */
function read(): OwnTrade[] {
  let text: string | null = null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    return current;
  }
  if (text === raw) return current;
  raw = text;
  try {
    const list = JSON.parse(text ?? "[]") as OwnTrade[];
    current = Array.isArray(list) ? list.filter(validTrade) : NONE;
  } catch {
    current = NONE;
  }
  return current;
}

/** False when the browser did not keep it. */
function save(change: (list: OwnTrade[]) => OwnTrade[]): boolean {
  const next = change(read());
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  for (const l of listeners) l();
  return true;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

export function useTrades(): [OwnTrade[], typeof save] {
  return [useSyncExternalStore(subscribe, read, () => NONE), save];
}
