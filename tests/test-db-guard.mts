/**
 * Guard for tests that write synthetic records.
 *
 * Ordinary databases must end in "_test". Supabase projects use the internal
 * database name "postgres", so they require BOTH an explicit opt-in and an
 * exact project-ref match against the direct database hostname.
 */
export function assertTestDatabase(): void {
  const raw = process.env.APP_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    throw new Error("Refusing database-writing test: set APP_DATABASE_URL or DATABASE_URL to a valid dedicated test database URL.");
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing database-writing test while NODE_ENV=production.");
  }

  const databaseName = decodeURIComponent(url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname);
  const isSupabaseHost = url.hostname.endsWith(".supabase.co") || url.hostname.endsWith(".supabase.com");
  if (isSupabaseHost) {
    const suffix = ".supabase.co";
    const hostRef = url.hostname.startsWith("db.") && url.hostname.endsWith(suffix)
      ? url.hostname.slice(3, -suffix.length)
      : undefined;
    const configuredRef = process.env.SUPABASE_TEST_PROJECT_REF?.trim();
    const explicitlyAllowed =
      process.env.ALLOW_TEST_DB_NAME === "1" &&
      Boolean(configuredRef) &&
      hostRef === configuredRef;

    if (!explicitlyAllowed) {
      throw new Error("Refusing Supabase database-writing test: set ALLOW_TEST_DB_NAME=1 and SUPABASE_TEST_PROJECT_REF to the exact project ref matching db.<ref>.supabase.co.");
    }
    console.log(`Test database guard: explicit Supabase test project ${hostRef} accepted.`);
    return;
  }

  if (!databaseName.endsWith("_test")) {
    throw new Error(`Refusing database-writing test: database "${databaseName || "(missing)"}" must end in "_test". For a dedicated Supabase test project, use the explicit project-ref opt-in documented in tests/test-db-guard.mts.`);
  }
  console.log(`Test database guard: dedicated "${databaseName}" database accepted.`);
}
