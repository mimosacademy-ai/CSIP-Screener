/** The trials and watched ideas that came with the code, joined to what the lab wrote, so that neither side asks a question again. */
import { LAB_RULES, type LabConfig, type LabState, stateSchema, type Trial } from "./report";
import seed from "./seed.json";

const own: Trial[] = stateSchema.parse(seed).trials.filter((t) => t.rules === LAB_RULES);

/**
 * Ideas that are followed on new candles without having passed a sealed study. The verdict says so, and the promotion
 * check refuses it, so following one can never lead to running it. Numbered from 101, clear of what a study numbers.
 * Measured with the rules named here; under other rules they are left out.
 */
export const WATCH_ONLY = "WATCH_ONLY";
const wider = (id: string, tf: "1h" | "4h", was: string): LabConfig => ({
  id, tf, parent: `${id.split(".")[0]}.0`, patch: { set: { minStop: 4 } }, hash: "30ebdf2cba", rules: "v6/1", status: "SHADOW", verdict: WATCH_ONLY, run: null, evidence: null, createdAt: "2027-01-01T09:30:00.000Z",
  reason: `Nearest stop at 4 ATR: ${was} per trade on January 2023 to June 2026. It loses less, it did not make money, and it was not tried on the sealed period. Followed to collect evidence only.`,
});
export const OWN_WATCHED: readonly LabConfig[] = [wider("H1.101", "1h", "-0.039R against -0.063R"), wider("H4.101", "4h", "-0.015R against -0.028R")];

/** What the lab already knows of one of these, such as that it was dropped, stays as the lab wrote it. */
export function withOwnTrials(state: LabState): LabState {
  const known = new Set(state.trials.map((t) => `${t.tf}:${t.key}`));
  const missing = own.filter((t) => !known.has(`${t.tf}:${t.key}`));
  const configs = state.rules === LAB_RULES ? OWN_WATCHED.filter((c) => c.rules === LAB_RULES && !state.configs.some((x) => x.id === c.id || (x.tf === c.tf && x.hash === c.hash))) : [];
  return missing.length || configs.length ? { ...state, trials: [...missing, ...state.trials], configs: [...state.configs, ...configs.map((c) => structuredClone(c))] } : state;
}
