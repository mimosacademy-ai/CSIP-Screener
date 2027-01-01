/**
 * The weekly report: what each timeframe made, its weakest and strongest strategy beside what history says of them, the
 * best change that was tested, and the decision that waits for the operator. It reads what is stored and changes nothing.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentMemory, signalConfigs } from "@/db/schema";
import { sharedAnswer } from "@/lib/answers";
import { type AppSettings, SIGNAL_TIMEFRAMES, type SignalTimeframe } from "@/lib/config";
import { compareForward, type Forward, promotionProblem, runningConfigs } from "@/lib/lab/registry";
import { LAB_RULES, type LabState } from "@/lib/lab/report";
import { labState } from "@/lib/lab/sync";
import { getSettings } from "@/lib/settings";

/** Below this many signals a strategy or timeframe is not judged. */
export const ENOUGH = 100;

/** Average with its 95% range. Trades of one hour share a market, so the true range is wider; it is used to flag, not to conclude. */
export const rangeOf = (n: number, r: number, sq: number) => { const m = r / n; const half = n > 1 ? 1.96 * Math.sqrt(Math.max(0, sq / n - m * m) / (n - 1)) : Infinity; return { average: m, low: m - half, high: m + half }; };

export type Verdict = "LOSES" | "WINS" | "UNPROVEN" | "TOO_FEW";
/** AGREES: history says the same for certain. OPPOSITE: history says the contrary for certain. UNCLEAR: it does not say. */
export type History = "AGREES" | "OPPOSITE" | "UNCLEAR" | "NOT_TESTED";
export type LiveRow = { tf: string; strategy: string; n: number; wins: number; r: number; sq: number; weekN: number; weekR: number };
export type Challenger = { id: string; tf: SignalTimeframe; against: string; forward: Forward | null; problem: string | null };

const judge = (trades: number, low: number | null, high: number | null): Verdict => (trades < ENOUGH || low === null || high === null ? "TOO_FEW" : high < 0 ? "LOSES" : low > 0 ? "WINS" : "UNPROVEN");

/** What waits for the operator on one timeframe. M15 is measured for research only, so nobody is asked to approve anything there. */
const waiting = (challengers: Challenger[], tf: SignalTimeframe) => {
  const mine = challengers.filter((c) => c.tf === tf);
  return { watched: mine.length, ready: (tf === "15m" ? [] : mine.filter((c) => c.problem === null)).map((c) => ({ id: c.id, against: c.against, forward: c.forward })) };
};

export function buildDigest(live: LiveRow[], state: Pick<LabState, "trials">, challengers: Challenger[]) {
  const trials = state.trials.filter((t) => t.rules === LAB_RULES);
  return SIGNAL_TIMEFRAMES.map((tf) => {
    const mine = live.filter((x) => x.tf === tf && x.n > 0), sum = (k: "n" | "wins" | "r" | "sq" | "weekN" | "weekR") => mine.reduce((a, x) => a + x[k], 0);
    const n = sum("n"), all = n > 1 ? rangeOf(n, sum("r"), sum("sq")) : null;
    const strategies = mine.filter((x) => x.n >= ENOUGH).map((x) => {
      const g = rangeOf(x.n, x.r, x.sq), verdict = judge(x.n, g.low, g.high);
      const t = trials.find((y) => y.tf === tf && y.kind === "STRATEGY" && y.group === x.strategy)?.tried, past = t ? judge(t.trades, t.low, t.high) : "TOO_FEW";
      const history: History = past === "TOO_FEW" ? "NOT_TESTED" : past === "UNPROVEN" || verdict === "UNPROVEN" ? "UNCLEAR" : past === verdict ? "AGREES" : "OPPOSITE";
      return { id: x.strategy, trades: x.n, winRate: x.wins / x.n, ...g, verdict, history, past: t && past !== "TOO_FEW" ? { trades: t.trades, average: t.expectancy, verdict: past } : null };
    }).sort((a, b) => a.average - b.average);
    const best = trials.filter((t) => t.tf === tf && t.verdict === "BETTER" && t.tried.expectancy !== null).sort((a, b) => (b.tried.expectancy as number) - (a.tried.expectancy as number))[0];
    return {
      tf, trades: n, winRate: n ? sum("wins") / n : null, average: n ? sum("r") / n : null, low: all?.low ?? null, high: all?.high ?? null, verdict: judge(n, all?.low ?? null, all?.high ?? null),
      week: { trades: sum("weekN"), average: sum("weekN") ? sum("weekR") / sum("weekN") : null },
      judged: strategies.length,
      weakest: strategies[0] && strategies[0].average < 0 ? strategies[0] : null, strongest: (strategies.at(-1)?.average ?? 0) > 0 ? strategies.at(-1) ?? null : null,
      idea: best ? { kind: best.kind, group: best.group, text: best.idea, trades: best.tried.trades, average: best.tried.expectancy as number, running: best.running.expectancy, profitable: (best.tried.low ?? -1) > 0 } : null,
      ...waiting(challengers, tf),
    };
  });
}
export type Digest = ReturnType<typeof buildDigest>;

/** The configurations that are watched, and why each may not run yet. */
export async function challengersNow(s: AppSettings): Promise<Challenger[]> {
  const [state, running, watched] = await Promise.all([labState(), runningConfigs(), db.select().from(signalConfigs).where(eq(signalConfigs.stage, "SHADOW"))]);
  const by = state.shadow?.by ?? {};
  return watched.map((c) => { const tf = c.tf as SignalTimeframe, f = compareForward(by, c.id, running[tf].id); return { id: c.id, tf, against: running[tf].id, forward: f, problem: promotionProblem(c, f, s.lab, "USER") }; });
}

/** Signals that ended before `to`; those since `from` are also counted apart as the week. */
export async function makeDigest(s: AppSettings, from: number, to: number): Promise<Digest> {
  const start = new Date(from).toISOString(), end = new Date(to).toISOString();
  const [live, state, challengers] = await Promise.all([
    db.execute(sql`select tf, strategy, count(*)::int as n, (count(*) filter (where r > 0))::int as wins, sum(r)::float8 as r, sum(r * r)::float8 as sq,
      (count(*) filter (where closed_at >= ${start}::timestamptz))::int as "weekN", coalesce(sum(r) filter (where closed_at >= ${start}::timestamptz), 0)::float8 as "weekR"
      from signal_ledger where r is not null and closed_at < ${end}::timestamptz group by tf, strategy`),
    labState(), challengersNow(s),
  ]);
  return buildDigest(live.rows as LiveRow[], state, challengers);
}

const NAME: Record<SignalTimeframe, string> = { "15m": "M15", "1h": "H1", "4h": "H4" };
const SAYS: Record<Verdict, string> = { LOSES: "rugi", WINS: "untung", UNPROVEN: "belum terbukti", TOO_FEW: "data belum cukup" };
const r3 = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}R`;
/** The alert, short enough for a phone. In the operator's language, like the report on the page. */
export function digestAlert(d: Digest): { title: string; message: string } {
  const ready = d.flatMap((f) => f.ready.map((c) => c.id));
  const lines = d.map((f) => `${NAME[f.tf]}: ${SAYS[f.verdict]}${f.average === null ? "" : `, ${((f.winRate ?? 0) * 100).toFixed(1)}% menang, ${r3(f.average)} daripada ${f.trades} isyarat`}`);
  return {
    title: ready.length ? `Laporan mingguan: ${ready.length} preset menunggu keputusan anda` : "Laporan mingguan: tiada keputusan diperlukan",
    message: [...lines, ready.length ? `Sedia untuk diluluskan: ${ready.join(", ")}. Buka halaman Research.` : "Laporan ini tidak mengubah tetapan."].join("\n"),
  };
}

const WEEK = 7 * 86_400_000;
/** The newest stored report; what waits for a decision is read anew, because it may have been decided since. Until the first one is written, the same report over the last seven days, marked as not stored. */
export const digestNow = () => sharedAnswer("weekly-digest", async () => {
  const [row] = await db.select({ to: agentMemory.periodTo, results: agentMemory.results }).from(agentMemory)
    .where(and(eq(agentMemory.kind, "RESULT"), eq(agentMemory.agent, "CHIEF"), sql`${agentMemory.results} -> 'digest' is not null`)).orderBy(sql`${agentMemory.periodTo} desc`).limit(1);
  const stored = row?.to ? (row.results as { digest: Digest }).digest : null;
  const to = stored && row.to ? row.to.getTime() : Date.now();
  const s = await getSettings();
  let digest = stored;
  if (digest) { const now = await challengersNow(s); digest = digest.map((f) => ({ ...f, ...waiting(now, f.tf) })); }
  else digest = await makeDigest(s, to - WEEK, to);
  return { stored: stored !== null, from: to - WEEK, to, digest };
});
export type WeeklyDigest = Awaited<ReturnType<typeof digestNow>>;
