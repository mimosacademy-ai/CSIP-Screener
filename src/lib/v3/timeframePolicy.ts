/**
 * Production H1/H4 vs research M15 timeframe policy (V3 P0 §8).
 *
 * Production approval is restricted to H1 and H4. M15 (and any other
 * timeframe) is research-only and requires explicit opt-in; it cannot enter
 * production approval by configuration, preset, fixture or scanner defaults.
 */
import { isActiveSignalTimeframe, isSignalTimeframe, PRODUCTION_SIGNAL_TIMEFRAMES, SIGNAL_TIMEFRAMES, type Timeframe } from "@/lib/config";

export type TimeframeMode = "PRODUCTION" | "RESEARCH";

export type TimeframeDecision = {
  timeframe: Timeframe | string;
  mode: TimeframeMode;
  allowed: boolean;
  reason: string;
};

export const RESEARCH_ONLY_TIMEFRAMES: readonly Timeframe[] = SIGNAL_TIMEFRAMES.filter(
  (tf) => !isActiveSignalTimeframe(tf),
);

export function productionSignalTimeframes(): readonly Timeframe[] {
  return [...PRODUCTION_SIGNAL_TIMEFRAMES];
}

export function checkTimeframe(
  timeframe: unknown,
  mode: TimeframeMode = "PRODUCTION",
  opts: { allowM15Research?: boolean } = {},
): TimeframeDecision {
  if (typeof timeframe !== "string" || !isSignalTimeframe(timeframe)) {
    return { timeframe: String(timeframe), mode, allowed: false, reason: `Unknown signal timeframe ${String(timeframe)}` };
  }
  const tf = timeframe as Timeframe;
  if (mode === "PRODUCTION") {
    return isActiveSignalTimeframe(tf)
      ? { timeframe: tf, mode, allowed: true, reason: `${tf} is an approved production signal timeframe` }
      : { timeframe: tf, mode, allowed: false, reason: `${tf} is research-only and cannot start a production signal` };
  }
  if (tf === "15m" && opts.allowM15Research === false) {
    return { timeframe: tf, mode, allowed: false, reason: "M15 research is disabled (settings.research.allowM15 = false)" };
  }
  return { timeframe: tf, mode, allowed: true, reason: `${tf} permitted in explicit research mode` };
}

/** Filter a configured timeframe list to those allowed in the requested mode. */
export function filterTimeframes(
  frames: readonly unknown[],
  mode: TimeframeMode = "PRODUCTION",
  opts: { allowM15Research?: boolean } = {},
): Timeframe[] {
  return frames.filter((tf) => checkTimeframe(tf, mode, opts).allowed).map((tf) => tf as Timeframe);
}

/** True when a settings object would accidentally permit M15 in production. */
export function settingsViolateProductionTimeframePolicy(settings: { signalTimeframes?: readonly unknown[]; preferredTimeframe?: unknown }): boolean {
  if (settings.preferredTimeframe !== undefined && !checkTimeframe(settings.preferredTimeframe, "PRODUCTION").allowed) return true;
  return (settings.signalTimeframes ?? []).some((tf) => !checkTimeframe(tf, "PRODUCTION").allowed);
}
