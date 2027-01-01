/**
 * The final proposal: one answer per production timeframe that joins what every agent found into a single question for
 * the operator. Each setting stands beside what it would become, each agent says what it has to say with its numbers,
 * and the chief draws the conclusion.
 *
 * It reads what is stored and changes nothing. What may run is decided by the same check as the approval itself
 * (promotionProblem), so this page can never offer something that the server would refuse. M15 is research only and is
 * not in it.
 */
import { sharedAnswer } from "@/lib/answers";
import { type AppSettings, OPPORTUNITY_STRATEGIES, type OpportunityStrategy, type SignalTimeframe } from "@/lib/config";
import { rulesByTimeframe } from "@/lib/engine/presets";
import { type CrewId } from "@/lib/intel/orchestrator";
import { type Control, control } from "@/lib/lab/control";
import type { Forward, Guards } from "@/lib/lab/registry";
import { LAB_RULES, type Trial } from "@/lib/lab/report";
import { applyPatch, AXIS_KEYS, axisOf, type AxisKey, baseSettings, type Patch } from "@/lib/lab/space";
import { WATCH_ONLY } from "@/lib/lab/trials";
import { labState } from "@/lib/lab/sync";
import { ENOUGH } from "./digest";
import type { JobId } from "./jobs";
import { AXIS_MS, FRAME_MS, IDEA_MS } from "./malay";
import { operations } from "./view";

const HOUR = 3_600_000;
export const FRAMES = ["1h", "4h"] as const satisfies readonly SignalTimeframe[];

/** FOR: what it found speaks for a change. AGAINST: it speaks for keeping the running settings. NOTE: it has facts but no side. NO_DATA: it has not reported, or too long ago. */
export type Stance = "FOR" | "AGAINST" | "NOTE" | "NO_DATA";
export type Opinion = { agent: CrewId; stance: Stance; text: string };
/** READY: the operator can approve. WATCHING: a candidate still has to prove itself on new candles. KEEP: nothing tested was good enough. */
export type Conclusion = "READY" | "WATCHING" | "KEEP";
type Found = { at: number | null; status: string; result: unknown } | null;
type Candidate = { id: string; patch: Patch; verdict: string; problem: string | null; forward: Forward | null };
export type FrameInput = {
  tf: SignalTimeframe; runningId: string;
  /** What the server runs now, and the same settings without the running configuration. */
  now: AppSettings; base: AppSettings;
  watched: Candidate[]; trials: Trial[];
  study: { compared: number; opened: boolean; verdict: string } | null;
  cause: { hypothesis: string; trades: number; average: number; cost: number } | null;
};

/** Verdicts of a study after which a candidate is watched. */
const PASSED = ["VALIDATED", "LOSES_LESS"];
const r3 = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}R`;
const num = (v: number) => v.toLocaleString("en-US");
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Every setting of a timeframe: now, proposed, as the code has it, and the range in which it may be tried. */
export function settingsOf(tf: SignalTimeframe, now: AppSettings, proposed: AppSettings | null) {
  const code = baseSettings(tf);
  return AXIS_KEYS.map((key: AxisKey) => {
    const a = axisOf(key), v = a.read(now), next = proposed ? a.read(proposed) : v;
    return { key, now: v, next, code: a.read(code), from: a.values[0], to: a.values[a.values.length - 1], changed: next !== v, outside: v < a.values[0] || v > a.values[a.values.length - 1] };
  });
}
const running = (s: AppSettings): OpportunityStrategy[] => OPPORTUNITY_STRATEGIES.filter((k) => s.opportunities.strategies[k]);

/** Ready ones first, then those that passed a study, then the one that has proved most. Only one question is asked at a time. */
const pick = (list: Candidate[]) => [...list].sort((a, b) => Number(a.problem !== null) - Number(b.problem !== null) || Number(a.verdict === WATCH_ONLY) - Number(b.verdict === WATCH_ONLY) || (b.forward?.average ?? -9) - (a.forward?.average ?? -9) || (b.forward?.trades ?? 0) - (a.forward?.trades ?? 0))[0] ?? null;

type Jobs = Partial<Record<JobId, Found>>;
/** What a job found, unless it failed or is too old to speak for the present. */
function fresh<T>(jobs: Jobs, job: JobId, hours: number, now: number): T | null {
  const j = jobs[job];
  return j && j.status === "DONE" && j.at !== null && now - j.at <= hours * HOUR && j.result ? (j.result as T) : null;
}

function opinions(f: FrameInput, c: Candidate | null, jobs: Jobs, guard: Guards, now: number): Opinion[] {
  const name = FRAME_MS[f.tf], out: Opinion[] = [];
  const say = (agent: CrewId, stance: Stance, text: string) => void out.push({ agent, stance, text });
  const silent = (agent: CrewId) => say(agent, "NO_DATA", "Belum ada laporan baharu, jadi pendapatnya tidak dikira.");

  const data = fresh<{ late: boolean; charts: number; failedCharts: number; exchange: string }>(jobs, "DATA", 6, now);
  if (!data) silent("DATA");
  else if (data.late) say("DATA", "AGAINST", "Data pasaran lewat. Tunggu data pulih sebelum menukar tetapan.");
  else say("DATA", "NOTE", `Data ${data.exchange} semasa: ${num(data.charts)} carta dibaca, ${num(data.failedCharts ?? 0)} gagal.`);

  const regime = fresh<{ btc: Record<string, string> }>(jobs, "REGIME", 6, now)?.btc?.[f.tf];
  if (!regime) silent("REGIME");
  else say("REGIME", "NOTE", `Keadaan Bitcoin pada ${name}: ${regime.toLowerCase().replace(/_/g, " ")}. Satu keadaan pasaran sahaja tidak cukup untuk menilai tetapan.`);

  const rows = settingsOf(f.tf, f.now, null), outside = rows.filter((r) => r.outside), own = settingsOf(f.tf, f.base, null).filter((r) => r.now !== r.code);
  const weights = c ? Object.keys(c.patch.set ?? {}).some((k) => k.startsWith("weight")) : false;
  if (outside.length) say("TECHNICAL", "FOR", `Di luar julat ujian: ${outside.map((r) => AXIS_MS[r.key].label).join(", ")}.`);
  else if (weights) say("TECHNICAL", "NOTE", "Calon ini menukar pemberat skor. Skala skor diukur dengan pemberat asal, jadi gred A, B dan C mungkin perlu diukur semula.");
  else say("TECHNICAL", "NOTE", `Semua ${rows.length} nilai berada dalam julat ujian.${own.length ? ` ${own.length} nilai berbeza daripada kod (${own.map((r) => AXIS_MS[r.key].label).join(", ")}), sedangkan kajian sejarah menggunakan nilai dalam kod.` : ""}`);

  const alone = f.trials.filter((t) => t.kind === "STRATEGY" && t.tried.trades >= ENOUGH), won = alone.filter((t) => (t.tried.low ?? -1) > 0), lost = alone.filter((t) => (t.tried.high ?? 1) < 0);
  if (!alone.length) silent("RESEARCHER");
  else say("RESEARCHER", lost.length > alone.length / 2 && !won.length ? "FOR" : "NOTE", `${alone.length} strategi diuji berasingan pada sejarah: ${won.length} terbukti untung, ${lost.length} terbukti rugi.`);

  const perf = fresh<{ frames: Array<{ tf: string; ended: number; winRate: number | null; average: number | null; low: number | null; high: number | null }> }>(jobs, "PERFORMANCE", 6, now)?.frames?.find((x) => x.tf === f.tf);
  const on = running(f.now);
  say("SIGNALS", "NOTE", `${on.length} strategi aktif.${perf ? ` ${num(perf.ended)} isyarat ${name} sudah tamat.` : ""}`);

  const risk = fresh<{ withinLimits: boolean; paperPositions: number; oneSided: boolean }>(jobs, "EXPOSURE", 6, now);
  if (!risk) silent("RISK");
  else if (!risk.withinLimits) say("RISK", "AGAINST", "Akaun simulasi melebihi had risiko. Selesaikan dahulu sebelum menukar tetapan.");
  else say("RISK", "NOTE", `Dalam had risiko, ${risk.paperPositions} posisi simulasi dibuka.${risk.oneSided ? " Kebanyakan isyarat berada pada satu arah." : ""} Cadangan ini tidak menyentuh had risiko atau kos.`);

  if (!perf || perf.average === null) silent("PERFORMANCE");
  else {
    const text = `${r3(perf.average)} setiap isyarat, ${pct(perf.winRate ?? 0)} menang daripada ${num(perf.ended)} isyarat live, termasuk sebelum tetapan terakhir ditukar.`;
    if (perf.ended < ENOUGH) say("PERFORMANCE", "NOTE", `${text} Belum cukup untuk dinilai.`);
    else if ((perf.high ?? 0) < 0) say("PERFORMANCE", "FOR", `${text} Rugi setakat ini.`);
    else if ((perf.low ?? 0) > 0) say("PERFORMANCE", "AGAINST", `${text} Untung setakat ini.`);
    else say("PERFORMANCE", "NOTE", `${text} Untung atau rugi belum pasti.`);
  }

  if (!fresh(jobs, "INVESTIGATE", 72, now)) silent("INVESTIGATOR");
  else if (!f.cause) say("INVESTIGATOR", "NOTE", "Belum ada punca kerugian yang jelas berbanding nasib.");
  else say("INVESTIGATOR", "FOR", `Idea yang paling menjimatkan kerugian live: ${IDEA_MS[f.cause.hypothesis] ?? f.cause.hypothesis}. Kumpulan ini membuat ${r3(f.cause.average)} daripada ${num(f.cause.trades)} isyarat. Ini idea, bukan bukti.`);

  const judged = f.trials.filter((t) => t.verdict !== "TOO_FEW").length;
  const best = f.trials.filter((t) => t.verdict === "BETTER" && t.tried.expectancy !== null).sort((a, b) => (b.tried.expectancy as number) - (a.tried.expectancy as number))[0];
  if (c) say("EVOLUTION", c.verdict === WATCH_ONLY ? "NOTE" : "FOR", c.verdict === WATCH_ONLY ? `${c.id} dipantau di sebelah ${f.runningId} untuk mengumpul bukti.` : `Mencadangkan ${c.id} sebagai pengganti ${f.runningId}.`);
  else if (!judged) silent("EVOLUTION");
  else if (!best) say("EVOLUTION", "AGAINST", `${judged} perubahan diuji berasingan, tiada yang lebih baik daripada peraturan dalam kod.`);
  else say("EVOLUTION", "NOTE", `Terbaik daripada ${judged} perubahan yang diuji berasingan: ${best.kind === "STRATEGY" ? `hanya ${best.group}` : IDEA_MS[best.idea] ?? best.idea}, ${r3(best.tried.expectancy as number)} berbanding ${r3(best.running.expectancy ?? 0)} bagi peraturan dalam kod.${(best.tried.expectancy as number) < 0 ? " Masih rugi." : ""}`);

  if (c) say("VALIDATOR", c.problem === null ? "FOR" : "AGAINST", c.problem === null ? `${c.verdict === "LOSES_LESS" ? "Calon kurang rugi pada data yang tidak digunakan untuk memilihnya, tetapi belum terbukti untung." : "Calon lulus kajian pada data yang tidak digunakan untuk memilihnya."} Ia juga mendahului tetapan sekarang pada candle baharu.` : `Calon belum lulus semakan: ${provingMs(c, guard)}`);
  else if (f.study) say("VALIDATOR", "AGAINST", `Kajian terakhir membandingkan ${num(f.study.compared)} konfigurasi. ${PASSED.includes(f.study.verdict) ? "Calonnya sudah diputuskan; tiada calon lain menunggu." : f.study.opened ? "Yang terbaik tidak lulus pada data yang dirahsiakan." : "Tiada yang cukup baik untuk diuji pada data yang dirahsiakan."}`);
  else silent("VALIDATOR");

  const check = fresh<{ problems: string[] }>(jobs, "CHECK", 6, now);
  if (!check) silent("RELIABILITY");
  else if (check.problems?.length) say("RELIABILITY", "AGAINST", `${check.problems.length} masalah sistem dikesan. Lihat halaman Agents.`);
  else say("RELIABILITY", "NOTE", "Tiada masalah sistem dikesan.");
  return out;
}

/** What a watched candidate has still to prove, in the order in which it is checked. */
export function provingMs(c: Pick<Candidate, "forward" | "verdict">, guard: Guards): string {
  const f = c.forward;
  const ahead = f && `${Math.floor(f.days)} daripada ${guard.minShadowDays} hari, ${num(f.trades)} daripada ${guard.minShadowTrades} trade, mendahului dalam ${Math.round((f.ahead ?? 0) * 100)}% minggu (perlu ${Math.round(guard.minAhead * 100)}%).`;
  // An idea that is only followed shows its numbers, but they are not enough for approval.
  if (c.verdict === WATCH_ONLY) return `untuk mengumpul bukti sahaja, belum lulus kajian pada data yang dirahsiakan. ${ahead ? `Setakat ini ${ahead}` : "Belum ada hasil pada candle baharu."}`;
  if (!PASSED.includes(c.verdict)) return "kajiannya tidak menganggapnya cukup baik.";
  return ahead ?? "belum ada hasil pada candle baharu.";
}

export function buildProposal(frames: FrameInput[], jobs: Jobs, guard: Guards, now: number) {
  return frames.map((f) => {
    const c = pick(f.watched), proposed = c ? applyPatch(f.base, c.patch) : null;
    const said = opinions(f, c, jobs, guard, now), against = said.filter((o) => o.stance === "AGAINST" && o.agent !== "VALIDATOR").length;
    const conclusion: Conclusion = !c ? "KEEP" : c.problem === null ? "READY" : "WATCHING";
    const losing = said.some((o) => o.agent === "PERFORMANCE" && o.stance === "FOR");
    const text = conclusion === "READY"
      ? `${c?.id} boleh menggantikan ${f.runningId}.${c?.verdict === "LOSES_LESS" ? " Ia kurang rugi pada sejarah, tetapi belum terbukti untung." : ""}${against ? ` ${against} ejen meminta anda berhati-hati.` : ""} Keputusan di tangan anda.`
      : conclusion === "WATCHING" ? `Jangan tukar lagi. ${c?.id} masih dipantau: ${provingMs(c as Candidate, guard)}`
        : `Kekalkan tetapan sekarang. Tiada calon yang menunggu keputusan.${losing ? " Isyarat live setakat ini masih rugi, jadi gunakan isyarat ini sebagai maklumat sahaja." : ""}`;
    const was = f.now.opportunities.skip, next = (proposed ?? f.now).opportunities.skip;
    return {
      tf: f.tf, runningId: f.runningId, conclusion,
      candidate: c && { id: c.id, verdict: c.verdict, ready: c.problem === null, forward: c.forward, others: f.watched.length - 1 },
      settings: settingsOf(f.tf, f.now, proposed),
      strategies: OPPORTUNITY_STRATEGIES.filter((k) => f.now.opportunities.strategies[k] || proposed?.opportunities.strategies[k]).map((id) => ({ id, now: f.now.opportunities.strategies[id], next: (proposed ?? f.now).opportunities.strategies[id] })),
      exclusions: { now: was.length, added: next.filter((x) => !was.includes(x)), removed: was.filter((x) => !next.includes(x)) },
      opinions: [...said, { agent: "CHIEF", stance: conclusion === "READY" ? "FOR" : "AGAINST", text } satisfies Opinion],
    };
  });
}
export type ProposalFrame = ReturnType<typeof buildProposal>[number];

async function read(now = Date.now()) {
  const [ctl, ops, state, rules] = await Promise.all([control(now), operations(), labState(), rulesByTimeframe({ production: true })]);
  const jobs = Object.fromEntries(ops.agents.flatMap((a) => a.jobs.map((j) => [j.job, j.last]))) as Jobs;
  const frames = FRAMES.map((tf): FrameInput => {
    const f = ctl.frames.find((x) => x.tf === tf) as Control["frames"][number], cause = f.ledger?.findings.filter((x) => x.tested).sort((a, b) => a.cost - b.cost)[0] ?? null;
    // A study of older rules says nothing about the ones that run now.
    const study = state.runs.find((r) => r.tf === tf && r.rules === LAB_RULES);
    return {
      tf, runningId: rules[tf].signals.configId, now: rules[tf].signals.settings, base: rules[tf].settings,
      watched: f.watched.filter((c) => c.readable).map((c) => ({ id: c.id, patch: c.patch, verdict: c.verdict, problem: c.problem, forward: c.forward })),
      trials: state.trials.filter((t) => t.tf === tf && t.rules === LAB_RULES), study: study ? { compared: study.result.compared, opened: study.result.sealed !== null, verdict: study.verdict } : null, cause,
    };
  });
  return { at: now, canOperate: ctl.canOperate, frames: buildProposal(frames, jobs, ctl.lab, now) };
}
export const proposalNow = () => sharedAnswer("proposal", () => read());
export type Proposal = Awaited<ReturnType<typeof read>>;
