/**
 * One answer for everyone who asks the same thing within five seconds, so the work on the
 * database does not grow with the number of open pages. A finished scan or a trade that moved
 * throws all answers away at once.
 */
type Held = { until: number; answer: Promise<unknown> };
const g = globalThis as typeof globalThis & { __answers?: Map<string, Held> };
const held = (g.__answers ??= new Map());
const HOLD_MS = 5_000;
const MAX = 100;

export function sharedAnswer<T>(key: string, work: () => Promise<T>, now = Date.now()): Promise<T> {
  const known = held.get(key);
  if (known && now < known.until) return known.answer as Promise<T>;
  const answer = work();
  held.delete(key);
  held.set(key, { until: now + HOLD_MS, answer });
  if (held.size > MAX) held.delete(held.keys().next().value as string);
  // A failure is not kept: the next request tries again.
  answer.catch(() => held.get(key)?.answer === answer && held.delete(key));
  return answer;
}

export const forgetAnswers = () => held.clear();
