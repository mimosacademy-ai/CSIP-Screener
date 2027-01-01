// Asks the operator before a command that can change a hosted database, a deployment or main.
// It catches mistakes. It is not a security boundary: credentials and host permissions are.
import { readFileSync } from "node:fs";

const RULES = [
  [/\bdb:push\b|\bdrizzle-kit\s+(push|migrate|drop)\b/, "changes a database schema"],
  [/staging-rebuild/, "rebuilds the hosted staging database"],
  [/\bgit\s+(-\S+\s+(\S+\s+)?)*push\b[^;&|]*[\s:/](main|master)(\s|$|["'])/, "pushes to main, which deploys production"],
  [/\bpulls\/\d+\/(merge|ccr\/auto_merge)\b|\bgh\s+pr\s+merge\b/, "merges a pull request"],
];
// APP_DATABASE_URL wins over every other source in src/db/url.ts, so only it proves the target is local.
const LOCAL_PUSH = /^\s*APP_DATABASE_URL=["']?postgres(ql)?:\/\/[^\s"'@/]*@?(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/\w+_test["']?\s+(npm run db:push|npx drizzle-kit push)\s*$/;
const HOSTED = /^mcp__(supabase|render)__/i;
const HOSTED_READ = /__(get|list|search|query_logs|query_render_postgres|plan|select_workspace|generate_typescript)/i;
const SQL_WRITE = /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|merge|call|do|copy|refresh|set)\b/i;

export function reasonToAsk(tool, input = {}) {
  if (tool === "Bash") {
    const command = String(input.command ?? "");
    if (LOCAL_PUSH.test(command)) return null;
    return RULES.find(([pattern]) => pattern.test(command))?.[1] ?? null;
  }
  if (HOSTED.test(tool) && !HOSTED_READ.test(tool)) {
    if (/__execute_sql$/i.test(tool) && !SQL_WRITE.test(String(input.query ?? input.sql ?? "drop"))) return null;
    return "changes a hosted service";
  }
  return null;
}

if (process.argv[1]?.endsWith("guard.mjs")) {
  let reason = null;
  try {
    const event = JSON.parse(readFileSync(0, "utf8"));
    reason = reasonToAsk(event.tool_name, event.tool_input);
  } catch {
    reason = "could not be checked by the guard";
  }
  if (reason) {
    console.log(JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `CSIP guard: this ${reason}. The operator must approve it.` },
    }));
  }
}
