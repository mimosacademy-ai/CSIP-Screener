/**
 * What the browser is sent. Free hosting includes 5 GB of outgoing traffic a month, so a
 * price goes out once when it changes, and one progress reading serves every open page.
 */
import type { LivePricePoint } from "./priceHub";

/** [symbol, price] for each changed price. `old` lists the pairs whose price the server itself no longer trusts. */
export type PriceFrame = { type: "prices"; provider: string; ts: number; rows: Array<[string, number]>; old?: string[] };

/** What one page has already been sent. */
export type SentPrices = { provider: string; prices: Map<string, number>; old: string; at: number };
export const nothingSent = (): SentPrices => ({ provider: "", prices: new Map(), old: "", at: 0 });

/** Without news a page still hears that its prices are current, well inside the 30 seconds after which it calls them old. */
const CONFIRM_MS = 10_000;

/** The changes since the last frame, or null when there is nothing to say. Updates `sent`. A pair in `later` that changed waits for another frame. */
export function priceFrame(sent: SentPrices, points: Map<string, LivePricePoint>, provider: string, now: number, staleMs: number, later: (symbol: string) => boolean = () => false): PriceFrame | null {
  if (sent.provider !== provider) Object.assign(sent, nothingSent(), { provider });
  const rows: PriceFrame["rows"] = [];
  const old: string[] = [];
  let newest = 0;
  for (const [symbol, p] of points) {
    newest = Math.max(newest, p.updatedAt);
    if (now - p.updatedAt > staleMs) old.push(symbol);
    if (sent.prices.get(symbol) === p.price || (sent.prices.has(symbol) && later(symbol))) continue;
    sent.prices.set(symbol, p.price);
    rows.push([symbol, p.price]);
  }
  // A pair the server stopped following is not current either.
  for (const symbol of sent.prices.keys()) if (!points.has(symbol)) old.push(symbol);
  const oldKey = old.join();
  // A feed that stopped is not confirmed as current: silence is what makes the page call it old.
  const confirm = now - sent.at >= CONFIRM_MS && sent.prices.size > old.length;
  if (!newest || (!rows.length && oldKey === sent.old && !confirm)) return null;
  sent.old = oldKey;
  sent.at = now;
  return { type: "prices", provider, ts: now, rows, ...(old.length ? { old } : {}) };
}

type Listener = (text: string) => void;
type Feed = { listeners: Set<Listener>; timer?: ReturnType<typeof setInterval>; busy: boolean; last: string };

/**
 * Reads once per interval while anyone listens, however many pages are open, and passes a
 * reading on only when it differs from the one before. A new listener gets the latest at once.
 */
export function sharedFeed(name: string, everyMs: number, read: () => Promise<unknown>) {
  const g = globalThis as typeof globalThis & { __feeds?: Map<string, Feed> };
  const feeds = (g.__feeds ??= new Map());
  const feed: Feed = feeds.get(name) ?? { listeners: new Set(), busy: false, last: "" };
  feeds.set(name, feed);
  const tick = async () => {
    if (feed.busy) return;
    feed.busy = true;
    try {
      const text = JSON.stringify(await read());
      if (text !== feed.last) {
        feed.last = text;
        for (const l of feed.listeners) l(text);
      }
    } catch {
      /* the next reading replaces this one */
    } finally {
      feed.busy = false;
    }
  };
  return (listener: Listener) => {
    feed.listeners.add(listener);
    if (feed.timer) {
      if (feed.last) listener(feed.last);
    } else {
      feed.last = "";
      feed.timer = setInterval(() => void tick(), everyMs);
    }
    void tick();
    return () => {
      feed.listeners.delete(listener);
      if (feed.listeners.size) return;
      clearInterval(feed.timer);
      feed.timer = undefined;
    };
  };
}

/** A server-sent-events answer. `open` starts the source and returns how to stop it. */
export function eventStream(signal: AbortSignal, open: (send: (text: string, event?: string) => void) => () => void): Response {
  const encoder = new TextEncoder();
  let end = () => {};
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let close = () => {};
      let beat: ReturnType<typeof setInterval> | undefined;
      end = () => {
        if (closed) return;
        closed = true;
        clearInterval(beat);
        close();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          end();
        }
      };
      close = open((text, event) => write(`${event ? `event: ${event}\n` : ""}data: ${text}\n\n`));
      // A comment keeps the connection from being closed as idle by a proxy.
      beat = setInterval(() => write(":\n\n"), 25_000);
      if (signal.aborted) end();
      else signal.addEventListener("abort", end);
    },
    cancel: () => end(),
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
}
