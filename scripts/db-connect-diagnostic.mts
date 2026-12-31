import { Client } from "pg";

const raw = process.env.APP_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!raw) {
  console.error("[db-diagnostic] DATABASE_URL/APP_DATABASE_URL is not set");
  process.exit(1);
}

let parsed: URL;
try {
  parsed = new URL(raw);
} catch {
  console.error("[db-diagnostic] Database URL is not a valid URL");
  process.exit(1);
}

const usernamePrefix = decodeURIComponent(parsed.username).slice(0, 8) || "(empty)";
console.log("[db-diagnostic] target", JSON.stringify({
  hostname: parsed.hostname,
  port: parsed.port || "5432",
  usernamePrefix,
}));

const client = new Client({ connectionString: raw, connectionTimeoutMillis: 12000 });
try {
  await client.connect();
  console.log("[db-diagnostic] PostgreSQL connection: PASS");
} catch (error) {
  const err = error as NodeJS.ErrnoException;
  const safeMessage = String(err.message || error)
    .replace(/postgres(?:ql)?:\/\/[^\s@]+@[^\s]+/gi, "[redacted connection URL]")
    .replace(/password\s*=\s*[^\s,;]+/gi, "password=[redacted]");
  console.error("[db-diagnostic] PostgreSQL connection: FAIL");
  console.error("[db-diagnostic] error", JSON.stringify({
    name: err.name,
    code: err.code ?? null,
    message: safeMessage,
  }));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
