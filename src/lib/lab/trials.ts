/** The trials that came with the code, joined to the ones the weekly job wrote, so that neither side asks a question again. */
import { LAB_RULES, type LabState, stateSchema, type Trial } from "./report";
import seed from "./seed.json";

const own: Trial[] = stateSchema.parse(seed).trials.filter((t) => t.rules === LAB_RULES);
export function withOwnTrials(state: LabState): LabState {
  const known = new Set(state.trials.map((t) => `${t.tf}:${t.key}`));
  const missing = own.filter((t) => !known.has(`${t.tf}:${t.key}`));
  return missing.length ? { ...state, trials: [...missing, ...state.trials] } : state;
}
