/** Server-only OpenAI-compatible provider configuration. */
export type AiProvider = "arena" | "openai";
export type AiProviderConfig = { apiKey: string; provider: AiProvider; baseUrl: string; model: string };

export function aiProviderConfig(env: Record<string, string | undefined> = process.env): AiProviderConfig {
  const apiKey = env.OPENAI_API_KEY?.trim() ?? "";
  const provider: AiProvider = apiKey.startsWith("sk-arena-") ? "arena" : "openai";
  const configuredBase = env.OPENAI_BASE_URL?.trim() || env.ARENA_BASE_URL?.trim();
  const baseUrl = (configuredBase || (provider === "arena" ? "https://api.arena.ai/v1" : "https://api.openai.com/v1")).replace(/\\/+$/, "");
  let parsed: URL;
  try { parsed = new URL(baseUrl); } catch { throw new Error("OPENAI_BASE_URL / ARENA_BASE_URL must be an absolute HTTP(S) URL"); }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("OPENAI_BASE_URL / ARENA_BASE_URL must use HTTP(S)");
  return {
    apiKey,
    provider,
    baseUrl,
    model: env.LLM_MODEL?.trim() || env.OPENAI_MODEL?.trim() || (provider === "arena" ? "arena-auto" : "gpt-4o-mini"),
  };
}
