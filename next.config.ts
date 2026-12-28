import type { NextConfig } from "next";

// Room for restoring a backup file; the default of 10 MB would cut it off.
const nextConfig: NextConfig = { experimental: { proxyClientMaxBodySize: "100mb" } };

export default nextConfig;
