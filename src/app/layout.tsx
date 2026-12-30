import type { Metadata, Viewport } from "next";
import { Archivo } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import "./nav.css";
import { HeaderStatus } from "@/components/HeaderStatus";
import { Nav } from "@/components/Nav";
import { SITE, siteUrl } from "@/lib/site";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });
const url = siteUrl();

export const viewport: Viewport = { themeColor: "#0a1a33" };
export const metadata: Metadata = {
  ...(url && { metadataBase: new URL(url), alternates: { canonical: "./" } }),
  title: { default: SITE.title, template: `%s | ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  openGraph: { type: "website", siteName: SITE.name, title: SITE.title, description: SITE.description, locale: "ms_MY", ...(url && { url: "./" }) },
  twitter: { card: "summary_large_image", title: SITE.title, description: SITE.description },
};

const schema = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE.name,
  description: SITE.description,
  applicationCategory: "EducationalApplication",
  operatingSystem: "Web",
  inLanguage: ["ms", "en"],
  isAccessibleForFree: true,
  ...(url && { url }),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        <header className="site-header">
          <div>
            <Link href="/" className="brand">
              <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="1" y="2" width="10" height="5" rx="1.5" fill="var(--bull)" />
                <rect x="13" y="2" width="10" height="5" rx="1.5" fill="var(--bull)" />
                <rect x="1" y="9.5" width="10" height="5" rx="1.5" fill="var(--bear)" />
                <rect x="13.75" y="10.25" width="8.5" height="3.5" rx="1" fill="none" stroke="var(--faint)" strokeWidth="1.5" />
                <rect x="1" y="17" width="10" height="5" rx="1.5" fill="var(--bull)" />
                <rect x="13.75" y="17.75" width="8.5" height="3.5" rx="1" fill="none" stroke="var(--faint)" strokeWidth="1.5" />
              </svg>
              {SITE.name}
            </Link>
            <Nav />
            <div className="status">
              <HeaderStatus />
            </div>
          </div>
        </header>
        <main id="content" tabIndex={-1} className="outline-none">
          {children}
        </main>
        <footer className="site-footer" lang="ms">
          <div>
            <p className="max-w-[72ch]">
              {SITE.name} ialah alat belajar. Isyaratnya belum terbukti untung, ia tidak membuat sebarang order, dan ia bukan nasihat kewangan. Data pasaran datang terus daripada bursa futures.
            </p>
            <ul>
              <li>
                <Link className="link" href="/belajar#ujian">
                  Keputusan ujian
                </Link>
              </li>
              <li>
                <Link className="link" href="/system">
                  Status sistem
                </Link>
              </li>
            </ul>
          </div>
        </footer>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
      </body>
    </html>
  );
}
