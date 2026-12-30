/** Changes that need the operator: settings, presets, restoring, versions and research. */
/** Why nobody can operate this server, or null. */
export const operatorBlock = (): string | null => (process.env.NODE_ENV === "production" && !process.env.APP_PASSWORD ? "Set APP_PASSWORD on the server first. Without it anyone who finds this address could change the settings and the strategy." : null);
/** `body` is false for a request without one, such as a deletion. */
export function operatorProblem(req: Request, body = true): { status: number; error: string } | null {
  // proxy.ts has already checked the password when one is set.
  const block = operatorBlock();
  if (block) return { status: 403, error: block };
  if (body && !req.headers.get("content-type")?.startsWith("application/json")) return { status: 415, error: "Send JSON." };
  return null;
}
