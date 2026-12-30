import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { instruments } from "@/db/schema";
import { getRegistry, getBinanceHealth, binanceTurnoverSource, probeBinance } from "@/lib/providers/registry";
import { getSettings } from "@/lib/settings";
import { binanceFutureSymbols } from "@/lib/providers/binance";
import { isUrgent, priceHubStats, startPriceHub, wantedPrices, watchPairs } from "@/lib/stream/priceHub";
import { eventStream, nothingSent, priceFrame } from "@/lib/stream/feed";
import { streamedSymbols } from "@/lib/engine/scheduler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** Prices reach the page at most this often. Signals are followed on the server and do not wait for it. */
const EVERY_MS = 1_000;
/** Pairs without an open signal are sent less often: 150 pairs every second would use up a month of free traffic in days. */
const OTHERS_EVERY = 5;
/** Pairs one page may ask for beside the scanned ones. */
const MAX_ALSO = 20;

/** Live prices as server-sent events: a full set first, then the changes. The hub shares one exchange socket between all pages. */
export async function GET(req: Request) {
  const settings = await getSettings();
  startPriceHub(await streamedSymbols(settings.universeSize));

  // Pairs of the visitor's own open trades. Only known ones: some exchanges refuse a whole request over one wrong name.
  const asked = (new URL(req.url).searchParams.get("also") ?? "").split(",").filter(Boolean).slice(0, MAX_ALSO);
  const known = asked.length ? await db.select({ symbol: instruments.symbol }).from(instruments).where(inArray(instruments.symbol, asked)) : [];

  return eventStream(req.signal, (send) => {
    const unwatch = watchPairs(known.map((r) => r.symbol));
    const sent = nothingSent();
    let meta = "";
    let turn = 0;
    const push = () => {
      const stats = priceHubStats();
      const text = JSON.stringify({ type: "meta", provider: stats.provider, connected: stats.connected, state: stats.state, failover: stats.failover, primary: stats.primary, trouble: stats.trouble });
      if (text !== meta) send((meta = text));
      const frame = priceFrame(sent, wantedPrices(), stats.provider, Date.now(), stats.staleThresholdMs, turn++ % OTHERS_EVERY === 0 ? undefined : (s) => !isUrgent(s));
      if (frame) send(JSON.stringify(frame));
    };
    push();
    const timer = setInterval(push, EVERY_MS);
    return () => {
      clearInterval(timer);
      unwatch();
    };
  });
}

export async function HEAD() {
  await probeBinance();
  const reg = await getRegistry();
  return new Response(null, {
    status: 200,
    headers: {
      "x-provider": reg.active.id,
      "x-binanace-mode": getBinanceHealth().mode,
      "x-turnover-source": binanceTurnoverSource(),
      "x-futures-symbols": String((await binanceFutureSymbols().catch(() => [])).length),
    },
  });
}
