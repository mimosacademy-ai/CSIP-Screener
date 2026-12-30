import { NextResponse } from "next/server";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";
import { getSettings } from "@/lib/settings";
import { operatorProblem } from "@/lib/operator";
import { countUnread, listAlerts, markAlertsRead, sendTelegram } from "@/lib/engine/alerts";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 60));
  const unreadOnly = url.searchParams.get("unread") === "1";
  const rows = await listAlerts(limit, unreadOnly);
  return NextResponse.json({ rows, unread: await countUnread() });
}

export async function POST(req: Request) {
  const problem = operatorProblem(req);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  const body = (await req.json()) as { ids?: number[]; all?: boolean; test?: boolean };
  if (body.test) {
    const sent = await sendTelegram("Confluence is connected", "Signals, exits and scan warnings will arrive here.");
    return NextResponse.json(sent, { status: sent.ok ? 200 : 502 });
  }
  if (body.all) {
    await db.update(alerts).set({ readAt: new Date() }).where(sql`${alerts.readAt} is null`);
  } else if (body.ids?.length) {
    await markAlertsRead(body.ids);
  }
  const settings = await getSettings();
  return NextResponse.json({ ok: true, unread: await countUnread(), telegram: settings.alerts.telegram });
}

export async function DELETE(req: Request) {
  const problem = operatorProblem(req, false);
  if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
  await db.delete(alerts).where(sql`true`);
  const rows = await db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(1);
  return NextResponse.json({ ok: true, remaining: rows.length });
}
