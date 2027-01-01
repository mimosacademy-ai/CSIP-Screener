import { aiProviderConfig } from "../src/lib/ai/config";
import { suite } from "./v3-helpers.mts";
const t = suite("AI provider configuration");
const arena = aiProviderConfig({ OPENAI_API_KEY: "sk-arena-test" });
t.check("Arena key selects Arena-compatible endpoint", arena.provider === "arena" && arena.baseUrl === "https://api.arena.ai/v1");
t.check("Arena key defaults to arena-auto", arena.model === "arena-auto");
const explicit = aiProviderConfig({ OPENAI_API_KEY: "sk-arena-test", OPENAI_BASE_URL: "https://custom.example/v1/", ARENA_BASE_URL: "https://ignored.example/v1", LLM_MODEL: "custom-model" });
t.check("explicit OpenAI base URL and LLM_MODEL override defaults", explicit.baseUrl === "https://custom.example/v1" && explicit.model === "custom-model");
const arenaEnv = aiProviderConfig({ OPENAI_API_KEY: "sk-arena-test", ARENA_BASE_URL: "https://arena-proxy.example/v1", OPENAI_MODEL: "arena-custom" });
t.check("ARENA_BASE_URL and legacy OPENAI_MODEL are supported", arenaEnv.baseUrl === "https://arena-proxy.example/v1" && arenaEnv.model === "arena-custom");
const openai = aiProviderConfig({ OPENAI_API_KEY: "sk-openai-test" });
t.check("official OpenAI keys keep official endpoint and model", openai.provider === "openai" && openai.baseUrl === "https://api.openai.com/v1" && openai.model === "gpt-4o-mini");
let invalidRejected = false;
try { aiProviderConfig({ OPENAI_API_KEY: "sk-arena-test", OPENAI_BASE_URL: "file:///tmp" }); } catch { invalidRejected = true; }
t.check("non-HTTP provider URLs are rejected", invalidRejected);
t.done();
