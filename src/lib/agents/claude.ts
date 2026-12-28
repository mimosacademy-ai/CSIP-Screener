/**
 * Claude as an optional reasoning layer on top of the rule engine. Server side only.
 * Every answer is structured, checked against the snapshot and stored with its tokens
 * and estimated price. Whatever goes wrong, the caller gets a reason and uses the rules.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { modelInvocations } from "@/db/schema";
import type { AppSettings } from "@/lib/config";
import { log, recordHealth } from "@/lib/health";
import { at, PROMPT_VERSION, systemPrompt } from "./roles";
import type { AgentId, Evidence } from "./types";

export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-6";
const MAX_TOKENS = 16_000;

/** USD per million tokens: input, output, cache read, cache write. An unknown model is billed here at the highest rate. */
const PRICES: Array<[prefix: string, rates: [number, number, number, number]]> = [
  ["claude-opus-5-5", [4, 20, 0.2, 5]],
  ["claude-opus-5-6", [4, 20, 0.2, 5]],
  ["claude-sonnet-5", [2, 10, 0.2, 2.5]],
  ["claude-haiku-5-5", [0.5, 2.5, 0.05, 0.625]],
];
const HIGHEST: [number, number, number, number] = [10, 50, 1, 12.5];

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
export function estimateCost(model: string, u: Usage): number {
  const [i, o, r, w] = PRICES.find(([p]) => model.startsWith(p))?.[1] ?? HIGHEST;
  return (u.input_tokens * i + u.output_tokens * o + (u.cache_read_input_tokens ?? 0) * r + (u.cache_creation_input_tokens ?? 0) * w) / 1e6;
}

type Client = { beta: { messages: { parse: (params: never, options?: never) => Promise<unknown> } } };
const g = globalThis as typeof globalThis & { __claude?: Client | null; __claudeReserved?: number; __claudePausedUntil?: number };

/** Tests hand in a stand-in; undefined goes back to the real client. */
export function setClaudeClient(client: Client | null | undefined) {
  g.__claude = client;
  g.__claudePausedUntil = 0;
}
function client(): Client | null {
  if (g.__claude !== undefined) return g.__claude;
  g.__claude = process.env.ANTHROPIC_API_KEY ? (new Anthropic() as unknown as Client) : null;
  return g.__claude;
}
export const claudeConfigured = () => client() !== null;

export async function spentToday(): Promise<number> {
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const [row] = await db.select({ usd: sql<number>`coalesce(sum(${modelInvocations.costUsd}), 0)::float8` }).from(modelInvocations).where(gte(modelInvocations.createdAt, day));
  return row.usd;
}

/** Held back for each call in flight, so parallel agents cannot overrun the daily budget together. */
const RESERVE_USD = 0.1;

export type Asked<T> = { ok: true; data: T; model: string } | { ok: false; reason: string };

export async function askClaude<S extends z.ZodType>(q: {
  agent: AgentId; purpose: string; signalId: string; schema: S; input: unknown; settings: AppSettings;
}): Promise<Asked<z.infer<S>>> {
  const api = client();
  if (!q.settings.agents.useClaude) return { ok: false, reason: "Claude is switched off in the settings" };
  if (!api) return { ok: false, reason: "No ANTHROPIC_API_KEY on the server" };
  if (Date.now() < (g.__claudePausedUntil ?? 0)) return { ok: false, reason: "Claude is paused after repeated errors" };
  let spent: number;
  try {
    spent = await spentToday();
  } catch {
    return { ok: false, reason: "The budget could not be read" };
  }
  const reserved = g.__claudeReserved ?? 0;
  if (spent + reserved + RESERVE_USD > q.settings.agents.dailyBudgetUsd) return { ok: false, reason: `The daily budget of $${q.settings.agents.dailyBudgetUsd} is used up` };
  g.__claudeReserved = reserved + RESERVE_USD;

  const started = Date.now();
  let status = "OK";
  let error: string | null = null;
  let model = CLAUDE_MODEL;
  let usage: Usage = { input_tokens: 0, output_tokens: 0 };
  let data: z.infer<S> | undefined;
  try {
    const params = {
      model: CLAUDE_MODEL,
      max_tokens: MAX_TOKENS,
      // The system prompt never varies per setup, so it can be served from the cache.
      system: [{ type: "text", text: systemPrompt(q.agent), cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: JSON.stringify(q.input) }],
      output_config: { effort: "medium", format: betaZodOutputFormat(q.schema) },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    };
    const res = (await api.beta.messages.parse(params as never, { timeout: q.settings.agents.callTimeoutMs, maxRetries: 1 } as never)) as {
      model: string; stop_reason: string | null; usage: Usage; parsed_output: z.infer<S> | null;
    };
    model = res.model;
    usage = res.usage;
    if (res.stop_reason !== "end_turn") throw new Error(`stopped with ${res.stop_reason}`);
    // Checked here as well: the answer decides about a signal, so its shape is not taken on trust.
    data = q.schema.parse(res.parsed_output) as z.infer<S>;
    g.__claudePausedUntil = 0;
  } catch (err) {
    status = "ERROR";
    error = err instanceof Anthropic.APIError ? `${err.name} ${err.status ?? ""}`.trim() : err instanceof z.ZodError ? "The answer did not have the expected form" : (err as Error).message.slice(0, 200);
    // A bad key or an empty account will not fix itself within seconds.
    const s = err instanceof Anthropic.APIError ? err.status : undefined;
    g.__claudePausedUntil = Date.now() + (s === 401 || s === 403 || s === 400 ? 15 * 60_000 : s === 429 || s === 529 ? 60_000 : 0);
    log("warn", "claude-call-failed", { agent: q.agent, purpose: q.purpose, error });
  } finally {
    g.__claudeReserved = Math.max(0, (g.__claudeReserved ?? 0) - RESERVE_USD);
  }
  void recordHealth("claude", status === "OK" ? "OK" : "DEGRADED", status === "OK" ? `Answering with ${model}` : `Using the rules: ${error}`);
  try {
    await db.insert(modelInvocations).values({
      agent: q.agent, purpose: q.purpose, signalId: q.signalId, model, promptVersion: PROMPT_VERSION, status, error,
      inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      costUsd: estimateCost(model, usage), durationMs: Date.now() - started,
    });
  } catch {
    // Without a record the spend is unknown, so the answer is not used.
    return { ok: false, reason: "The call could not be recorded" };
  }
  return data === undefined ? { ok: false, reason: error ?? "No answer" } : { ok: true, data, model };
}

/* ------------------------------ answer checks ------------------------------ */

const Side = z.enum(["LONG", "SHORT", "NEUTRAL", "REJECT"]);
const Cited = z.object({ field: z.string(), meaning: z.string(), supports: Side });
export const AssessmentAnswer = z.object({ stance: Side, confidence: z.number(), summary: z.string(), evidence: z.array(Cited), concerns: z.array(z.string()), wouldChange: z.array(z.string()) });
export const DebateAnswer = z.object({ position: Side, confidence: z.number(), evidence: z.array(Cited), counterarguments: z.array(z.string()), wouldChange: z.array(z.string()) });
export const StrategistAnswer = z.object({ decision: z.enum(["APPROVED", "WAIT_FOR_CONFIRMATION", "WATCHLIST", "REJECTED"]), rationale: z.string() });

export const bound = (n: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

/** Replaces cited paths with the values they really hold. Null when any path is not in the agent's view. */
export function groundEvidence(cited: Array<z.infer<typeof Cited>>, view: Record<string, unknown>): Evidence[] | null {
  const out: Evidence[] = [];
  for (const c of cited.slice(0, 8)) {
    const v = at(view, c.field);
    if (v === undefined) return null;
    out.push({ field: c.field, value: v === null || typeof v !== "object" ? (v as Evidence["value"]) : JSON.stringify(v), meaning: c.meaning.slice(0, 300), supports: c.supports });
  }
  return out;
}

function numbersIn(v: unknown, into: number[] = []): number[] {
  if (typeof v === "number") into.push(v);
  else if (typeof v === "string") for (const m of v.matchAll(/-?\d+(?:\.\d+)?/g)) into.push(Number(m[0]));
  else if (typeof v === "object" && v !== null) for (const x of Object.values(v)) numbersIn(x, into);
  return into;
}

/**
 * Numbers in the text that are not in the data. A figure passes when a value in the view
 * rounds to it, also as a percentage. Whole numbers up to 20 and indicator lengths are
 * ordinary words here ("H4", "EMA 200", "two of 5") and are not checked.
 */
export function inventedNumbers(texts: string[], view: unknown): string[] {
  const known = numbersIn(view).flatMap((n) => [Math.abs(n), Math.abs(n * 100)]);
  const bad: string[] = [];
  for (const m of texts.join(" ").replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/\d+(?:\.\d+)?/g)) {
    const text = m[0];
    const value = Number(text);
    const decimals = text.split(".")[1]?.length ?? 0;
    if (decimals === 0 && (value <= 20 || value === 50 || value === 100 || value === 200)) continue;
    const slack = 0.5 * 10 ** -decimals * 1.0001;
    if (!known.some((k) => Math.abs(k - value) <= slack)) bad.push(text);
  }
  return bad;
}
