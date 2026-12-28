import { NextResponse } from "next/server";
import { exportBackup, exportCsv, restoreBackup } from "@/lib/engine/backup";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Downloads the records: JSON that can be restored, or `?format=csv` to read. */
export async function GET(req: Request) {
  const csv = new URL(req.url).searchParams.get("format") === "csv";
  const body = csv ? await exportCsv() : JSON.stringify(await exportBackup());
  const name = `confluence-${csv ? "signals" : "backup"}-${new Date().toISOString().slice(0, 10)}.${csv ? "csv" : "json"}`;
  return new Response(body, {
    headers: { "content-type": csv ? "text/csv; charset=utf-8" : "application/json", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}

/** Adds the signals of a backup file that are not recorded yet. */
export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return NextResponse.json({ error: "Send the backup as JSON." }, { status: 415 });
  try {
    return NextResponse.json(await restoreBackup(await req.json()));
  } catch (err) {
    const message = err instanceof SyntaxError ? "The file is not complete JSON." : (err as Error).message;
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
