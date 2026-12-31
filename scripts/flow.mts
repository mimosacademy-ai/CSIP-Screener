/**
 * Writes down the daily basket of the order-flow rule and what became of the older ones. Paper only.
 *
 *   npx tsx scripts/flow.mts [--out lab] [--cache .lab-cache] [--from 2026-11-01 --to 2026-12-01]
 *
 * The dates are for checking the code against old data. Never use them on the real record.
 */
const { watchFlow } = await import("../src/lib/lab/flow");
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
const day = (name: string) => { const v = arg(name); return v ? Date.parse(`${v}T00:00:00Z`) : undefined; };
await watchFlow(arg("out") ?? "lab", arg("cache") ?? ".lab-cache", { fromMs: day("from"), toMs: day("to") });
export {};
