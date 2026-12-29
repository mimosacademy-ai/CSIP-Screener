/** Keeps the pauses exchanges ask for in the database, so that a restart does not forget them. */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { type Pause, rememberPauses } from "./http";

const KEY = "exchange_pauses";

export async function loadPauses(): Promise<Record<string, Pause>> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, KEY)).limit(1);
  const value = (row?.value ?? {}) as Record<string, Partial<Pause>>;
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, Pause] => Number.isFinite(e[1]?.until) && Number.isFinite(e[1]?.status)));
}

export async function savePauses(value: Record<string, Pause>): Promise<void> {
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
}

export const keepPausesInDatabase = () => rememberPauses(loadPauses, savePauses);
