import { getRegistry, getBinanceHealth, binanceTurnoverSource, probeBinance } from "@/lib/providers/registry";
import { getSettings } from "@/lib/settings";
import { binanceFutureSymbols } from "@/lib/providers/binance";
import { startPriceHub, tickPriceHub, livePrices } from "@/lib/stream/priceHub";
import { db } from "@/db";
import { instruments } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Server-Sent Events stream of normalized live prices.
 * One connection per browser tab; the hub multiplexes a single exchange socket.
 */
export async function GET(req: Request) {
  const encoder = new TextEncoder();
  const settings = await getSettings();

  const symbols = await db
    .select({ symbol: instruments.symbol })
    .from(instruments)
    .orderBy(instruments.rank)
    .limit(settings.universeSize);

  const hub = startPriceHub(symbols.map((s) => s.symbol));

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          closed = true;
        }
      };

      send({ type: "meta", provider: hub.provider, connected: hub.connected, staleThresholdMs: hub.staleThresholdMs });

      let counter = 0;
      const timer = setInterval(() => {
        const stats = tickPriceHub();
        if (counter % 10 === 0) {
          send({ type: "meta", provider: stats.provider, connected: stats.connected, stats });
        }
        const now = Date.now();
        const rows: Array<{ symbol: string; price: number; prevPrice: number; ts: number; provider: string }> = [];
        const allowed = new Set(symbols.map((x) => x.symbol));
        for (const [symbol, point] of livePrices()) {
          if (allowed.size && !allowed.has(symbol)) continue;
          rows.push({ symbol, price: point.price, prevPrice: point.prevPrice, ts: point.updatedAt, provider: point.provider });
        }
        // Coalesced universe snapshot, emitted once per second (bounded payload).
        if (rows.length) send({ type: "prices", rows, ts: now });
        counter++;
        if (counter > 1800) counter = 0;
      }, 1000);

      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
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
