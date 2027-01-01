/** V3.1 P0-C: venue/tier fee schedule provider tests. */
import "./env.mts";
import { suite, near } from "./v3-helpers.mts";
import { VenueFeeProvider, validateFeeConfig } from "../src/lib/providers/venueFees";
import { quoteExecutionLeg } from "../src/lib/v3/executionV3";
import { feeFor, classifyOrder, isTakerOrder } from "../src/lib/v3/fees";

const t = suite("V3.1 venue fee schedules");

const provider = new VenueFeeProvider({
  now: () => 1_800_000_000_000,
  accountTiers: { BINANCE: { tierId: "VIP3", makerPct: 0.012, takerPct: 0.036 } },
  overrides: { BYBIT: { takerPct: 0.08 } },
});

const b = provider.load({ exchange: "BINANCE", accountTierId: "VIP3" });
const byb = provider.load({ exchange: "BYBIT" });
const okx = provider.load({ exchange: "OKX" });
const unknown = provider.load({ exchange: "UNKNOWN_EXCHANGE" as never });
const staleTier = provider.load({ exchange: "BINANCE", accountTierId: "VIP9" });

t.check("explicit tier has provenance and effective date", b.origin === "CONFIGURED_ACCOUNT_TIER" && b.schedule.defaultTier.source === "CONFIGURED_ACCOUNT_TIER" && b.effectiveDateMs !== null);
t.check("public baseline labelled as public, not account tier", byb.origin === "PUBLIC_SCHEDULE" && okx.origin === "PUBLIC_SCHEDULE");
t.check("unknown venue uses conservative fallback", unknown.origin === "CONSERVATIVE_FALLBACK" && unknown.schedule.defaultTier.takerPct >= 0.1);
t.check("unknown requested tier never gets VIP rates", staleTier.origin === "PUBLIC_SCHEDULE" && near(staleTier.schedule.defaultTier.takerPct, 0.06));
t.check("overrides applied explicitly", near(byb.schedule.defaultTier.takerPct, 0.08));
t.check("all schedules carry expiry and cache stats", b.expiresAtMs > b.loadedAtMs && provider.stats.size > 0);

// Same order: costs differ by venue, tier and classification
const quote = (schedule: typeof b.schedule, tierId: string | null, rawType: "LIMIT" | "MARKET") => quoteExecutionLeg({
  exchange: schedule.exchange as "BINANCE", instrumentId: "BTCUSDT", side: "BUY",
  notionalUsd: 100_000, referencePrice: 50_000, rawType, crossesSpread: rawType === "MARKET",
  feeSchedule: schedule, feeTierId: tierId,
});
const qBinanceVip = quote(b.schedule, "VIP3", "MARKET");
const qBinancePublic = quote(staleTier.schedule, null, "MARKET");
const qBybit = quote(byb.schedule, null, "MARKET");
const qBinanceMaker = quote(b.schedule, "VIP3", "LIMIT");

t.check("same order: Binance VIP3 taker cheaper than public baseline", qBinanceVip.fee.ratePct < qBinancePublic.fee.ratePct && qBinanceVip.fee.provenance === "ACTUAL");
t.check("same order differs by venue", qBinanceVip.fee.ratePct !== qBybit.fee.ratePct);
t.check("marketable LIMIT classified as TAKER, not maker", classifyOrder({ rawType: "LIMIT", crossesSpread: true }).classification === "MARKETABLE_LIMIT" && isTakerOrder(classifyOrder({ rawType: "LIMIT", crossesSpread: true }).classification));
t.check("passive LIMIT classified as MAKER and cheaper", qBinanceMaker.classification === "PASSIVE_RESTING_LIMIT" && qBinanceMaker.fee.ratePct < qBinanceVip.fee.ratePct);
t.check("unknown tier quoted conservatively", feeFor(staleTier.schedule, { exchange: "BINANCE", instrumentId: "BTCUSDT", classification: "MARKET", tierId: "VIP9" }).provenance === "CONSERVATIVE_TAKER");
const publicUnknownTier = feeFor(byb.schedule, { exchange: "BYBIT", instrumentId: "BTCUSDT", classification: "PASSIVE_RESTING_LIMIT" });
t.check("public baseline without verified account tier uses taker rate conservatively",
  publicUnknownTier.provenance === "CONSERVATIVE_TAKER" && near(publicUnknownTier.ratePct, byb.schedule.defaultTier.takerPct));
const perQuoteA = provider.load({ exchange: "BYBIT", instrumentId: "BTCUSDT", overrides: { MARKET: 0.09 } });
const perQuoteB = provider.load({ exchange: "BYBIT", instrumentId: "BTCUSDT", overrides: { MARKET: 0.12 } });
t.check("fee schedule cache separates distinct per-quote overrides",
  feeFor(perQuoteA.schedule, { exchange: "BYBIT", instrumentId: "BTCUSDT", classification: "MARKET" }).ratePct === 0.09
  && feeFor(perQuoteB.schedule, { exchange: "BYBIT", instrumentId: "BTCUSDT", classification: "MARKET" }).ratePct === 0.12);

let rejected = false;
try { validateFeeConfig({ accountTiers: { BINANCE: { tierId: "X", makerPct: -0.1, takerPct: 0.04 } } }); } catch { rejected = true; }
t.check("negative fee rates rejected", rejected);

provider.invalidate("BINANCE");
t.check("invalidate clears only Binance cache entries", provider.stats.size === 5);
const reloadedBinance = provider.load({ exchange: "BINANCE", accountTierId: "VIP3" });
t.check("invalidated Binance schedule reloads without disturbing Bybit override entries",
  reloadedBinance.origin === "CONFIGURED_ACCOUNT_TIER"
  && feeFor(perQuoteA.schedule, { exchange: "BYBIT", instrumentId: "BTCUSDT", classification: "MARKET" }).ratePct === 0.09
  && feeFor(perQuoteB.schedule, { exchange: "BYBIT", instrumentId: "BTCUSDT", classification: "MARKET" }).ratePct === 0.12);
t.done();
