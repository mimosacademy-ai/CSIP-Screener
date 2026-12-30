import type { NextConfig } from "next";

/**
 * Nothing on the site comes from another address: scripts, styles, fonts and prices are all served here,
 * so the browser may refuse the rest. Next writes its own inline scripts into pages built in advance, which is why
 * inline is allowed. Development reloads through eval, so the policy is for production only.
 */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // Room for restoring a backup file; the default of 10 MB would cut it off.
  experimental: { proxyClientMaxBodySize: "100mb" },
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy", value: csp }] : []),
      ],
    },
  ],
};

export default nextConfig;
