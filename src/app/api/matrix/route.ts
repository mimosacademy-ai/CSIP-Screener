import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getSettings } from "@/lib/settings";
import { livePrices, priceHubStats } from "@/lib/stream/priceHub";
import { getRegistry, getBinanceHealth, binanceTurnoverSource } from "@/lib/providers/registry";
import { ensureScheduler, scheduleInfo } from "@/lib/engine/scheduler";

export const dynamic = "force-dynamic";

type MatrixRow = {
  rank: number;
  symbol: string;
  baseCoin: string;
  price: number | null;
  change24h: number | null;
  turnover24h: number;
  historyOk: boolean;
  dailyTrend: string | null;
  dailyScore: number | null;
  h4Trend: string | null;
  h4Score: number | null;
  dailyEma: string | null;
  h4Ema: string | null;
  dailyStructure: string | null;
  h4Structure: string | null;
  lastCandleMs: string | null;
  action: string;
  entryTf: string | null;
  score: number | null;
  rating: string | null;
  triggerType: string | null;
  triggerPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  rrTp1: number | null;
  winRate: number | null;
  sample: number | null;
  status: string | null;
  updatedAt: string | null;
  scanned: boolean;
};

export async function GET() {
  ensureScheduler();
  const settings = await getSettings();
  const live = livePrices();
  const res = await db.execute(sql`
    with i as (
      select symbol, base_coin, last_price, price_change_pct_24h, turnover_24h, rank, history_ok
      from instruments
    ),
    tf as (
      select distinct on (symbol, tf) symbol, tf, direction, score, indicators, candle_open_time_ms, computed_at
      from tf_analyses
      where tf in ('1d','4h')
      order by symbol, tf, candle_open_time_ms desc
    ),
    daily as (select symbol, direction, score, indicators, candle_open_time_ms from tf where tf = '1d'),
    h4    as (select symbol, direction, score, indicators, candle_open_time_ms from tf where tf = '4h'),
    sig as (
      select distinct on (symbol) symbol, direction, entry_tf, score, rating, status, trigger_type,
             trigger_price, stop_loss, tp1, tp2, tp3, rr_tp1, historical_win_rate, historical_sample_size,
             last_updated_at
      from signals
      where status in ('SETUP_DETECTED','WAITING_FOR_TRIGGER','ENTRY_TRIGGERED','ACTIVE_SIGNAL','TP1_HIT','TP2_HIT')
      order by symbol, score desc
    )
    select i.rank, i.symbol, i.base_coin, i.last_price as price, i.price_change_pct_24h as "change24h",
           i.turnover_24h as "turnover24h", i.history_ok as "historyOk",
           d.direction as "dailyTrend", d.score as "dailyScore", h.direction as "h4Trend", h.score as "h4Score",
           d.indicators->'ema200'->>'direction' as "dailyEma",
           h.indicators->'ema200'->>'direction' as "h4Ema",
           d.indicators->'smc'->>'lastStructure' as "dailyStructure",
           h.indicators->'smc'->>'lastStructure' as "h4Structure",
           greatest(d.candle_open_time_ms, h.candle_open_time_ms) as "lastCandleMs",
           coalesce(s.direction, 'WAIT') as action,
           s.entry_tf as "entryTf", s.score, s.rating, s.trigger_type as "triggerType",
           s.trigger_price as "triggerPrice", s.stop_loss as "stopLoss",
           s.tp1, s.tp2, s.tp3, s.rr_tp1 as "rrTp1",
           s.historical_win_rate as "winRate", s.historical_sample_size as "sample",
           s.status, s.last_updated_at as "updatedAt",
           (d.symbol is not null) as scanned
    from i
    left join daily d on d.symbol = i.symbol
    left join h4 h on h.symbol = i.symbol
    left join sig s on s.symbol = i.symbol
    order by i.rank asc
  `);

  const raw = ((res as unknown as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as MatrixRow[];
  const rows = raw.map((r) => {
    const lp = live.get(r.symbol);
    return {
      ...r,
      livePrice: lp ? { price: lp.price, direction: lp.direction, updatedAt: lp.updatedAt, provider: lp.provider, stale: Date.now() - lp.updatedAt > 30_000 } : null,
    };
  });
  const schedule = await scheduleInfo();
  const reg = await getRegistry();
  return NextResponse.json({
    rows,
    schedule,
    priceHub: priceHubStats(),
    provider: {
      active: reg.active.id,
      status: reg.activeStatus,
      turnoverSource: binanceTurnoverSource(),
      binanceMode: getBinanceHealth().mode,
      reports: reg.reports,
    },
    settings: {
      universeSize: settings.universeSize,
      preferredTimeframe: settings.preferredTimeframe,
      minScore: settings.minScore,
      provider: settings.exchange,
    },
    generatedAt: new Date().toISOString(),
  });
}
