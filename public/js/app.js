import { card } from './render.js';
import { isStale, time, shortSymbol, isNumber } from './format.js';

const REQUEST_TIMEOUT_MS = 60_000;
const STALE_CHECK_MS = 30_000;
const STATUS_ORDER = { SIGNAL: 0, NO_SIGNAL: 1, NO_DATA: 2 };

const $ = (id) => document.getElementById(id);
const form = $('filters');
const state = { data: null, loading: false, error: null, staleKey: '' };

const announce = (message) => { $('announce').textContent = message; };
const staleResults = () => (state.data?.results ?? []).filter((r) => isStale(r.candleCloseTime));
const staleKey = () => staleResults().map((r) => r.symbol).join();

function filtered() {
  const { status, direction, q } = Object.fromEntries(new FormData(form));
  const query = q.trim().toUpperCase();
  return state.data.results.filter((result) =>
    (status === 'ALL' || result.status === status)
    && (direction === 'ALL' || result.direction === direction)
    && shortSymbol(result.symbol).toUpperCase().includes(query));
}

function renderSummary() {
  const results = state.data?.results;
  $('tally').hidden = !results;
  if (!results) {
    $('headline').textContent = state.loading ? 'Mengimbas pasaran…' : 'Saringan tidak tersedia.';
    return;
  }
  const count = (test) => results.filter(test).length;
  const signals = count((r) => r.status === 'SIGNAL');
  $('count-long').textContent = count((r) => r.status === 'SIGNAL' && r.direction === 'LONG');
  $('count-short').textContent = count((r) => r.status === 'SIGNAL' && r.direction === 'SHORT');
  $('count-none').textContent = count((r) => r.status === 'NO_SIGNAL');
  $('count-nodata').textContent = count((r) => r.status === 'NO_DATA');
  const staleSignals = count((r) => r.status === 'SIGNAL' && isStale(r.candleCloseTime));
  let headline = `${signals} isyarat daripada ${results.length} simbol`;
  if (!signals) headline = `Tiada isyarat daripada ${results.length} simbol`;
  if (!results.length) headline = 'Tiada simbol dalam imbasan ini';
  if (staleSignals) headline += `, ${staleSignals} sudah lapuk`;
  $('headline').textContent = `${headline}.`;
}

function renderStale() {
  const stale = staleResults().length;
  state.staleKey = staleKey();
  $('stale').hidden = !stale;
  $('stale-text').textContent = stale
    ? `${stale} daripada ${state.data.results.length} simbol menggunakan candle M15 yang tutup lebih 20 minit lalu. Imbas semula sebelum menilai.`
    : '';
}

function renderResults() {
  const list = $('results');
  const empty = $('empty');
  const showLoading = state.loading && !state.data;
  $('loading').hidden = !showLoading;

  const results = state.data ? filtered() : [];
  results.sort((a, b) => (STATUS_ORDER[a.status] ?? 3) - (STATUS_ORDER[b.status] ?? 3)
    || (b.volume24h ?? 0) - (a.volume24h ?? 0));

  // Kekalkan panel butiran yang sedang dibuka apabila senarai dilukis semula.
  const open = new Set([...list.children].filter((li) => li.querySelector('details[open]')).map((li) => li.dataset.symbol));
  list.replaceChildren(...results.map((result, index) => {
    const item = card(result, index);
    item.dataset.symbol = result.symbol;
    const details = item.querySelector('details');
    if (details && open.has(String(result.symbol))) details.open = true;
    return item;
  }));

  $('shown-count').textContent = state.data ? `${results.length} daripada ${state.data.results.length} dipaparkan` : '';

  empty.hidden = showLoading || results.length > 0;
  if (empty.hidden) return;
  const hasData = Boolean(state.data?.results.length);
  let title = 'Tiada padanan';
  let text = 'Tiada simbol sepadan dengan penapis ini.';
  if (!state.data) [title, text] = ['Belum ada data', 'Tekan “Imbas semula” untuk mencuba lagi.'];
  else if (!hasData) [title, text] = ['Tiada hasil', 'Pelayan tidak memulangkan sebarang simbol.'];
  $('empty-title').textContent = title;
  $('empty-text').textContent = text;
  $('reset').hidden = !hasData;
}

function render() {
  const button = $('rescan');
  button.textContent = state.loading ? 'Mengimbas…' : 'Imbas semula';
  // aria-disabled mengekalkan fokus papan kekunci semasa imbasan.
  button.setAttribute('aria-disabled', String(state.loading));
  $('hasil').setAttribute('aria-busy', String(state.loading));
  $('error').hidden = !state.error;
  $('error-text').textContent = state.error
    ? `${state.error}${state.data ? ' Hasil di bawah daripada imbasan sebelumnya.' : ''}`
    : '';
  $('scan-time').textContent = state.data ? `Diimbas ${time(state.data.generatedAt)}` : 'Belum diimbas';

  const config = state.data?.config;
  $('config-line').textContent = [
    isNumber(config?.targetR) ? `Sasaran ${config.targetR}R` : null,
    isNumber(config?.slMaxAtr) ? `Jarak stop maksimum ${config.slMaxAtr} × ATR` : null,
  ].filter(Boolean).join(' · ');

  renderSummary();
  renderStale();
  renderResults();
}

async function request() {
  let response;
  try {
    response = await fetch('/api/scan', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(error.name === 'TimeoutError'
      ? 'Pelayan tidak menjawab dalam masa 60 saat.'
      : 'Tidak dapat menghubungi pelayan.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof body?.error === 'string' ? ` ${body.error}` : '';
    throw new Error(`Ralat HTTP ${response.status}.${detail}`);
  }
  if (!Array.isArray(body?.results) || !body.results.every((r) => r && typeof r === 'object')) {
    throw new Error('Respons pelayan tidak sah.');
  }
  return body;
}

async function scan() {
  if (state.loading) return;
  state.loading = true;
  state.error = null;
  render();
  announce('Mengimbas pasaran.');
  try {
    state.data = await request();
  } catch (error) {
    state.error = error.message;
  }
  state.loading = false;
  render();
  announce(state.error ? '' : `Imbasan selesai. ${$('headline').textContent}`);
}

function applyFilters() {
  if (!state.data) return;
  renderResults();
  announce($('shown-count').textContent);
}

form.addEventListener('input', applyFilters);
form.addEventListener('submit', (event) => event.preventDefault());
$('reset').addEventListener('click', () => {
  form.reset();
  applyFilters();
  $('search').focus();
});
$('rescan').addEventListener('click', scan);

setInterval(() => {
  if (!state.data || state.loading || staleKey() === state.staleKey) return;
  render();
  announce('Sebahagian data kini lapuk.');
}, STALE_CHECK_MS);

scan();
