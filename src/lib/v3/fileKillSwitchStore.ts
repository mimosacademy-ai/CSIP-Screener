/**
 * Durable local kill-switch state store (V3 P0 §4.1).
 *
 * State survives process restarts. Only the file path is configured by the
 * operator; never write to protected production storage. No credentials or
 * connection strings are logged.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { KillSwitchState, KillSwitchStore } from "./portfolioRisk";

export class FileKillSwitchStore implements KillSwitchStore {
  constructor(private readonly filePath: string) {}

  async load(): Promise<KillSwitchState | null> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as KillSwitchState;
      return typeof parsed.active === "boolean" ? parsed : null;
    } catch {
      return null;
    }
  }

  async save(state: KillSwitchState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  }
}
