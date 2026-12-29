"use client";

/** The visitor's account size and risk, kept in this browser and shared by every calculator on the page. */
import { useSyncExternalStore } from "react";

export type Account = { equity: number; riskPct: number };
const KEY = "position-size";
const DEFAULTS: Account = { equity: 1000, riskPct: 0.5 };
let current: Account | null = null;
const listeners = new Set<() => void>();

function read(): Account {
  if (current) return current;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Account> | null;
    current = { equity: Number(v?.equity) || DEFAULTS.equity, riskPct: Number(v?.riskPct) || DEFAULTS.riskPct };
  } catch {
    current = DEFAULTS;
  }
  return current;
}

function set(patch: Partial<Account>) {
  current = { ...read(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* private browsing: works for this visit only */
  }
  for (const l of listeners) l();
}

export function useAccount(): [Account, typeof set] {
  const v = useSyncExternalStore((cb) => (listeners.add(cb), () => void listeners.delete(cb)), read, () => DEFAULTS);
  return [v, set];
}
