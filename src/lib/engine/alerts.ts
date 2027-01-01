/**
 * Alert system: deduplicated in-app notifications + optional Telegram delivery.
 * The `dedupeKey` unique index guarantees a notification is never repeated.
 */
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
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
  | "SCAN_ERROR"
  | "SCAN_STALLED"
  | "SCAN_RESUMED"
  | "RESEARCH_FAILED"
  | "RESEARCH_CANDIDATE"
  | "ROLLBACK_ADVISED"
  | "CONFIG_CHANGED"
  | "LAB_RESULT"
  | "WEEKLY_REPORT";

export type CreateAlertInput = {
  type: AlertType;
  title: string;
  message: string;
  symbol?: string;
  signalId?: string;
  severity?: "info" | "success" | "warning" | "critical";
  payload?: Record<string, unknown>;
};

export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

export type TelegramResult = { ok: boolean; error?: string };

/** The bot token is part of the address, so errors never repeat the address. */
async function telegram(method: string, init: RequestInit): Promise<TelegramResult> {
  if (!telegramConfigured()) return { ok: false, error: "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set on the server." };
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", signal: AbortSignal.timeout(20_000), ...init });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => null)) as { description?: string } | null;
    return { ok: false, error: `Telegram answered: ${body?.description ?? `HTTP ${res.status}`}` };
  } catch {
    return { ok: false, error: "Telegram could not be reached." };
  }
}

const escapeHtml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function sendTelegram(title: string, message: string): Promise<TelegramResult> {
  return telegram("sendMessage", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: `<b>${escapeHtml(title)}</b>\n${escapeHtml(message)}`, parse_mode: "HTML" }),
  });
}

export function sendTelegramFile(name: string, content: string, caption: string): Promise<TelegramResult> {
  const form = new FormData();
  form.set("chat_id", process.env.TELEGRAM_CHAT_ID ?? "");
  form.set("caption", caption);
  form.set("document", new Blob([content], { type: "application/json" }), name);
  return telegram("sendDocument", { body: form });
}

export async function createAlert(input: CreateAlertInput): Promise<{ created: boolean; id?: number }> {
  const now = new Date();
  const minute = `${now.getUTCFullYear()}${now.getUTCMonth()}${now.getUTCDate()}${now.getUTCHours()}${now.getUTCMinutes()}`;
  // Something happens to a signal once. Warnings without one may come back, but not twice in a minute.
  const dedupeKey = input.signalId ? `${input.type}:${input.signalId}` : `${input.type}:${input.symbol ?? "global"}:${minute}`;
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
  const { ok } = await sendTelegram(input.title, input.message);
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
  await db.update(alerts).set({ readAt: new Date() }).where(inArray(alerts.id, ids));
}

export async function countUnread(): Promise<number> {
  const rows = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(isNull(alerts.readAt), gte(alerts.createdAt, new Date(Date.now() - 86_400_000))));
  return rows.length;
}
