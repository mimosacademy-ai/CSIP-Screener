import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { databaseUrl as readUrl } from "./url";

const databaseUrl = readUrl();

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    // Free databases allow about 20 connections, and during a deploy two copies of the app are open.
    max: 5,
  });

// An idle connection that the database closes is replaced on the next query. Without a listener it would stop the app.
if (!pool.listenerCount("error")) pool.on("error", (err) => console.error("[db] idle connection lost:", err.message));

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);
