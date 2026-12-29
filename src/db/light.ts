import { getTableColumns } from "drizzle-orm";
import { signals } from "./schema";

type Evidence = "indicators" | "scoreBreakdown" | "gates" | "reasons" | "mtf" | "historicalReference";
export type SignalLight = Omit<typeof signals.$inferSelect, Evidence>;

const { indicators: _1, scoreBreakdown: _2, gates: _3, reasons: _4, mtf: _5, historicalReference: _6, ...light } = getTableColumns(signals);
void [_1, _2, _3, _4, _5, _6];
/**
 * A signal without the evidence behind it, which is nine tenths of the row and never changes.
 * Open signals are read every fifteen seconds and only need the columns that follow the trade.
 */
export const signalLight = light;
