"use client";

/** Signals, results, research, agents and the system in a line, with Trade beside the signals; the rest behind More. On a narrow screen both lists open from Menu. */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const MAIN = [
  ["/", "Signals"],
  ["/trade", "Trade"],
  ["/paper", "Paper"],
  ["/performance", "Performance"],
  ["/intelligence", "Research"],
  ["/agents", "Agents"],
  ["/system", "System"],
] as const;
const MORE = [
  ["/belajar", "Belajar"],
  ["/history", "History"],
  ["/screener", "Screener"],
  ["/learning", "Learning Lab"],
  ["/backtest", "Backtest"],
  ["/settings", "Settings"],
  ["/mcp", "MCP tools"],
] as const;

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState<"MENU" | "MORE" | null>(null);
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      box.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
    };
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(null);
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", away);
    };
  }, [open]);

  const item = ([href, label]: readonly [string, string]) => (
    <li key={href}>
      <Link className="nav-link" href={href} aria-current={path === href ? "page" : undefined} onClick={() => setOpen(null)}>
        {label}
      </Link>
    </li>
  );
  const here = MORE.find(([href]) => href === path);
  return (
    <nav ref={box} className="site-nav" aria-label="Main">
      <button className="btn nav-toggle" aria-expanded={open === "MENU"} aria-controls="nav-panel" onClick={() => setOpen(open === "MENU" ? null : "MENU")}>
        {open === "MENU" ? "Close" : "Menu"}
      </button>
      <div id="nav-panel" className={`nav-panel ${open === "MENU" ? "opens" : ""}`} data-open={open === "MENU" || undefined}>
        <ul>{MAIN.map(item)}</ul>
        <div className="nav-more" data-open={open === "MORE" || undefined}>
          <button className="nav-link" aria-current={here ? "page" : undefined} aria-expanded={open === "MORE"} aria-controls="nav-more" onClick={() => setOpen(open === "MORE" ? null : "MORE")}>
            {here ? here[1] : "More"}
            <span aria-hidden className="turn">
              ▾
            </span>
          </button>
          <ul id="nav-more" className={open === "MORE" ? "opens" : undefined}>
            {MORE.map(item)}
          </ul>
        </div>
      </div>
    </nav>
  );
}
