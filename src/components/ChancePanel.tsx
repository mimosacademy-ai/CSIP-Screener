import { compareWithChance } from "@/lib/engine/chance";
import type { BacktestMetrics } from "@/lib/types";
import { signed, tone } from "./ui";

const MIN_SAMPLE = 30;
const BINS = 31;

/** The strategy's average next to the same trades moved to other times. */
export function ChancePanel({ m }: { m: BacktestMetrics }) {
  const c = compareWithChance(m.avgR, m.chance);
  if (!c) return <p className="text-muted">These results were stored before this comparison existed. Run the backtest again to see it.</p>;

  const share = c.asGood * 100;
  const shareText = share === 0 ? "none" : share < 1 ? "under 1%" : `${share.toFixed(0)}%`;
  const verdict =
    m.closedTrades < MIN_SAMPLE
      ? `Only ${m.closedTrades} trades, too few to tell skill from luck.`
      : c.asGood > 0.05
        ? "The entry timing is not clearly better than chance."
        : m.avgR > 0
          ? "The entry timing beats chance and made money in this period."
          : "The entry timing beats chance, but not by enough to cover costs.";

  const lo = Math.min(c.averages[0], m.avgR);
  const hi = Math.max(c.averages[c.averages.length - 1], m.avgR);
  const width = (hi - lo || 1) / BINS;
  const bin = (v: number) => Math.min(BINS - 1, Math.floor((v - lo) / width));
  const counts = Array.from({ length: BINS }, () => 0);
  for (const a of c.averages) counts[bin(a)]++;
  const top = Math.max(...counts);
  const mark = ((m.avgR - lo) / (hi - lo || 1)) * 100;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-10 gap-y-6">
      <div>
        <p className="font-semibold">{verdict}</p>
        <p className="text-muted mt-1">
          {`Of ${c.averages.length} tries at other times, ${shareText} did as well as the strategy or better. Under 5% would suggest real skill.`}
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-x-8">
          <div>
            <dt className="text-muted">Strategy</dt>
            <dd className={`text-[22px] font-semibold ${tone(m.avgR)}`}>{signed(m.avgR, 2, "R")}</dd>
          </div>
          <div>
            <dt className="text-muted">Other times</dt>
            <dd>
              <span className={`text-[22px] font-semibold ${tone(c.mean)}`}>{signed(c.mean, 2, "R")}</span>
              <span className="block text-[13px] text-muted">
                usually {signed(c.range[0], 2, "R")} to {signed(c.range[1], 2, "R")}
              </span>
            </dd>
          </div>
        </dl>
      </div>
      <figure className="min-w-0">
        <figcaption className="text-muted">Average per trade in each try</figcaption>
        <div className="relative mt-7">
          <div className="flex h-28 items-end gap-[2px] border-b border-[var(--faint)]">
            {counts.map((n, k) => (
              <span
                key={k}
                className="flex h-full flex-1 items-end"
                title={`${signed(lo + k * width, 2, "R")} to ${signed(lo + (k + 1) * width, 2, "R")}: ${n} of ${c.averages.length} tries`}
              >
                <span className="w-full rounded-t-[4px] bg-[var(--accent)]" style={{ height: `${(n / top) * 100}%` }} />
              </span>
            ))}
          </div>
          <div className="pointer-events-none absolute -top-1 bottom-0 w-0.5 bg-[var(--text)]" style={{ left: `${mark}%` }} />
          <span className="absolute -top-6 whitespace-nowrap text-[13px]" style={{ left: `${mark}%`, transform: `translateX(-${mark}%)` }}>
            Strategy {signed(m.avgR, 2, "R")}
          </span>
        </div>
        <div className="mt-1 flex justify-between text-[13px] text-muted">
          <span>{signed(lo, 2, "R")}</span>
          <span>{signed(hi, 2, "R")}</span>
        </div>
      </figure>
    </div>
  );
}
