/** Says whether the database in DATABASE_URL has what this version needs. Reads only. Run it before a deployment: npm run db:check */
import "dotenv/config";
const { db, pool } = await import("../src/db");
const { readLayout } = await import("../src/db/layout");
const missing = await readLayout(db).finally(() => pool.end());
console.log(missing.length ? `Missing (${missing.length}):\n${missing.map((m) => `  ${m}`).join("\n")}` : "The database has every table and column this version needs.");
process.exitCode = missing.length ? 1 : 0;
