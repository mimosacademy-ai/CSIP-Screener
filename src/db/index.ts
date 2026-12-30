import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { counters } from "@/lib/metrics";
import { databaseUrl as readUrl } from "./url";

const databaseUrl = readUrl();

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __dbCounted?: boolean;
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

/** Counts what the database is asked, for the system page. Every query goes through a connection, inside a transaction or not. */
type Counted = { query: (...a: unknown[]) => unknown; __counted?: true };
if (!globalForDb.__dbCounted) {
  globalForDb.__dbCounted = true;
  pool.on("connect", (client) => {
    const c = client as unknown as Counted;
    if (c.__counted) return;
    c.__counted = true;
    const ask = c.query.bind(client);
    c.query = (...a) => {
      const started = Date.now();
      const done = () => void (counters.dbMs += Date.now() - started);
      counters.dbQueries++;
      // The pool asks with a callback, a transaction with a promise.
      const last = a.length - 1;
      const back = a[last];
      if (typeof back === "function") a[last] = (...r: unknown[]) => { done(); (back as (...x: unknown[]) => void)(...r); };
      const answer = ask(...a);
      if (answer instanceof Promise) answer.then(done, done);
      return answer;
    };
  });
}

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);
