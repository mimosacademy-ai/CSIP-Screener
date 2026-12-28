/**
 * Alert system: deduplicated in-app notifications + optional Telegram delivery.
 * The `dedupeKey` unique index guarantees a notification is never repeated.
 */
import { and, desc, eq, isNull, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";

export type AlertType =
  | "NEW_A_PLUS_LONG"
  | "NEW_A_PLUS_SHORT"
  | "NEW_SIGNAL"
  | "ENTRY_TRIGGER"
  | "TP1_HIT"
  | "TP2_HIT"
  | "TP3_HIT"
  | "STOP_LOSS_HIT"
  | "SIGNAL_INVALIDATED"
  | "SIGNAL_EXPIRED"
  | "SCAN_ERROR";

export type CreateAlertInput = {
  type: AlertType;
  title: string;
  message: string;
  symbol?: string;
  signalId?: string;
  severity?: "info" | "success" | "warning" | "critical";
  payload?: Record<string, unknown>;
};

async function sendTelegram(text: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML" }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function createAlert(input: CreateAlertInput): Promise<{ created: boolean; id?: number }> {
  const now = new Date();
  const minute = `${now.getUTCFullYear()}${now.getUTCMonth()}${now.getUTCDate()}${now.getUTCHours()}${now.getUTCMinutes()}`;
  const dedupeKey = `${input.type}:${input.signalId ?? input.symbol ?? "global"}:${minute}`;
  const rows = await db
    .insert(alerts)
    .values({
      dedupeKey,
      type: input.type,
      title: input.title,
      message: input.message,
      symbol: input.symbol,
      signalId: input.signalId,
      severity: input.severity ?? "info",
      payload: input.payload ?? {},
    })
    .onConflictDoNothing({ target: alerts.dedupeKey })
    .returning({ id: alerts.id });
  if (!rows.length) return { created: false };
  const ok = await sendTelegram(`<b>${input.title}</b>\n${input.message}`);
  if (ok) {
    await db.update(alerts).set({ telegramSentAt: new Date(), telegramOk: true }).where(eq(alerts.id, rows[0].id));
  }
  return { created: true, id: rows[0].id };
}

export async function listAlerts(limit = 60, unreadOnly = false) {
  const where = unreadOnly ? and(isNull(alerts.readAt)) : undefined;
  const q = db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(limit);
  return where ? q.where(where) : q;
}

export async function markAlertsRead(ids: number[]) {
  if (!ids.length) return;
  await db.update(alerts).set({ readAt: new Date() }).where(sql`${alerts.id} = ANY(${ids})`);
}

export async function countUnread(): Promise<number> {
  const rows = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(isNull(alerts.readAt), gte(alerts.createdAt, new Date(Date.now() - 86_400_000))));
  return rows.length;
}
