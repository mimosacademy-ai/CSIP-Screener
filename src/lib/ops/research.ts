/** The research page: every strategy with its rule, its results alone on history and live, and what the agents have learned. */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { OPPORTUNITY_STRATEGIES, SIGNAL_TIMEFRAMES } from "@/lib/config";
import { sharedAnswer } from "@/lib/answers";
import { SHARED_RULES, strategyRegister } from "@/lib/engine/strategies";
import { LAB_RULES } from "@/lib/lab/report";
import { labState } from "@/lib/lab/sync";
import { getSettings } from "@/lib/settings";
import { knowledge } from "./view";

async function read() {
  const [s, state, known, live] = await Promise.all([
    getSettings(), labState(), knowledge(),
    db.execute(sql`select tf, strategy, count(*)::int as n, avg(r)::float8 as average from signal_ledger where r is not null group by tf, strategy`),
  ]);
  const rows = live.rows as Array<{ tf: string; strategy: string; n: number; average: number }>;
  return {
    rules: LAB_RULES, shared: SHARED_RULES, knowledge: known,
    strategies: strategyRegister(s.opportunities.strategies).map((e) => ({
      ...e,
      results: SIGNAL_TIMEFRAMES.map((tf) => {
        const t = state.trials.find((x) => x.tf === tf && x.kind === "STRATEGY" && x.group === e.id && x.rules === LAB_RULES), l = rows.find((x) => x.tf === tf && x.strategy === e.id);
        return { tf, alone: t ? { trades: t.tried.trades, average: t.tried.expectancy, low: t.tried.low, high: t.tried.high, winRate: t.tried.winRate, profitFactor: t.tried.profitFactor, fromMs: t.fromMs, toMs: t.toMs } : null, live: l ? { trades: l.n, average: l.average } : null };
      }),
    })),
    trials: state.trials.filter((t) => t.kind === "HYPOTHESIS").slice(-30).reverse().map((t) => ({ tf: t.tf, group: t.group, idea: t.idea, verdict: t.verdict, reason: t.reason, at: t.at })), count: OPPORTUNITY_STRATEGIES.length,
  };
}
export type Research = Awaited<ReturnType<typeof read>>;
export const researchNow = (): Promise<Research> => sharedAnswer("research-page", read);
