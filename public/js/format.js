export const EMPTY = '—';
export const STALE_AFTER_MS = 20 * 60 * 1000;

export const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

const priceFormat = new Intl.NumberFormat('ms-MY', { maximumSignificantDigits: 7 });
const changeFormat = new Intl.NumberFormat('ms-MY', { maximumSignificantDigits: 3, signDisplay: 'exceptZero' });
const volumeFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat('ms-MY', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
});

export const price = (value) => (isNumber(value) ? priceFormat.format(value) : EMPTY);
export const change = (value) => (isNumber(value) ? changeFormat.format(value) : EMPTY);
export const volume = (value) => (isNumber(value) ? `${volumeFormat.format(value)} USDT` : EMPTY);

export function time(iso) {
  const date = new Date(iso ?? NaN);
  return Number.isNaN(date.getTime()) ? EMPTY : timeFormat.format(date);
}

export function isStale(iso, now = Date.now()) {
  const closed = Date.parse(iso ?? '');
  return Number.isFinite(closed) && now - closed > STALE_AFTER_MS;
}

export const shortSymbol = (symbol) => String(symbol ?? '').replace(/_USDT_PERP$/, '');
