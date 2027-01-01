/** Single-flight task that stops accepting work before draining the current run. */
export function drainableTask() {
  let running: Promise<void> | undefined;
  let stopped = false;
  return {
    run(work: () => Promise<void>): Promise<void> {
      if (running) return running;
      if (stopped) return Promise.resolve();
      running = Promise.resolve().then(work).finally(() => { running = undefined; });
      return running;
    },
    async stop() {
      stopped = true;
      await running;
    },
  };
}

export function heartbeatReady(lastSuccessMs: number | null, now: number, intervalMs: number): boolean {
  return lastSuccessMs !== null && now >= lastSuccessMs && now - lastSuccessMs <= 2 * intervalMs;
}
