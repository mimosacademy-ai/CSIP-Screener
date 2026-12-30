"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/", "Signals"],
  ["/belajar", "Belajar"],
  ["/agents", "Agents"],
  ["/performance", "Performance"],
  ["/learning", "Learning Lab"],
  ["/screener", "Screener"],
  ["/backtest", "Backtest"],
  ["/history", "History"],
  ["/system", "System"],
  ["/settings", "Settings"],
  ["/mcp", "MCP tools"],
] as const;

export function Nav() {
  const path = usePathname();
  return (
    <nav className="flex flex-wrap items-center gap-1" aria-label="Main">
      {LINKS.map(([href, label]) => (
        <Link key={href} className="nav-link" href={href} aria-current={path === href ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
