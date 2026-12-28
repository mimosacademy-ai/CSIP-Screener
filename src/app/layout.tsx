import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import "./nav.css";
import { HeaderStatus } from "@/components/HeaderStatus";

export const metadata: Metadata = {
  title: "Crypto Signal Intelligence · Multi-Timeframe Screening",
  description:
    "Continuous screening of the Top 150 USDT perpetual pairs with Ultimate SMC, VuManChu Cipher B, EMA200, ASI(10), MACD and ATR14, multi-timeframe confirmation, risk management and genuine historical backtesting.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="min-h-screen flex flex-col">
          <header className="border-b border-[#1e2430] bg-[#0a0c10] sticky top-0 z-40">
            <div className="px-4 h-12 flex items-center gap-6">
              <Link href="/" className="flex items-center gap-2 shrink-0">
                <span className="text-[13px] font-semibold tracking-wide">
                  CRYPTO <span className="text-[#31c0ff]">SIGNAL INTELLIGENCE</span>
                </span>
              </Link>
              <nav className="flex items-center gap-1 text-[12px]">
                <Link className="nav-link" href="/">
                  Scanner
                </Link>
                <Link className="nav-link" href="/history">
                  Signal History
                </Link>
                <Link className="nav-link" href="/mcp">
                  MCP Tools
                </Link>
                <Link className="nav-link" href="/settings">
                  Settings
                </Link>
              </nav>
              <div className="ml-auto flex items-center gap-3 text-[11px] text-muted">
                <HeaderStatus />
              </div>
            </div>
          </header>
          <main className="flex-1 min-w-0">{children}</main>
        </div>
      </body>
    </html>
  );
}
