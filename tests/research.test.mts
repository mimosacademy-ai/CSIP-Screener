/**
 * The research loop against a real database, on made-up candles. It covers what a restart, a second process, a pause
 * or a fault may do to it. DATABASE_URL must point at a database whose name ends in "test".
 */
import "./env.mts";
import { and, eq } from "drizzle-orm";
import { db } from "../src/db";
import { agentEvents, improvementProposals, instruments, researchExperiments, researchUnits, strategyVersions } from "../src/db/schema";
import { TF_MS, type Timeframe } from "../src/lib/config";
import { getEffectiveSettings } from "../src/lib/engine/presets";
import { settled } from "../src/lib/intel/orchestrator";
import { ensureBaseVersion } from "../src/lib/learning/versions";
import type { Candle } from "../src/lib/providers/types";
import { enqueue, experiments, holdReason, moveExperiment, pack, plan, shadowOf, step, unpack } from "../src/lib/research/runner";

if (!/test$/.test(new URL(process.env.DATABASE_URL as string).pathname)) { console.error("DATABASE_URL must point at a test database"); process.exit(2); }

let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => { if (ok) pass++; else fail++; console.log(`  ${ok ? "✓" : "✗"} ${label}${ok ? "" : ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); };
const section = (t: string) => console.log(`\n${t}`);
const DAY = 86_400_000;
const now = Math.floor(Date.now() / (4 * 3_600_000)) * 4 * 3_600_000;

function candles(symbol: string, tf: Timeframe, toMs: number): Candle[] {
  const n = 6_500;
  let a = [...symbol].reduce((x, c) => x * 31 + c.charCodeAt(0), 7) & 0x7fffffff, price = 100;
  const rnd = () => ((a = (Math.imul(a, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  // The same candle has the same values whatever the end of the request is.
  const first = Math.floor((now + 400 * DAY) / TF_MS[tf]) - 9_500;
  const out: Candle[] = [];
  for (let i = 0; i < 9_500; i++) {
    const open = price, close = open * (1 + (rnd() - 0.5) * 0.02 + Math.sin(i / 70) * 0.002);
    price = close;
    const at = (first + i) * TF_MS[tf];
    if (at + TF_MS[tf] <= toMs) out.push({ openTimeMs: at, closeTimeMs: at + TF_MS[tf] - 1, open, close, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, volume: 100 + rnd() * 900, closed: true } as unknown as Candle);
  }
  return out.slice(-n);
}
let asked: Array<{ symbol: string; tf: Timeframe }> = [];
const load = async (symbol: string, tf: Timeframe) => { asked.push({ symbol, tf }); return candles(symbol, tf, now); };
const rest = async () => {};
const one = async (id: number) => (await db.select().from(researchExperiments).where(eq(researchExperiments.id, id)))[0];
const units = (id: number) => db.select().from(researchUnits).where(eq(researchUnits.experimentId, id));

await db.delete(researchUnits);
await db.delete(researchExperiments);
await db.delete(agentEvents);
await ensureBaseVersion();
await db.delete(instruments);
await db.insert(instruments).values(["ZZAUSDT", "ZZBUSDT", "ZZCUSDT"].map((symbol, i) => ({ symbol, baseCoin: symbol.slice(0, 3), quoteCoin: "USDT", provider: "okx", rank: -10 + i }) as typeof instruments.$inferInsert));
const base = await getEffectiveSettings();
const s = { ...base, research: { ...base.research, enabled: true, pairs: 3 } };
const versionsBefore = JSON.stringify(await db.select().from(strategyVersions).orderBy(strategyVersions.id));

section("Asking");
const first = await enqueue({ kind: "ABLATION", tf: "4h", by: "SYSTEM", settings: s, now });
const id = first.id as number;
check("a question is stored with its three pairs", (await one(id)).unitsTotal === 3 && (await one(id)).status === "QUEUED");
check("the same question is refused", (await enqueue({ kind: "ABLATION", tf: "4h", by: "USER", settings: s, now })).id === null);
check("nothing new is planned while one is open", (await plan(s, now)) === null);

section("Working");
await step({ now, rest, load });
check("one step does one pair", (await units(id)).length === 1 && (await one(id)).unitsDone === 1);
{
  // Two processes at once: the lease lets one of them work.
  const did = await Promise.all([step({ now, rest, load }), step({ now, rest, load })]);
  check("two processes never do the same piece", did.filter(Boolean).length === 1 && (await units(id)).length === 2, did);
}
const spec = (await one(id)).spec as { split: { final: { fromMs: number } } };
{
  const last = Math.max(...(await units(id)).flatMap((u) => (u.data as { runs: Array<[string, number[][]]> }).runs.flatMap(([, l]) => l.map((t) => t[2]))));
  check("the search sees nothing of the last part", last < spec.split.final.fromMs, [last, spec.split.final.fromMs]);
}
await moveExperiment(id, "pause");
check("a paused one is left alone", (await step({ now, rest, load })) === null);
await moveExperiment(id, "resume");
{
  // A process that died in the middle of a piece leaves a lease behind.
  await db.update(researchExperiments).set({ status: "RUNNING", lockedUntil: new Date(now + 60_000) }).where(eq(researchExperiments.id, id));
  check("a lease in force is respected", (await step({ now, rest, load })) === null);
  asked = [];
  await step({ now: now + 11 * 60_000, rest, load });
  check("after it runs out the work goes on with the pair that was missing", new Set(asked.map((x) => x.symbol)).size === 1 && (await units(id)).length === 3, asked);
}
for (let i = 0; i < 8 && (await one(id)).status !== "DONE"; i++) await step({ now: now + 12 * 60_000, rest, load });
const done = await one(id);
check("random candles end without a candidate", done.status === "DONE" && done.verdict !== "CANDIDATE", [done.status, done.verdict]);
check("the result keeps every variant, bad ones too", (done.result as { ranked: unknown[] }).ranked.length === 18, (done.result as { ranked: unknown[] }).ranked.length);
check("the running rules' result is kept for the signal list", typeof (done.result as { running: { trades: number } }).running?.trades === "number");
check("a finished one cannot be cancelled", await moveExperiment(id, "cancel").then(() => false, () => true));

section("Faults");
{
  const { id: opt } = await enqueue({ kind: "OPTIMIZE", tf: "4h", by: "USER", settings: s, now });
  const broken = async () => { throw new Error("the exchange did not answer"); };
  let at = now;
  for (let i = 0; i < 3; i++) await step({ now: (at += 60 * 60_000), rest, load: broken });
  const e = await one(opt as number);
  check("three failures stop it and say why", e.status === "FAILED" && /did not answer/.test(e.error ?? ""), [e.status, e.error]);
  check("a failure waits before the next try", (await step({ now: at, rest, load })) === null);
  await moveExperiment(opt as number, "retry");
  await step({ now: at, rest, load });
  check("a retry goes on", (await units(opt as number)).length === 1 && (await one(opt as number)).attempts === 0);
  const again = await enqueue({ kind: "OPTIMIZE", tf: "4h", by: "USER", settings: s, now });
  const keys = async (n: number) => ((await one(n)).spec as { variants: Array<{ key: string }> }).variants.map((v) => v.key);
  const old = new Set(await keys(opt as number));
  check("a second search tries other points", again.id !== null && (await keys(again.id)).every((k) => !old.has(k)));
  const damaged = ((await one(again.id as number)).spec ?? {}) as Record<string, unknown>;
  await db.update(researchExperiments).set({ priority: 0, spec: { ...damaged, variants: [{ key: "x", point: { riskPerTradePct: 50 } }] } }).where(eq(researchExperiments.id, again.id as number));
  await step({ now: at, rest, load });
  check("a stored variant outside the limits is not run", /not a parameter/.test((await one(again.id as number)).error ?? ""), (await one(again.id as number)).error);
  await moveExperiment(again.id as number, "cancel");
  await moveExperiment(opt as number, "cancel");
  check("a cancelled one is never taken again", (await step({ now: at + 40 * DAY, rest, load })) === null);
}

section("Shadow test");
{
  const made = await shadowOf(id, "VMC");
  const sh = made.id as number;
  check("it can be started from a finished search", made.reason === null && sh > 0, made);
  check("it waits a day for new candles", (await step({ now, rest, load })) === null);
  const future = async (symbol: string, tf: Timeframe) => candles(symbol, tf, at);
  let at = now + 40 * DAY;
  const since = ((await one(sh)).spec as { sinceMs: number }).sinceMs;
  for (let i = 0; i < 3; i++) await step({ now: at, rest, load: future });
  const e = await one(sh);
  const times = (await units(sh)).flatMap((u) => (u.data as { runs: Array<[string, number[][]]> }).runs.flatMap(([, l]) => l.map((t) => t[1])));
  check("nothing from before its start counts", times.length > 0 && times.every((t) => t >= since), times.length);
  check("a day later it compares again", e.phase === "DAY2" && (e.nextAt as Date).getTime() === at + DAY, [e.phase, e.status, e.error]);
  at = now + 121 * DAY;
  for (let i = 0; i < 3; i++) await step({ now: at, rest, load: future });
  check("it ends after 120 days whatever happened", (await one(sh)).status === "DONE", (await one(sh)).status);
}

section("What research may not touch");
await settled();
check("no version was changed or activated", JSON.stringify(await db.select().from(strategyVersions).orderBy(strategyVersions.id)) === versionsBefore || (await db.select().from(improvementProposals)).length > 0);
check("the running version is the same", (await getEffectiveSettings()).strategyVersion === base.strategyVersion);
check("each event is on record once", (await db.select().from(agentEvents).where(and(eq(agentEvents.type, "RESEARCH_ENDED")))).length === 2);
check("the list shows failed and cancelled ones too", (await experiments()).some((e) => e.status === "CANCELLED"));
check("it stands back for a scan", holdReason(s, { scanning: true, nextScanAt: null }) === "A scan is running" && holdReason(s, { scanning: false, nextScanAt: Date.now() + 5_000 }) !== null && holdReason(base, { scanning: false, nextScanAt: null }) === (base.research.enabled ? null : "Research is turned off"));
{
  const t = { symbol: "A", long: true, at: 5, exit: 9, r: 1.25, risk: 0.5, hold: 3, regime: "RANGING" as const, score: 80 };
  check("a stored trade reads back the same", JSON.stringify(unpack("A", pack(t))) === JSON.stringify(t));
}

console.log(`\nRESULTS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
