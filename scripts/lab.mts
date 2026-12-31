/**
 * The research lab, run outside the web server: on GitHub's free runners by a schedule, or on any computer.
 *
 *   npx tsx scripts/lab.mts study  [--tf 15m,1h,4h] [--pairs 50] [--from 2023-01] [--random 60] [--out lab]
 *   npx tsx scripts/lab.mts trial  [--tf 15m,1h,4h] [--most 16] [--out lab]
 *   npx tsx scripts/lab.mts shadow [--out lab]
 *
 * It reads the public archive only. No key, no password and no database: what it finds is written to files, and the
 * server reads those and lets the operator decide.
 */
import { fork } from "node:child_process";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";

// Some modules it shares with the server open a database when they are loaded. It is never used here.
process.env.DATABASE_URL ??= "postgres://none:none@127.0.0.1:1/none";
const { runJob } = await import("../src/lib/lab/evaluate");
const { loadPair } = await import("../src/lib/lab/history");

if (process.argv[2] === "worker") {
  process.on("message", async (m: { id: number; load: Parameters<typeof loadPair>[0]; job: Parameters<typeof runJob>[1] }) => {
    try {
      const pair = await loadPair(m.load);
      process.send?.({ id: m.id, result: pair ? runJob(pair, m.job) : null });
    } catch (err) {
      process.send?.({ id: m.id, error: (err as Error).stack });
    }
  });
} else {
  const { main } = await import("../src/lib/lab/cli");
  const workers = () => Array.from({ length: Math.max(1, Number(process.env.LAB_WORKERS) || cpus().length) }, () => fork(fileURLToPath(import.meta.url), ["worker"], { execArgv: process.execArgv }));
  await main(process.argv.slice(2), workers);
  process.exit(0);
}
