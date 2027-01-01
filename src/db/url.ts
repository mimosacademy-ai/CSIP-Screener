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

/**
 * How to connect. With the certificate of the provider's own authority in DATABASE_CA (the PEM text from the Aiven
 * console) the server has to prove who it is. Without it the connection is encrypted but the server is not checked.
 */
export function databaseConnection(env: Record<string, string | undefined> = process.env): { connectionString: string; ssl?: { ca: string; rejectUnauthorized: true } } | undefined {
  const url = databaseUrl(env);
  if (!url) return undefined;
  // Hosts often store a value on one line.
  const ca = env.DATABASE_CA?.trim().replace(/\\n/g, "\n");
  if (!ca || databaseHost(url) !== "aiven") return { connectionString: url };
  const plain = new URL(url);
  // The driver lets sslmode win over `ssl`, so it has to go.
  for (const k of ["sslmode", "sslrootcert", "uselibpqcompat"]) plain.searchParams.delete(k);
  return { connectionString: plain.toString(), ssl: { ca, rejectUnauthorized: true } };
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
