/**
 * The database address. APP_DATABASE_URL comes first: a host that made its own database sets
 * DATABASE_URL by itself and can put the old value back, so a database elsewhere needs its own name.
 */
export function databaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const url = env.APP_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  // Aiven signs its certificates itself, and the driver refuses those under sslmode=require. The connection stays encrypted.
  return url && databaseHost(url) === "aiven" ? url.replace(/([?&]sslmode=)[^&]*/, "$1no-verify") : url;
}

/** Whose database it is, without giving the address away. */
export function databaseHost(url = databaseUrl()): "aiven" | "render" | "supabase" | "other" {
  let host = "";
  try {
    host = new URL(url ?? "").hostname;
  } catch {
    /* not an address */
  }
  // Render's internal names have no dots: dpg-xxxx-a.
  return host.endsWith(".aivencloud.com") ? "aiven" : host.endsWith(".render.com") || /^dpg-[^.]+$/.test(host) ? "render" : host.endsWith(".supabase.com") || host.endsWith(".supabase.co") ? "supabase" : "other";
}
