/**
 * AI Trading Analyst — OpenAI + MCP tools.
 *
 * Architecture (backend-mediated, the key is NEVER exposed to the browser):
 *
 *   Browser chat → POST /api/ai/chat → this service → OpenAI Responses/Chat API
 *                  → approved read-only MCP tools → trading services → answer
 *
 * Hard rules enforced here:
 *  - never calls OpenAI during scanning, price updates or indicator calculation
 *  - never uses AI to compute indicators, ratings, win rates or scan progress
 *    (all of those come from the deterministic engine through MCP tools)
 *  - every answer is grounded in tool output; if data is missing or stale the
 *    prompt forces the model to disclose it
 *  - token budget, request timeout, conversation-length management and a
 *    hard disable switch are all implemented
 *  - the model identifier is configurable (OPENAI_MODEL) rather than hardcoded
 */
import { db } from "@/db";
import { aiMessages, aiToolAudit } from "@/db/schema";
import { desc, eq, sql } from "drizzle-orm";
import { callTool, openAiToolDefinitions, toolNames } from "./mcp";

const globalForAi = globalThis as typeof globalThis & { __aiCalls?: { n: number; hour: number; tokensIn: number; tokensOut: number } };

function usage() {
  const hour = Math.floor(Date.now() / 3_600_000);
  if (!globalForAi.__aiCalls || globalForAi.__aiCalls.hour !== hour) {
    globalForAi.__aiCalls = { n: 0, hour, tokensIn: 0, tokensOut: 0 };
  }
  return globalForAi.__aiCalls;
}

export type AiConfig = {
  enabled: boolean;
  disabledByEnv: boolean;
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
  maxToolRoundTrips: number;
  maxHistoryMessages: number;
  hourlyRequestLimit: number;
  hourlyTokenLimit: number;
  temperature: number;
};

export function aiConfig(): AiConfig {
  return {
    disabledByEnv: process.env.AI_ANALYST_DISABLED === "1",
    enabled: (process.env.OPENAI_API_KEY ?? "") !== "" && process.env.AI_ANALYST_DISABLED !== "1",
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
    maxOutputTokens: Number(process.env.AI_MAX_OUTPUT_TOKENS ?? 900),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 45_000),
    maxToolRoundTrips: Number(process.env.AI_MAX_TOOL_ROUNDS ?? 4),
    maxHistoryMessages: Number(process.env.AI_MAX_HISTORY ?? 12),
    hourlyRequestLimit: Number(process.env.AI_HOURLY_REQUEST_LIMIT ?? 60),
    hourlyTokenLimit: Number(process.env.AI_HOURLY_TOKEN_LIMIT ?? 250_000),
    temperature: Number(process.env.AI_TEMPERATURE ?? 0.2),
  };
}

export function aiStatus() {
  const cfg = aiConfig();
  const u = usage();
  return {
    enabled: cfg.enabled,
    configured: (process.env.OPENAI_API_KEY ?? "") !== "",
    disabledByEnv: process.env.AI_ANALYST_DISABLED === "1",
    model: cfg.model,
    tools: toolNames(),
    usageThisHour: { requests: u.n, tokensIn: u.tokensIn, tokensOut: u.tokensOut },
    limits: { hourlyRequestLimit: cfg.hourlyRequestLimit, hourlyTokenLimit: cfg.hourlyTokenLimit, maxOutputTokens: cfg.maxOutputTokens, timeoutMs: cfg.timeoutMs },
    remainingRequests: Math.max(0, cfg.hourlyRequestLimit - u.n),
    requestLimitReached: u.n >= cfg.hourlyRequestLimit,
    tokenLimitReached: u.tokensIn + u.tokensOut >= cfg.hourlyTokenLimit,
    note: "The AI analyst is optional. The scanner, indicators, ratings and all analytics run deterministically without it.",
  };
}

const SYSTEM_PROMPT = `You are the AI Trading Analyst inside a deterministic crypto signal-intelligence platform.

CRITICAL RULES YOU MUST FOLLOW:
1. You MUST call tools to obtain real data before answering anything about markets, signals, ratings, validity, history or scanner status. Never invent prices, signals, ratings, indicator values, win rates or scan progress.
2. Rating (A/B/C) measures TECHNICAL SETUP QUALITY only. It is NOT a probability of winning. Never state or imply that a score or rating is a win probability. Historical win rate is a separate statistic returned by the tools, always reported with its sample size.
3. If a tool returns no data, empty rows, or a "BACKTEST PENDING"/"INSUFFICIENT HISTORICAL DATA" marker, say so explicitly. Do not estimate or fabricate a number.
4. Every factual claim must be traceable to the tool payload you received. Quote the retrievedAt timestamp of the data you used.
5. If the data timestamp is more than 15 minutes old relative to the current time, disclose that the data may be stale.
6. If the user asks you to compute an indicator (EMA, MACD, ATR, ASI, WaveTrend), a win rate, or scan progress, DO NOT compute it yourself — call the corresponding tool. Those are deterministic engine outputs.
7. Never recommend placing a live order. This platform is analysis only; no execution is implemented.
8. When comparing signals, call the tools for each signal rather than assuming.

ANSWER FORMAT for a single-signal question (keep it concise, use the exact headings):
Signal Summary · Market Structure · Indicator Confirmation · Entry Validity · Trigger / Stop Loss / Take Profit · Risk-to-Reward · Historical Performance (with sample size or "BACKTEST PENDING") · Conflicting Conditions · Final Assessment

The user's selected signal ID, when present, is provided in a CONTEXT block. Use get_signal_details with that exact ID.`;

type ChatMessage = { role: "user" | "assistant" | "system"; content: string; tool_calls?: OpenAiToolCall[] };

type OpenAiToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type OpenAiResponse = {
  choices?: Array<{ message: { role: string; content: string | null; tool_calls?: OpenAiToolCall[] } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message: string; type?: string };
};

async function callOpenAi(cfg: AiConfig, messages: ChatMessage[]): Promise<OpenAiResponse> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY is not configured");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        tools: openAiToolDefinitions(),
        tool_choice: "auto",
        temperature: cfg.temperature,
        max_tokens: cfg.maxOutputTokens,
      }),
      signal: controller.signal,
    });
    const json = (await res.json()) as OpenAiResponse;
    if (!res.ok) throw new Error(json.error?.message ?? `OpenAI HTTP ${res.status}`);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export type AiChatResult = {
  ok: boolean;
  answer: string;
  model: string;
  toolCalls: Array<{ tool: string; durationMs: number; ok: boolean; args?: Record<string, unknown> }>;
  usage: { promptTokens: number; completionTokens: number };
  latencyMs: number;
  disabled?: boolean;
  reason?: string;
  dataTimestamps?: string[];
};

/** Executes one analyst turn with up to `maxToolRoundTrips` tool round-trips. */
export async function aiChat(opts: {
  question: string;
  sessionId: string;
  contextSignalId?: string | null;
  history?: ChatMessage[];
}): Promise<AiChatResult> {
  const cfg = aiConfig();
  const started = Date.now();
  const u = usage();
  if (!cfg.enabled) {
    return {
      ok: false,
      answer: cfg.disabledByEnv
        ? "The AI Trading Analyst is disabled (AI_ANALYST_DISABLED=1). All deterministic engine features remain fully available."
        : "The AI Trading Analyst requires OPENAI_API_KEY. The scanner, ratings, entry validity and all analytics continue to work without it.",
      model: cfg.model,
      toolCalls: [],
      usage: { promptTokens: 0, completionTokens: 0 },
      latencyMs: Date.now() - started,
      disabled: true,
      reason: !cfg.disabledByEnv ? "OPENAI_API_KEY missing" : "disabled by environment",
    };
  }
  if (u.n >= cfg.hourlyRequestLimit) {
    return {
      ok: false,
      answer: `Hourly AI request limit reached (${cfg.hourlyRequestLimit}/hour) to control cost. Try again later or raise AI_HOURLY_REQUEST_LIMIT.`,
      model: cfg.model,
      toolCalls: [],
      usage: { promptTokens: 0, completionTokens: 0 },
      latencyMs: Date.now() - started,
      disabled: true,
      reason: "rate limit",
    };
  }

  const toolCalls: AiChatResult["toolCalls"] = [];
  const dataTimestamps: string[] = [];

  // --- context: always ground the turn with fresh deterministic data ---
  const contextBlocks: string[] = [];
  const status = await callTool("get_connection_status", {}, "ai-context");
  if (status.ok) {
    contextBlocks.push(`CONNECTION_STATUS: ${JSON.stringify(status.data)}`);
    toolCalls.push({ tool: "get_connection_status", durationMs: status.durationMs, ok: true });
  }

  if (opts.contextSignalId) {
    const det = await callTool("get_signal_details", { signalId: opts.contextSignalId }, "ai-context");
    toolCalls.push({ tool: "get_signal_details", durationMs: det.durationMs, ok: det.ok, args: { signalId: opts.contextSignalId } });
    if (det.ok) contextBlocks.push(`SELECTED_SIGNAL (use this exact signal; do not guess): ${JSON.stringify(det.data)}`);
    else contextBlocks.push(`SELECTED_SIGNAL lookup failed: ${det.error}. Tell the user you could not retrieve it.`);
  }

  const history = (opts.history ?? []).slice(-cfg.maxHistoryMessages);

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...(contextBlocks.length ? [{ role: "system" as const, content: `DATA GROUNDING (deterministic engine output, do not contradict):\n${contextBlocks.join("\n\n")}` }] : []),
    ...history,
    { role: "user", content: opts.question },
  ];

  let answer = "";
  let promptTokens = 0;
  let completionTokens = 0;

  for (let round = 0; round <= cfg.maxToolRoundTrips; round++) {
    let res: OpenAiResponse;
    try {
      res = await callOpenAi(cfg, messages);
    } catch (err) {
      return {
        ok: false,
        answer: `OpenAI request failed: ${(err as Error).message}. The deterministic engine is unaffected — all scanner data remains available in the dashboard.`,
        model: cfg.model,
        toolCalls,
        usage: { promptTokens, completionTokens },
        latencyMs: Date.now() - started,
        reason: "openai_error",
      };
    }
    u.n++;
    promptTokens += res.usage?.prompt_tokens ?? 0;
    completionTokens += res.usage?.completion_tokens ?? 0;
    u.tokensIn += res.usage?.prompt_tokens ?? 0;
    u.tokensOut += res.usage?.completion_tokens ?? 0;

    const choice = res.choices?.[0]?.message;
    if (!choice?.tool_calls?.length) {
      answer = choice?.content ?? "(no response)";
      break;
    }

    messages.push({ role: "assistant", content: choice.content ?? "", tool_calls: choice.tool_calls });
    for (const tc of choice.tool_calls) {
      let args: Record<string, unknown> = {};
      try {
        args = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }
      const result = await callTool(tc.function.name, args, "ai-agent");
      toolCalls.push({ tool: tc.function.name, durationMs: result.durationMs, ok: result.ok, args });
      const payload = result.ok ? JSON.stringify(result.data) : JSON.stringify({ error: result.error });
      try {
        const parsed = JSON.parse(payload) as { retrievedAt?: string };
        if (parsed?.retrievedAt) dataTimestamps.push(`${tc.function.name}: ${parsed.retrievedAt}`);
      } catch {
        /* ignore */
      }
      messages.push({
        role: "system",
        content: `TOOL_RESULT ${tc.function.name} (ok=${result.ok}, ${result.durationMs}ms): ${payload.slice(0, 12_000)}`,
      });
    }
    if (round === cfg.maxToolRoundTrips) {
      // final round: force a text answer
      messages.push({ role: "system", content: "Tool budget exhausted. Produce the final answer now from the data already retrieved." });
      try {
        const finalRes = await callOpenAi(cfg, messages.filter((m) => m.role !== "assistant" || m.content) as ChatMessage[]);
        promptTokens += finalRes.usage?.prompt_tokens ?? 0;
        completionTokens += finalRes.usage?.completion_tokens ?? 0;
        u.tokensIn += finalRes.usage?.prompt_tokens ?? 0;
        u.tokensOut += finalRes.usage?.completion_tokens ?? 0;
        answer = finalRes.choices?.[0]?.message?.content ?? "(no response)";
      } catch (err) {
        answer = `Could not produce the final answer: ${(err as Error).message}`;
      }
    }
  }

  const latencyMs = Date.now() - started;

  // persist the conversation (bounded)
  try {
    await db.insert(aiMessages).values({ sessionId: opts.sessionId, role: "user", content: opts.question, contextSignalId: opts.contextSignalId ?? null });
    await db.insert(aiMessages).values({
      sessionId: opts.sessionId,
      role: "assistant",
      content: answer,
      contextSignalId: opts.contextSignalId ?? null,
      toolCalls: toolCalls as unknown as Record<string, unknown>,
      promptTokens,
      completionTokens,
      model: cfg.model,
      latencyMs,
    });
    // keep only the most recent turns per session
    const old = await db
      .select({ id: aiMessages.id })
      .from(aiMessages)
      .where(eq(aiMessages.sessionId, opts.sessionId))
      .orderBy(desc(aiMessages.createdAt))
      .offset(120);
    for (const o of old) await db.delete(aiMessages).where(eq(aiMessages.id, o.id));
  } catch {
    /* history persistence is best-effort */
  }

  return { ok: true, answer, model: cfg.model, toolCalls, usage: { promptTokens, completionTokens }, latencyMs, dataTimestamps };
}

export async function chatHistory(sessionId: string, limit = 40) {
  const rows = await db
    .select()
    .from(aiMessages)
    .where(eq(aiMessages.sessionId, sessionId))
    .orderBy(desc(aiMessages.createdAt))
    .limit(limit);
  return rows.reverse();
}

export async function toolAudit(limit = 60) {
  const rows = await db.select().from(aiToolAudit).orderBy(desc(aiToolAudit.timestamp)).limit(limit);
  const agg = await db
    .select({
      toolName: aiToolAudit.toolName,
      calls: sql<number>`count(*)::int`,
      errors: sql<number>`count(*) filter (where ${aiToolAudit.requestStatus} != 'OK')::int`,
      avgMs: sql<number>`coalesce(avg(${aiToolAudit.executionDurationMs}), 0)::float8`,
    })
    .from(aiToolAudit)
    .groupBy(aiToolAudit.toolName);
  return { rows, aggregates: agg };
}

export { callTool };
