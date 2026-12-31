/** What the lab writes and the server reads. The server trusts none of it: every part is checked here before it is used. */
import { z } from "zod";
import { PRESET_TIMEFRAMES, SIGNAL_TIMEFRAMES, type SignalTimeframe, STRATEGY_VERSION } from "@/lib/config";
import type { Diagnosis } from "./diagnose";
import { readPatch } from "./space";
import type { StudyResult } from "./study";
import type { Tally } from "./tally";

export const SCHEMA = 1;
/** Raise when the finder or the measuring of trades changes in a way that makes older results say nothing about it. */
export const LAB_RULES = `${STRATEGY_VERSION}/1`;
export const FRAME_NAME: Record<(typeof PRESET_TIMEFRAMES)[number], string> = { "15m": "M15", "1h": "H1", "4h": "H4" };
export const baselineId = (tf: SignalTimeframe) => `${FRAME_NAME[tf]}.0`;

const time = z.string().refine((v) => Number.isFinite(Date.parse(v)), "not a time");
const num = z.number().finite();
const maybe = num.nullable();
const tally = z.record(z.string().regex(/^\d{1,5}$/), z.tuple([num, num, num, num, num, num]));
const summary = z.object({ trades: num, expectancy: maybe, winRate: maybe, profitFactor: maybe, perWeek: num, low: maybe, high: maybe, costs50: maybe, gross: maybe });
const frame = z.enum(PRESET_TIMEFRAMES);
const patch = z.unknown().transform((v, ctx) => {
  const r = readPatch(v);
  if (r.error) ctx.addIssue({ code: "custom", message: r.error });
  return r.patch;
});

export const configSchema = z.object({
  id: z.string().regex(/^(M15|H1|H4)\.\d{1,5}$/), tf: frame, parent: z.string().max(20), patch, hash: z.string().max(20), rules: z.string().max(40),
  /** SHADOW runs beside the others on new candles. DROPPED did worse there. RETIRED made room for newer ones. The last two are followed no longer. */
  status: z.enum(["BASELINE", "SHADOW", "DROPPED", "RETIRED"]), verdict: z.string().max(20), reason: z.string().max(1000), createdAt: time, run: z.string().max(60).nullable(),
  evidence: z.object({ before: summary.nullable(), sealed: summary.nullable(), sealedRunning: summary.nullable(), walkForward: summary.nullable(), checks: z.array(z.object({ name: z.string().max(80), pass: z.boolean(), detail: z.string().max(400) })).max(20) }).nullable(),
});
export type LabConfig = z.infer<typeof configSchema>;

/** Studies are shown, not acted on, so only their frame is checked; anything odd inside is text on a page. */
const run = z.object({ id: z.string().max(60), tf: frame, at: time, minutes: num, pairs: num, rules: z.string().max(40), costPct: num, verdict: z.string().max(20), result: z.custom<StudyResult>((v) => typeof v === "object" && v !== null && "folds" in v && "diagnosis" in v && "cells" in v) });
export type LabRun = z.infer<typeof run>;

export const TRIAL_VERDICTS = ["BETTER", "NO_BETTER", "TOO_FEW"] as const;
export const trialSchema = z.object({
  tf: frame, key: z.string().max(8000), kind: z.enum(["STRATEGY", "HYPOTHESIS"]), patch, cause: z.string().max(40).nullable(), group: z.string().max(200).nullable(), idea: z.string().max(1000), at: time, rules: z.string().max(40), fromMs: num, toMs: num,
  tried: summary, running: summary, ahead: maybe, verdict: z.enum(TRIAL_VERDICTS), reason: z.string().max(600),
});
export type Trial = z.infer<typeof trialSchema>;

export const stateSchema = z.object({
  schema: z.literal(SCHEMA), rules: z.string().max(40), updatedAt: time,
  configs: z.array(configSchema).max(400),
  runs: z.array(run).max(12),
  /** Every study that was ever made, with what it decided. */
  history: z.array(z.object({ id: z.string().max(60), tf: frame, at: time, compared: num, verdict: z.string().max(20), reason: z.string().max(1000), config: z.string().max(20).nullable(), sealFromMs: num, sealToMs: num, opened: z.boolean() })).max(2000),
  /** Weekly results of every followed configuration on the same candles, from the day it was made. */
  shadow: z.object({ at: time, dataToMs: num, by: z.record(z.string(), z.object({ tf: frame, fromMs: num, toMs: num, tally, signals: num })) }).nullable(),
  /** Ideas from the last ninety days, and every strategy alone, each tried once on the years before the sealed period. */
  trials: z.array(trialSchema).max(2000).default([]),
  /** The running rules over the last ninety days. */
  pulse: z.array(z.object({ tf: frame, fromMs: num, toMs: num, pairs: num, diagnosis: z.custom<Diagnosis>((v) => typeof v === "object" && v !== null && "findings" in v) })).max(3),
});
export type LabState = z.infer<typeof stateSchema>;
export type ShadowRow = { tf: SignalTimeframe; fromMs: number; toMs: number; tally: Tally; signals: number };

export const emptyState = (at: string): LabState => ({
  schema: SCHEMA, rules: LAB_RULES, updatedAt: at, runs: [], history: [], trials: [], shadow: null, pulse: [],
  configs: PRESET_TIMEFRAMES.map((tf) => ({ id: baselineId(tf), tf, parent: "", patch: {}, hash: "", rules: LAB_RULES, status: "BASELINE", verdict: "BASELINE", reason: "The rules in the code", createdAt: at, run: null, evidence: null })),
});
