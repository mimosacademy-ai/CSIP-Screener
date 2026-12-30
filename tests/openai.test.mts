/**
 * The OpenAI chat's side of the conversation, against a stand-in that refuses what OpenAI refuses.
 * No key and no request leaves the machine. It logs its tool calls, so it needs a database ending in "_test".
 * Run: DATABASE_URL=postgresql://.../confluence_test npm run test:openai
 */
import "./env.mts";

if (!new URL(process.env.DATABASE_URL ?? "postgresql://x/none").pathname.endsWith("_test")) {
  console.error('This test writes a chat, so it only runs on a database whose name ends in "_test".');
  process.exit(1);
}
process.env.OPENAI_API_KEY = "stand-in";
process.env.AI_MAX_TOOL_ROUNDS = "2";
delete process.env.AI_ANALYST_DISABLED;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else failed++;
  console.log(` ${ok ? " ok " : "FAIL"}  ${label}${ok || detail === "" ? "" : ` -> ${JSON.stringify(detail).slice(0, 400)}`}`);
}

type Message = { role: string; content: string | null; tool_calls?: Array<{ id: string }>; tool_call_id?: string };
type Asked = { messages: Message[]; tool_choice: string };
/** OpenAI's rule: every tool call is followed at once by one "tool" message with its id. */
function problem(messages: Message[]): string | null {
  for (let i = 0; i < messages.length; i++) {
    const calls = messages[i].tool_calls ?? [];
    const answers = messages.slice(i + 1, i + 1 + calls.length);
    if (calls.some((c) => !answers.some((a) => a.role === "tool" && a.tool_call_id === c.id))) return "tool_calls must be followed by tool messages";
    if (messages[i].role === "tool" && !messages.slice(0, i).some((m) => m.tool_calls?.some((c) => c.id === messages[i].tool_call_id))) return "a tool message without a call";
  }
  return null;
}
const asked: Asked[] = [];
let endless = false;
const real = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).startsWith("https://api.openai.com/")) return real(url, init);
  const body = JSON.parse(init?.body as string) as Asked;
  asked.push(body);
  const wrong = problem(body.messages);
  if (wrong) return Response.json({ error: { message: wrong } }, { status: 400 });
  const wants = body.tool_choice !== "none" && (endless || asked.length === 1);
  const call = (n: number) => ({ id: `call_${asked.length}_${n}`, type: "function", function: { name: "get_strategy_versions", arguments: "{}" } });
  return Response.json({ choices: [{ message: wants ? { role: "assistant", content: null, tool_calls: [call(1), call(2)] } : { role: "assistant", content: "Version v6 is in use." } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
}) as typeof fetch;

const { aiChat } = await import("../src/lib/ai/analyst");
const { pool } = await import("../src/db");

const one = await aiChat({ question: "Which version runs?", sessionId: "test" });
check("a question that needs data is answered", one.ok && one.answer === "Version v6 is in use.", one);
check("both tool answers carry the id of their call", asked[1]?.messages.filter((m) => m.role === "tool").length === 2 && problem(asked[1].messages) === null);
asked.length = 0;
endless = true;
const two = await aiChat({ question: "And again?", sessionId: "test" });
check("a model that keeps asking for tools is made to answer", two.ok && two.answer === "Version v6 is in use." && asked.length === 3 && asked[2].tool_choice === "none", [two.answer, asked.length]);

console.log(`\n${passed} passed, ${failed} failed`);
await pool.end();
process.exit(failed ? 1 : 0);
