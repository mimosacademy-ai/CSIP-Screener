/** The host's health check while the database and the exchanges do not answer. No network. Run: npm run test:health */
import "./env.mts";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail)}`}`);
}

// A database that takes the connection and then says nothing, and exchanges that never answer.
const silent = createServer(() => undefined);
await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
process.env.DATABASE_URL = process.env.APP_DATABASE_URL = `postgres://u:p@127.0.0.1:${(silent.address() as AddressInfo).port}/x`;
process.env.DISABLE_SCHEDULER = "1";
globalThis.fetch = () => new Promise<Response>(() => undefined);

const { GET } = await import("../src/app/api/health/route");
const { within } = await import("../src/lib/within");

/** The host gives up after 5 seconds. */
const HOST_LIMIT_MS = 5_000;
async function ask(query = "") {
  const t = Date.now();
  const res = await GET(new Request(`http://localhost/api/health${query}`));
  return { ms: Date.now() - t, status: res.status, body: res.status === 204 ? null : await res.json() };
}

console.log("The host's health check");
const cold = await ask();
check("answers in time when nothing else does", cold.ms < HOST_LIMIT_MS / 2, cold.ms);
check("with 200, so that the app is not restarted", cold.status === 200, cold.status);
check("and says that the database did not answer", cold.body.status === "degraded" && cold.body.database.ok === false && /No answer/.test(cold.body.database.error), cold.body.database);
check("and does not invent an exchange or a scan", cold.body.provider === null && cold.body.scan === null);
const many = await Promise.all(Array.from({ length: 8 }, () => ask()));
check("eight at once are as quick", many.every((r) => r.ms < HOST_LIMIT_MS / 2 && r.status === 200), many.map((r) => r.ms));
check("the short form asks nobody", (await ask("?brief=1")).status === 204);

console.log("An answer with a time limit");
check("a quick one is passed on", (await within(Promise.resolve(7), 50)) === 7);
check("a failure stays the same failure", (await within(Promise.reject(new Error("no")), 50).catch((e: Error) => e.message)) === "no");
check("a late one is an error", /No answer within/.test(await within(new Promise<string>(() => undefined), 20).catch((e: Error) => e.message)));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
