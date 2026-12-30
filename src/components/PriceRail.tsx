/** Where the price stands between the stop and the first target. The same levels follow in words, so screen readers skip the drawing. Low prices are on the left, whichever way the trade goes. */
type Names = { stop: string; entry: string; target: string };

export function PriceRail({ stop, zoneLow, zoneHigh, tp1, price, live, names }: { stop: number | null; zoneLow: number | null; zoneHigh: number | null; tp1: number | null; price: number | null; live: boolean; names: Names }) {
  if (stop === null || zoneLow === null || zoneHigh === null || tp1 === null || stop === tp1) return null;
  const lo = Math.min(stop, tp1);
  const at = (v: number) => Math.min(100, Math.max(0, ((v - lo) / Math.abs(tp1 - stop)) * 100));
  const up = tp1 > stop;
  const ends = up ? [names.stop, names.target] : [names.target, names.stop];
  return (
    <div className="rail" aria-hidden>
      <div className="rail-line">
        <span className={`rail-end left-0 ${up ? "stop" : ""}`} />
        <span className={`rail-end right-0 ${up ? "" : "stop"}`} />
        <span className="rail-zone" style={{ left: `${at(zoneLow)}%`, width: `${at(zoneHigh) - at(zoneLow)}%` }} />
        {price !== null && live && <span className="rail-now" style={{ "--at": `${at(price)}%` } as React.CSSProperties} />}
      </div>
      <div className="rail-names">
        <span>{ends[0]}</span>
        <span>{names.entry}</span>
        <span>{ends[1]}</span>
      </div>
    </div>
  );
}
