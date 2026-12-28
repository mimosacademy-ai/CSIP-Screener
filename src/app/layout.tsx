import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import "./nav.css";
import { HeaderStatus } from "@/components/HeaderStatus";
import { Nav } from "@/components/Nav";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

export const metadata: Metadata = {
  title: "Confluence: SMC and Cipher B signals",
  description:
    "Scans USDT perpetual futures on 15-minute candles for Ultimate SMC and VuManChu Cipher B setups, judged by a panel of agents and followed on a paper account.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>
        <header className="border-b border-[var(--border)]">
          <div className="px-3 sm:px-6 py-2 flex flex-wrap items-center gap-x-6 gap-y-1">
            <Link href="/" className="font-semibold text-[16px]" style={{ fontStretch: "85%" }}>
              Confluence
            </Link>
            <div className="overflow-x-auto max-w-full">
              <Nav />
            </div>
            <div className="ml-auto flex items-center gap-4 text-[13px]">
              <HeaderStatus />
            </div>
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
