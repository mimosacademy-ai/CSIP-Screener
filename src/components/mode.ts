"use client";

/** Beginner or full view of the home page. Kept in this browser; new visitors start with the simple one. */
import { useSyncExternalStore } from "react";

export type Mode = "PEMULA" | "PENUH";
const KEY = "view-mode";
let current: Mode | null = null;
const listeners = new Set<() => void>();

function read(): Mode {
  if (current) return current;
  try {
    current = localStorage.getItem(KEY) === "PENUH" ? "PENUH" : "PEMULA";
  } catch {
    current = "PEMULA";
  }
  return current;
}

function set(mode: Mode) {
  current = mode;
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    /* private browsing: works for this visit only */
  }
  for (const l of listeners) l();
}

export function useMode(): [Mode, typeof set] {
  const mode = useSyncExternalStore((cb) => (listeners.add(cb), () => void listeners.delete(cb)), read, () => "PEMULA" as const);
  return [mode, set];
}
