import assert from "node:assert/strict";
import { test } from "node:test";
import { lifecycleMonitorMode, lifecycleTask } from "../src/lib/engine/lifecycleTask";

const counts = { checked: 1, changed: 1, noPrice: 0, errors: 0 };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

test("split topology has one scheduled lifecycle owner and web mode retains embedded protection", () => {
  assert.equal(lifecycleMonitorMode("monitor"), "dedicated");
  assert.equal(lifecycleMonitorMode("scanner"), "off");
  assert.equal(lifecycleMonitorMode("maintenance"), "off");
  assert.equal(lifecycleMonitorMode("web"), "embedded");
});

test("lifecycle task neither needs a scan nor waits for a venue-health probe", async () => {
  // Keep a venue probe pending throughout; there is no scan clock in the lifecycle API.
  const venue = deferred();
  let probeCompleted = false;
  const heartbeat = venue.promise.then(() => { probeCompleted = true; });
  let now = 1000;
  let passes = 0;
  const task = lifecycleTask({ now: () => now, intervalSeconds: async () => 5, monitor: async () => { passes++; return counts; } });
  assert.equal(task.snapshot().ready, false);
  await task.tick();
  now += 4999;
  await task.tick();
  assert.equal(passes, 1);
  now += 1;
  await task.tick();
  assert.equal(passes, 2);
  assert.equal(task.snapshot().ready, true);
  assert.equal(probeCompleted, false);
  venue.resolve();
  await heartbeat;
  await task.stop();
});

test("lifecycle readiness requires a fresh completed pass without missing prices or errors", async () => {
  let now = 1000;
  let result = counts;
  let fail = false;
  const task = lifecycleTask({
    now: () => now, intervalSeconds: async () => 5,
    monitor: async () => { if (fail) throw new Error("test failure"); return result; },
  });
  await task.tick();
  assert.equal(task.snapshot().ready, true);
  assert.equal(task.snapshot(now + 12_001).ready, false);
  assert.equal(task.snapshot(now - 1).ready, false);
  for (const outcome of [{ ...counts, noPrice: 1 }, { ...counts, errors: 1 }]) {
    result = outcome;
    now += 5000;
    await task.tick();
    assert.equal(task.snapshot().ready, false);
    assert.equal(task.snapshot().status, "DEGRADED");
    assert.deepEqual(task.snapshot().counts, outcome);
  }
  fail = true;
  now += 5000;
  await assert.rejects(task.tick(), /test failure/);
  assert.equal(task.snapshot().ready, false);
  assert.equal(task.snapshot().status, "FAILED");
  fail = false;
  result = { checked: 0, changed: 0, noPrice: 0, errors: 0 }; // Empty portfolio is fine.
  now += 5000;
  await task.tick();
  assert.equal(task.snapshot().ready, true);
  await task.stop();
});

test("denied admission is not a successful pass", async () => {
  const task = lifecycleTask({ intervalSeconds: async () => 5, monitor: async () => undefined });
  await task.tick();
  assert.equal(task.snapshot().ready, false);
  assert.equal(task.snapshot().lastCompletedMs, null);
  await task.stop();
});

test("shutdown drains a single in-flight pass and accepts no later work", async () => {
  const started = deferred();
  const work = deferred();
  let calls = 0;
  const task = lifecycleTask({
    intervalSeconds: async () => 5,
    monitor: async () => { calls++; started.resolve(); await work.promise; return counts; },
  });
  const pass = task.tick();
  await started.promise;
  assert.equal(task.tick(), pass);
  let drained = false;
  const shutdown = task.stop().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  assert.equal(task.snapshot().ready, false);
  work.resolve();
  await shutdown;
  await task.tick();
  assert.equal(calls, 1);
  assert.equal(task.snapshot().ready, false);
});

test("shutdown while reading settings does not admit a protective pass", async () => {
  const started = deferred();
  const settings = deferred();
  let calls = 0;
  const task = lifecycleTask({
    intervalSeconds: async () => { started.resolve(); await settings.promise; return 5; },
    monitor: async () => { calls++; return counts; },
  });
  void task.tick();
  await started.promise;
  const shutdown = task.stop();
  settings.resolve();
  await shutdown;
  assert.equal(calls, 0);
});
