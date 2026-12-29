/**
 * Next.js instrumentation hook — starts the background screening worker in the
 * Node runtime when the production server boots.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { keepPausesInDatabase } = await import("@/lib/providers/pauses");
    keepPausesInDatabase();
    const { ensureScheduler } = await import("@/lib/engine/scheduler");
    ensureScheduler();
  } catch (err) {
    console.error("[instrumentation] scheduler failed to start:", (err as Error).message);
  }
}
