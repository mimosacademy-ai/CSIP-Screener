// Puts the checkpoint and the real Git position in front of a new session, so it does not investigate again.
// Reads only. Any failure stays silent: a broken hook must never block a session.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const git = (...args) => {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim();
  } catch {
    return null;
  }
};

try {
  const text = readFileSync(join(root, "docs/projek/CHECKPOINT.md"), "utf8");
  const sha = text.match(/^Reviewed commit: `?([0-9a-f]{40})`?/m)?.[1];
  const since = sha ? git("rev-list", "--count", `${sha}..HEAD`) : null;
  const dirty = (git("status", "--porcelain") ?? "").split("\n").filter(Boolean).length;
  console.log(`Git now: ${git("branch", "--show-current") || "detached"} at ${git("rev-parse", "--short", "HEAD") ?? "unknown"}, ${dirty} uncommitted file(s).`);
  if (!sha || since === null) console.log("The commit in the checkpoint is not in this clone. Fetch the branch it names before relying on it.");
  else if (since !== "0") console.log(`${since} commit(s) after the reviewed commit. Read only those: git log --stat ${sha.slice(0, 7)}..HEAD`);
  console.log(`\n${text}`);
} catch {
  // No checkpoint in this checkout.
}
