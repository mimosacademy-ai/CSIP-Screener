import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const url = siteUrl();
  return url ? ["", "/trade", "/belajar", "/screener", "/performance", "/backtest"].map((path) => ({ url: `${url}${path}` })) : [];
}
