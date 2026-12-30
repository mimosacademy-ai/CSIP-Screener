/** Name, address and description of the site, for the header, the metadata and the search engines. */
export const SITE = {
  name: "Screener Cripto",
  title: "Screener Cripto: belajar membaca pasaran crypto",
  description: "Alat belajar yang menyaring USDT perpetual futures dengan Ultimate SMC dan VuManChu Cipher B, serta menunjukkan syarat yang sudah dan belum dipenuhi. Akaun latihan sahaja, tiada order dibuat.",
} as const;

/** The public address. Render sets RENDER_EXTERNAL_URL. Without either no canonical address is given, which is better than a wrong one. */
export const siteUrl = (): string | null => (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "") || null;
