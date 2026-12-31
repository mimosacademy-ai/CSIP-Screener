/**
 * The database address. APP_DATABASE_URL comes first: a host that made its own database sets
 * DATABASE_URL by itself and can put the old value back, so a database elsewhere needs its own name.
 */
export function databaseUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const raw = env.APP_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (!raw) return undefined;

  // Aiven signs its certificates itself, and the driver refuses those under sslmode=require.
  if (databaseHost(raw) === "aiven") {
    return raw.replace(/([?&]sslmode=)[^&]*/, "$1no-verify");
  }

  // Supabase's shared pooler uses a private CA. For the explicitly isolated test project only,
  // use libpq's encrypted-but-unverified require semantics; never apply this to production URLs.
  const testRef = env.SUPABASE_TEST_PROJECT_REF?.trim();
  if (env.ALLOW_TEST_DB_NAME === "1" && testRef && /^[a-z0-9]{20}$/.test(testRef)) {
    try {
      const parsed = new URL(raw);
      const isPooler = parsed.hostname.endsWith(".pooler.supabase.com");
      const isExactTestUser = decodeURIComponent(parsed.username) === `postgres.${testRef}`;
      if (isPooler && isExactTestUser) {
        parsed.searchParams.set("sslmode", "require");
        parsed.searchParams.set("uselibpqcompat", "true");
        return parsed.toString();
      }
    } catch {
      // Leave malformed URLs untouched so the normal connection path reports the useful error.
    }
  }

  return raw;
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
