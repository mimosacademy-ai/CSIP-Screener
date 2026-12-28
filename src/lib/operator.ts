/** Changes that need the operator: testing, approving, activating and rolling back versions. */
export function operatorProblem(req: Request): { status: number; error: string } | null {
  // proxy.ts has already checked the password when one is set.
  if (process.env.NODE_ENV === "production" && !process.env.APP_PASSWORD) return { status: 403, error: "Set APP_PASSWORD on the server first. Without it anyone who finds this address could change the strategy." };
  if (!req.headers.get("content-type")?.startsWith("application/json")) return { status: 415, error: "Send JSON." };
  return null;
}
