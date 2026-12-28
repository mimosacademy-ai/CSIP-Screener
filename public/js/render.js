import { price, change, volume, time, isStale, isNumber, shortSymbol, EMPTY } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function svg(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function definitions(className, pairs) {
  return el('dl', className, ...pairs.map(([term, value]) => el('div', '', el('dt', '', term), el('dd', '', value))));
}

function biasBlock(bias) {
  const items = [['H4', 'h4'], ['H1', 'h1'], ['M15', 'm15']].map(([label, key]) => {
    const value = bias?.[key];
    if (value === 'UP') return el('li', 'is-up', `${label} ▲ naik`);
    if (value === 'DOWN') return el('li', 'is-down', `${label} ▼ turun`);
    return el('li', '', `${label} ${EMPTY} tiada`);
  });
  return el('div', '', el('p', 'label', 'Bias EMA 200'), el('ul', 'bias', ...items));
}

function triggerBlock(triggers) {
  const items = [['macd', 'MACD'], ['wavetrend', 'WaveTrend'], ['structure', 'Struktur']].map(([key, label]) => {
    const value = triggers?.[key];
    if (value === true) return el('li', 'is-on', `✓ ${label}: ya`);
    if (value === false) return el('li', '', `✗ ${label}: tidak`);
    return el('li', '', `${EMPTY} ${label}: tiada data`);
  });
  return el('div', '', el('p', 'label', 'Pencetus'), el('ul', 'triggers', ...items));
}

/* Pengesahan sahaja: hanya arah dan perubahan ASI, bukan nilai terkumpulnya. */
function asiBlock(asi, signalDirection) {
  const way = asi?.direction === 'UP' || asi?.direction === 'DOWN' ? asi.direction : null;
  let text = `${EMPTY} Tiada arah`;
  if (way) text = way === 'UP' ? '▲ Menaik' : '▼ Menurun';
  if (way && signalDirection) {
    text += (way === 'UP') === (signalDirection === 'LONG')
      ? ` · selari dengan ${signalDirection}` : ` · berlawanan dengan ${signalDirection}`;
  }
  return el('div', 'confirm',
    el('p', 'label', 'Pengesahan ASI 10'),
    el('p', 'confirm__value', isNumber(asi?.change) ? `${text} (perubahan ${change(asi.change)})` : text),
  );
}

/* Paksi harga berskala: kiri rendah, kanan tinggi. Segmen berjalur = risiko, segmen penuh = sasaran. */
function ladder({ entry, stop, target }, id) {
  if (![entry, stop, target].every(isNumber)) return null;
  const low = Math.min(entry, stop, target);
  const span = Math.max(entry, stop, target) - low;
  if (span <= 0) return null;
  const at = (value) => ((value - low) / span) * 100;
  const bar = (from, to, attributes) => svg('rect', {
    x: `${Math.min(at(from), at(to))}%`, width: `${Math.abs(at(to) - at(from))}%`, y: '16%', height: '68%', ...attributes,
  });

  const patternId = `hatch-${id}`;
  const pattern = svg('pattern', { id: patternId, width: 6, height: 6, patternUnits: 'userSpaceOnUse' });
  pattern.append(svg('line', { x1: 0, y1: 6, x2: 6, y2: 0, class: 'ladder__hatch' }));
  const defs = svg('defs', {});
  defs.append(pattern);

  const root = svg('svg', { class: 'ladder', 'aria-hidden': 'true', focusable: 'false' });
  root.append(
    defs,
    bar(stop, entry, { class: 'ladder__risk' }),
    bar(stop, entry, { fill: `url(#${patternId})` }),
    bar(entry, target, { class: 'ladder__reward' }),
    ...[stop, entry, target].map((value) => svg('rect', {
      x: `${Math.min(at(value), 99.4)}%`, width: '0.6%', y: 0, height: '100%', class: 'ladder__tick',
    })),
  );
  return root;
}

function planBlock(plan, direction, stale, id) {
  if (!plan) return null;
  const levels = [['Entry', price(plan.entry)], ['Stop loss', price(plan.stop)], ['Sasaran', price(plan.target)]];
  const measures = [
    isNumber(plan.stopAtr) ? `Jarak stop ${price(Number(plan.stopAtr.toFixed(2)))} × ATR` : null,
    isNumber(plan.rr) ? `ganjaran:risiko ${price(Number(plan.rr.toFixed(2)))}:1` : null,
  ].filter(Boolean).join(' · ');
  const axis = ladder(plan, id);
  const order = direction === 'SHORT' ? 'sasaran di kiri, stop di kanan' : 'stop di kiri, sasaran di kanan';
  return el('div', 'plan',
    el('p', 'label', stale ? 'Pelan (lapuk — jangan guna)' : 'Pelan'),
    definitions('plan__levels', levels),
    axis,
    axis ? el('p', 'plan__key', `Paksi harga rendah → tinggi: ${order}. Berjalur = risiko.`) : null,
    measures ? el('p', 'plan__key', measures) : null,
  );
}

function detailsBlock(result) {
  const indicators = result.indicators ?? {};
  const smc = result.smc ?? {};
  const zone = (value) => (value && isNumber(value.low) && isNumber(value.high)
    ? `${price(value.low)} – ${price(value.high)}` : 'Tiada');
  const events = { SWEEP: 'Sapuan likuiditi', BOS: 'Pecahan struktur (BOS)' };
  const summary = el('summary', '', 'Penunjuk dan konteks', el('span', 'visually-hidden', ` ${shortSymbol(result.symbol)}`));
  return el('details', '', summary, definitions('facts', [
    ['EMA 200', price(indicators.ema200)],
    ['ATR 14', price(indicators.atr14)],
    ['Histogram MACD', price(indicators.macdHist)],
    ['WaveTrend WT1', price(indicators.wt1)],
    ['WaveTrend WT2', price(indicators.wt2)],
    ['Peristiwa struktur', events[smc.event] ?? 'Tiada'],
    ['Order block', zone(smc.orderBlock)],
    ['Fair value gap', zone(smc.fvg)],
    ['Volum 24 jam', volume(result.volume24h)],
    ['Candle M15 ditutup', time(result.candleCloseTime)],
  ]));
}

export function card(result, index) {
  const signal = result.status === 'SIGNAL';
  const noData = result.status === 'NO_DATA';
  const direction = signal && (result.direction === 'LONG' || result.direction === 'SHORT') ? result.direction : null;
  const stale = isStale(result.candleCloseTime);

  let badge;
  if (direction) badge = el('span', `badge badge--${direction.toLowerCase()}`, direction === 'LONG' ? '▲ LONG' : '▼ SHORT');
  else if (noData) badge = el('span', 'badge', '? Tiada data');
  else if (signal) badge = el('span', 'badge', 'Isyarat tanpa arah');
  else badge = el('span', 'badge', '○ Tiada isyarat');

  const head = el('header', 'card__head',
    el('h3', 'card__symbol', shortSymbol(result.symbol) || EMPTY, el('small', '', 'USDT Perp')),
    badge,
    stale ? el('span', 'badge badge--stale', '⚠ Lapuk') : null,
    el('p', 'card__price', el('small', '', 'Harga'), price(result.price)),
  );
  const why = el('div', 'card__why', el('p', 'card__reason', result.reason || 'Tiada sebab diberikan.'));
  const modifier = direction ? `card--${direction.toLowerCase()}` : 'card--quiet';
  const article = el('article', `card ${modifier}${noData ? ' card--nodata' : ''}`, head, why);

  if (noData) {
    why.append(asiBlock(result.asi, null));
  } else {
    why.append(biasBlock(result.bias), triggerBlock(result.triggers), asiBlock(result.asi, direction));
    const plan = direction ? planBlock(result.plan, direction, stale, index) : null;
    if (plan) article.append(plan);
    article.append(detailsBlock(result));
  }
  return el('li', '', article);
}
