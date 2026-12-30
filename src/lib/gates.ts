/** The ten conditions of a setup, in the order the board shows them. */
export const GATE_COLUMNS: Array<{ name: string; label: string; group: string }> = [
  { name: "Ultimate SMC", label: "SMC", group: "Signals" },
  { name: "VuManChu Cipher B", label: "Cipher B", group: "Signals" },
  { name: "EMA200", label: "EMA200", group: "Confirmation" },
  { name: "MACD", label: "MACD", group: "Confirmation" },
  { name: "ASI(10)", label: "ASI(10)", group: "Confirmation" },
  { name: "ATR(14)", label: "ATR(14)", group: "Confirmation" },
  { name: "Higher timeframes", label: "Higher TF", group: "Trade checks" },
  { name: "Stop distance", label: "Stop", group: "Trade checks" },
  { name: "Reward after costs", label: "Reward", group: "Trade checks" },
  { name: "Minimum score", label: "Score", group: "Trade checks" },
];

/** Three missed scans. The server sleeps when nobody has the page open, so the last board can be days old. */
export const OLD_MS = 15 * 60_000;
