/**
 * Exchange request governance (V3 P0 §5.2).
 *
 * Pure, testable request governor complementing `providers/http.ts`: per-venue
 * and per-endpoint weighted budgets, exponential backoff with jitter,
 * Retry-After support, circuit breakers, HTTP 418/429 cooldown, failure
 * classification, health scoring and conservative recovery probes.
 * It never sends a request itself.
 */
import { clamp, finite, type ExchangeId } from "./types";

export type FailureClass =
  | "RATE_LIMIT_429" | "IP_BAN_418" | "AUTH_401_403" | "GEO_BLOCK_451"
  | "SERVER_5XX" | "TIMEOUT" | "NETWORK" | "BAD_DATA" | "UNKNOWN";

export type GovernorConfig = {
  /** Weighted units allowed per minute for the venue. */
  venueWeightPerMinute: number;
  /** Per-endpoint burst limits (weighted units per minute). */
  endpointLimits: Record<string, number>;
  /** Never send more than this many concurrent requests to a venue. */
  maxInFlight: number;
  /** Number of consecutive failures before opening the circuit. */
  circuitFailureThreshold: number;
  /** Base cooldown for HTTP 429 in ms. */
  base429CooldownMs: number;
  /** Base cooldown for HTTP 418 in ms (must be conservative: do not re-probe a banned IP). */
  base418CooldownMs: number;
  /** Cap on any cooldown. */
  maxCooldownMs: number;
  /** Jitter fraction applied to backoff (0..1). */
  jitter: number;
};

export const DEFAULT_GOVERNOR_CONFIG: GovernorConfig = {
  venueWeightPerMinute: 1200,
  endpointLimits: { klines: 120, ticker: 60, book: 200, funding: 60, trades: 120, liquidations: 60 },
  maxInFlight: 6,
  circuitFailureThreshold: 5,
  base429CooldownMs: 5_000,
  base418CooldownMs: 5 * 60_000,
  maxCooldownMs: 24 * 60 * 60_000,
  jitter: 0.2,
};

export type VenueGovernorState = {
  exchange: ExchangeId;
  minuteBucket: number;
  weightUsed: number;
  inFlight: number;
  cooldownUntilMs: number;
  /** Circuit OPEN blocks all requests; HALF_OPEN allows one recovery probe. */
  circuit: "CLOSED" | "OPEN" | "HALF_OPEN";
  consecutiveFailures: number;
  lastFailure: FailureClass | null;
  successes: number;
  failures: number;
  bans: number;
  probeInFlight: boolean;
  endpointWeight: Record<string, number>;
};

export type Decision =
  | { allow: true; reason: string }
  | { allow: false; reason: string; retryAtMs: number; classification?: FailureClass };

export function classifyFailure(status: number | undefined, body = "", timedOut = false): FailureClass {
  if (status === 418 || /banned until|ip banned/i.test(body)) return "IP_BAN_418";
  if (status === 429 || /too many requests|too frequent|rate limit/i.test(body)) return "RATE_LIMIT_429";
  if (status === 451 || /restricted location|geo-block|blocked from your country/i.test(body)) return "GEO_BLOCK_451";
  if (status === 401 || status === 403) return "AUTH_401_403";
  if (timedOut) return "TIMEOUT";
  if (status !== undefined && status >= 500) return "SERVER_5XX";
  if (status !== undefined && status >= 400) return "BAD_DATA";
  return "NETWORK";
}

export class RequestGovernor {
  private readonly states = new Map<ExchangeId, VenueGovernorState>();
  private readonly config: GovernorConfig;
  private readonly random: () => number;

  constructor(config: Partial<GovernorConfig> = {}, random: () => number = Math.random) {
    this.config = { ...DEFAULT_GOVERNOR_CONFIG, ...config };
    this.random = random;
  }

  state(exchange: ExchangeId): VenueGovernorState {
    let s = this.states.get(exchange);
    if (!s) {
      s = {
        exchange, minuteBucket: 0, weightUsed: 0, inFlight: 0, cooldownUntilMs: 0,
        circuit: "CLOSED", consecutiveFailures: 0, lastFailure: null,
        successes: 0, failures: 0, bans: 0, probeInFlight: false, endpointWeight: {},
      };
      this.states.set(exchange, s);
    }
    return s;
  }

  /** Exponential backoff with jitter and Retry-After support. */
  backoffMs(exchange: ExchangeId, classification: FailureClass, hits: number, retryAfterMs?: number | null, now = Date.now()): number {
    const base = classification === "IP_BAN_418" ? this.config.base418CooldownMs
      : classification === "RATE_LIMIT_429" ? this.config.base429CooldownMs
        : 500 * 2 ** Math.min(hits, 6);
    const exponential = base * 2 ** Math.min(Math.max(0, hits - 1), 5);
    const jitterFactor = 1 + (this.random() * 2 - 1) * this.config.jitter;
    const requested = retryAfterMs !== null && retryAfterMs !== undefined && finite(retryAfterMs) && retryAfterMs > 0
      ? retryAfterMs + 1000 : 0;
    return Math.round(clamp(Math.max(exponential * jitterFactor, requested), 0, this.config.maxCooldownMs));
  }

  /** Decide whether a request may be sent now. Does not consume a token. */
  decide(exchange: ExchangeId, endpoint: string, weight = 1, now = Date.now()): Decision {
    const s = this.state(exchange);
    const limit = this.config.endpointLimits[endpoint] ?? this.config.venueWeightPerMinute;
    const minute = Math.floor(now / 60_000);
    if (s.minuteBucket !== minute) {
      s.minuteBucket = minute;
      s.weightUsed = 0;
      s.endpointWeight = {};
    }
    if (s.circuit === "OPEN") {
      const retryAt = s.cooldownUntilMs;
      if (now >= retryAt) {
        // Do not automatically unban a banned IP; wait out the full cooldown
        // then allow exactly one conservative recovery probe.
        s.circuit = "HALF_OPEN";
        s.probeInFlight = false;
      } else {
        return { allow: false, reason: `Circuit open for ${exchange}`, retryAtMs: retryAt, classification: s.lastFailure ?? undefined };
      }
    }
    if (now < s.cooldownUntilMs) {
      return { allow: false, reason: `Cooldown after ${s.lastFailure ?? "failure"}`, retryAtMs: s.cooldownUntilMs, classification: s.lastFailure ?? undefined };
    }
    if (s.circuit === "HALF_OPEN" && s.probeInFlight) {
      return { allow: false, reason: "Recovery probe already in flight", retryAtMs: now + 1000 };
    }
    if (s.inFlight >= this.config.maxInFlight) {
      return { allow: false, reason: `In-flight cap ${this.config.maxInFlight} reached`, retryAtMs: now + 250 };
    }
    if (s.weightUsed + weight > this.config.venueWeightPerMinute || (s.endpointWeight[endpoint] ?? 0) + weight > limit) {
      return { allow: false, reason: "Per-minute weighted budget exhausted", retryAtMs: (minute + 1) * 60_000 };
    }
    return { allow: true, reason: "Allowed" };
  }

  /** Consume budget immediately before sending a permitted request. */
  begin(exchange: ExchangeId, endpoint: string, weight = 1): void {
    const s = this.state(exchange);
    s.inFlight++;
    s.weightUsed += weight;
    s.endpointWeight[endpoint] = (s.endpointWeight[endpoint] ?? 0) + weight;
    if (s.circuit === "HALF_OPEN") s.probeInFlight = true;
  }

  /** Release an in-flight slot without recording a failure (used between bounded transient retries). */
  releaseInFlight(exchange: ExchangeId): void {
    const s = this.state(exchange);
    s.inFlight = Math.max(0, s.inFlight - 1);
    if (s.circuit === "HALF_OPEN") s.probeInFlight = false;
  }

  /** Record the outcome and update circuit/health state. */
  complete(
    exchange: ExchangeId,
    outcome: { ok: true } | { ok: false; status?: number; body?: string; timedOut?: boolean; retryAfterMs?: number | null },
    now = Date.now(),
  ): FailureClass | null {
    const s = this.state(exchange);
    s.inFlight = Math.max(0, s.inFlight - 1);
    if (s.circuit === "HALF_OPEN") s.probeInFlight = false;
    if (outcome.ok) {
      s.consecutiveFailures = 0;
      s.successes++;
      s.circuit = "CLOSED";
      s.cooldownUntilMs = 0;
      s.lastFailure = null;
      return null;
    }
    const classification = classifyFailure(outcome.status, outcome.body ?? "", outcome.timedOut ?? false);
    s.failures++;
    s.consecutiveFailures++;
    s.lastFailure = classification;
    if (classification === "IP_BAN_418") s.bans++;
    const backoff = this.backoffMs(exchange, classification, s.consecutiveFailures, outcome.retryAfterMs, now);
    s.cooldownUntilMs = Math.max(s.cooldownUntilMs, now + backoff);
    if (s.consecutiveFailures >= this.config.circuitFailureThreshold || classification === "IP_BAN_418") {
      s.circuit = "OPEN";
    }
    return classification;
  }

  /** Health score 0..1; degraded by failures, bans and cooldown. */
  healthScore(exchange: ExchangeId, now = Date.now()): number {
    const s = this.state(exchange);
    const total = s.successes + s.failures;
    const base = total ? s.successes / total : 1;
    const penalty = (s.circuit === "OPEN" ? 0.5 : s.circuit === "HALF_OPEN" ? 0.25 : 0)
      + Math.min(0.25, s.bans * 0.1)
      + (now < s.cooldownUntilMs ? 0.15 : 0);
    return Number(clamp(base - penalty, 0, 1).toFixed(4));
  }
}
