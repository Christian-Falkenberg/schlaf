// UI: chart, editor, table, data tab, image export.
import {
  Day, Fmt, Store, stats, statsByWeekday, makeEntry, napStart, napMinutes, totalMinutes, sleepStart,
  encodeBackup, decodeBackup, isPlausible, exportDaysCSV, exportNapsCSV, parseCSV, WEEKDAYS_LONG, uuid,
  isRecorded, hasClock, CATEGORY_COLORS, rollingAverage, rhythm,
} from './model.js?v=1.4';
import { syncOnce, checkRepo, validRepo, SyncError } from './sync.js?v=1.4';

const APP_VERSION = '1.4';
const firstLine = (t) => String(t || '').split('\n')[0];
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const store = new Store();
const prefs = {
  get(k, d) { try { const v = localStorage.getItem(`schlaftagebuch.pref.${k}`); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(`schlaftagebuch.pref.${k}`, JSON.stringify(v)); } catch (_) { /* ignore */ } },
};

const state = {
  tab: 'chart',
  daysVisible: prefs.get('daysVisible', 7),
  days: [],
  rowH: 0,
  tableMode: 'days',
  showMissing: prefs.get('showMissing', true),
  wdPeriod: 90,
  sheetOpen: false,
  showTrend: prefs.get('showTrend', true),
  showRhythm: prefs.get('showRhythm', true),
  goal: prefs.get('goalMinutes', 8 * 60),
  trendMetric: prefs.get('trendMetric', 'total'),
  trendWindow: prefs.get('trendWindow', 0), // 0 = automatic (7 or 30 days)
  trendSpan: prefs.get('trendSpan', 0), // 0 = all days
  theme: prefs.get('theme', 'system'),
  syncing: false,
  trend: null, // { values, x(i), w } of the drawn trend line
};

// ---------------------------------------------------------------------------
// Tabs

function showTab(tab) {
  state.tab = tab;
  $$('.tab').forEach((el) => el.classList.toggle('is-active', el.id === `tab-${tab}`));
  $$('.tabbar button').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  if (tab === 'chart') renderChart({ toBottom: false });
  if (tab === 'table') renderTable();
  if (tab === 'data') renderData();
  if (tab === 'settings') renderSettings();
}

// ---------------------------------------------------------------------------
// Verlauf (chart)

const PRESETS = [7, 14, 30];

function selectedPreset() {
  const total = state.days.length;
  const p = PRESETS.find((x) => Math.abs(x - state.daysVisible) < 0.5);
  if (p) return p;
  return state.daysVisible >= total - 0.5 ? 0 : -1;
}

function zoomClass(h) {
  if (h >= 34) return 'z-xl';
  if (h >= 15) return 'z-l';
  if (h >= 9) return 'z-m';
  return 'z-s';
}

function trackWidth() {
  const scroll = $('#chart-scroll');
  const labelW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--label-w')) || 66;
  return Math.max(100, scroll.clientWidth - labelW - 6);
}

function rowHTML(day, today, minLabel) {
  const e = store.get(day);
  const segs = store.segments(day);
  const cls = ['row'];
  if (Day.isWeekend(day)) cls.push('weekend');
  if (day === today) cls.push('today');
  if (!e) cls.push('missing');
  const bars = segs.map((s) => {
    // Only the duration is known: shown without a position on the clock axis
    if (s.unknown) return `<div class="dur-only" data-owner="${s.owner}"><span>${Fmt.dur(s.label)} h · ohne Uhrzeit</span></div>`;
    const left = (s.start / 1440) * 100;
    const width = ((s.end - s.start) / 1440) * 100;
    const c = ['bar', s.kind];
    if (s.cutBefore) c.push('cb');
    if (s.cutAfter) c.push('ca');
    const label = s.label !== null && (s.end - s.start) >= minLabel ? `<span>${Fmt.dur(s.label)}</span>` : '';
    return `<div class="${c.join(' ')}" data-owner="${s.owner}" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%">${label}</div>`;
  }).join('');
  let flag = '';
  if (e && e.kind === 'nosleep') flag = '<span class="flag">kein Schlaf</span>';
  if (e && e.kind === 'none') flag = `<span class="flag">${esc(e.note ? firstLine(e.note) : 'nicht erfasst')}</span>`;
  const hasNote = (e && e.note) || (Day.weekday(day) === 0 && store.weekNote(day));
  let sub = '';
  if (e) {
    sub = isRecorded(e)
      ? `<span class="sub">${Fmt.dur(totalMinutes(e))} h${e.naps.length ? ' <i>●</i>' : ''}</span>`
      : '<span class="sub">–</span>';
  }
  const mon = Day.dom(day) === 1 ? `<span class="mon">${Day.monthShort(day)} ${day.slice(2, 4)}</span>` : '';
  const hint = !e && day <= today ? '<span class="add-hint">+ eintragen</span>' : '';
  return `<div class="${cls.join(' ')}" data-day="${day}">`
    + `<div class="lbl"><span class="full"><b>${Day.wd(day)}</b> ${Day.short(day)}${hasNote ? '<i class="ni" title="Notiz">✎</i>' : ''}</span>${sub}`
    + `<span class="short">${Day.short(day)}</span>${mon}</div>`
    + `<div class="track">${bars}${flag}${hint}</div></div>`;
}

/** Small year hint above the day labels: the year (or years) of the rows in view. */
function updateYear() {
  const el = $('#axis-year');
  const n = state.days.length;
  if (!el) return;
  if (!n || !state.rowH) { el.textContent = ''; return; }
  const scroll = $('#chart-scroll');
  const top = clamp(Math.floor(scroll.scrollTop / state.rowH), 0, n - 1);
  const bottom = clamp(Math.floor((scroll.scrollTop + scroll.clientHeight - 1) / state.rowH), 0, n - 1);
  const y1 = state.days[top].slice(0, 4);
  const y2 = state.days[bottom].slice(0, 4);
  el.textContent = y1 === y2 ? y1 : `${y1}–${y2.slice(2)}`;
}

function renderLegend() {
  $('#lg-unk').hidden = !store.sorted().some((e) => e.kind === 'sleep' && e.wakeMinute === null);
}

function renderChart({ toBottom = false } = {}) {
  const scroll = $('#chart-scroll');
  const chart = $('#chart');
  const today = Day.today();
  const prevHeight = chart.scrollHeight;
  // Position in rows from the bottom: the row height changes when the header above grows or shrinks
  const fromBottom = state.rowH ? (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) / state.rowH : 0;
  state.days = store.displayDays();
  const minLabel = Math.ceil((40 / trackWidth()) * 1440);
  chart.innerHTML = state.days.map((d) => rowHTML(d, today, minLabel)).join('');
  $('#today-banner').hidden = !!store.get(today);
  renderQuick();
  renderLegend();
  renderTiles();
  renderTrend();
  applyZoom({ anchorY: null });
  scroll.scrollTop = toBottom || prevHeight === 0
    ? scroll.scrollHeight
    : scroll.scrollHeight - scroll.clientHeight - fromBottom * state.rowH;
  updateTrendWindow();
  updateYear();
}

/** Applies daysVisible; keeps the day under anchorY (default: bottom edge) in place. */
function applyZoom({ anchorY = undefined } = {}) {
  const scroll = $('#chart-scroll');
  const chart = $('#chart');
  const total = Math.max(1, state.days.length);
  const vh = scroll.clientHeight || 400;
  const visible = clamp(state.daysVisible || total, 3, total);
  const newH = Math.max(vh / visible, 0.5);
  const oldH = state.rowH;
  const anchor = anchorY === undefined ? vh : anchorY;
  const index = oldH && anchor !== null ? (scroll.scrollTop + anchor) / oldH : null;
  state.rowH = newH;
  chart.style.setProperty('--row-h', `${newH}px`);
  chart.className = zoomClass(newH);
  if (index !== null) scroll.scrollTop = index * newH - anchor;
  updateTrendWindow();
  updateYear();
  $$('#zoom button').forEach((b) => b.classList.toggle('is-active', Number(b.dataset.days) === selectedPreset()));
}

function setDaysVisible(value, opts) {
  const total = Math.max(7, state.days.length);
  // Presets may exceed the number of days (then everything is shown)
  state.daysVisible = clamp(value, 4, PRESETS.includes(value) ? Math.max(total, value) : total);
  prefs.set('daysVisible', PRESETS.includes(Math.round(state.daysVisible)) ? Math.round(state.daysVisible) : state.daysVisible);
  applyZoom(opts);
  renderTiles();
}

/** "Wie gestern" in the banner: one tap saves today with the last wake time and duration. */
function renderQuick() {
  const btn = $('#quick-same');
  const today = Day.today();
  const last = store.latestBefore(today);
  btn.hidden = !last;
  if (!last) return;
  $('#quick-same-t').textContent = last.day === Day.add(today, -1) ? 'Wie gestern' : `Wie am ${Day.short(last.day)}`;
  $('#quick-same-v').textContent = `${Fmt.clock(last.wakeMinute)} · ${Fmt.dur(last.durationMinutes)} h`;
}

const nowMinute = () => { const d = new Date(); return Math.floor((d.getHours() * 60 + d.getMinutes()) / 5) * 5; };

function quickSame() {
  const today = Day.today();
  const last = store.latestBefore(today);
  if (!last || store.get(today)) return;
  store.save(makeEntry(today, last.wakeMinute, last.durationMinutes));
  requestPersist();
  toast(`Heute eingetragen: ${Fmt.clock(last.wakeMinute)}, ${Fmt.dur(last.durationMinutes)} h`, { action: 'Ändern', onAction: () => openEditor(today) });
}

function renderTiles() {
  const preset = selectedPreset();
  const n = preset === 0 ? state.days.length : Math.round(state.daysVisible);
  const s = stats(store.lastDays(n));
  const period = preset === 0 ? 'gesamt' : `letzte ${n} Tage`;
  const napText = s.napCount === 1 ? 'inkl. 1 Nap' : `inkl. ${s.napCount} Naps`;
  const tile = (t, v, unit, c) => `<div class="tile"><div class="t">${t}</div>`
    + `<div class="v">${v}${v !== '–' && unit ? `<small>${unit}</small>` : ''}</div><div class="c">${c}</div></div>`;
  $('#tiles').innerHTML = tile('Ø Nacht', s.avgNight !== null ? Fmt.dur(s.avgNight) : '–', 'h', period)
    + tile('Ø Gesamt', s.avgTotal !== null ? Fmt.dur(s.avgTotal) : '–', 'h', napText)
    + tile('Ø Aufgewacht', s.avgWake !== null ? Fmt.clock(s.avgWake) : '–', '',
      s.avgStart !== null ? `Schlaf ab ${Fmt.clock(s.avgStart)}` : period)
    + (state.showRhythm ? rhythmTileHTML(rhythm(store.lastDays(n))) : '');
}

/** Wide tile: how much the wake time varies (4 dots = very regular). */
function rhythmTileHTML(r) {
  if (!r) {
    return '<div class="tile wide"><div class="rh-main"><div class="t">Regelmäßigkeit</div><div class="v">–</div></div>'
      + '<div class="rh-side">ab 3 Tagen mit Aufwachzeit</div></div>';
  }
  const level = r.spread <= 30 ? 4 : r.spread <= 60 ? 3 : r.spread <= 90 ? 2 : 1;
  const dots = [1, 2, 3, 4].map((i) => `<i class="${i <= level ? 'on' : ''}"></i>`).join('');
  const spreadText = r.spread < 60 ? `${r.spread} min` : `${Fmt.dur(r.spread)} h`;
  let shift = '';
  if (r.weekendShift !== null) {
    const m = Math.abs(r.weekendShift);
    const amount = m < 60 ? `${m} min` : `${Fmt.dur(m)} h`;
    shift = m < 10 ? 'Wochenende wie unter der Woche'
      : `Wochenende <b>${amount}</b> ${r.weekendShift > 0 ? 'später' : 'früher'}`;
  }
  return `<div class="tile wide" title="Wie stark deine Aufwachzeit schwankt"><div class="rh-main"><div class="t">Regelmäßigkeit</div>`
    + `<div class="v">${r.label}<span class="rh-dots" aria-hidden="true">${dots}</span></div></div>`
    + `<div class="rh-side">Aufwachzeit <b>± ${spreadText}</b>${shift ? `<br>${shift}` : ''}</div></div>`;
}

// ---------------------------------------------------------------------------
// Trend: rolling mean over the days of the chart, doubles as a minimap

const durText = (v) => `${Fmt.dur(Math.round(v))} h`;
const TREND_METRICS = {
  total: { label: 'Schlaf gesamt', short: 'Gesamt', value: (e) => totalMinutes(e), fmt: durText, goal: true },
  night: { label: 'Nachtschlaf', short: 'Nacht', value: (e) => e.durationMinutes, fmt: durText, goal: true },
  wake: { label: 'Aufwachzeit', short: 'Aufwachen', value: (e) => (hasClock(e) ? e.wakeMinute : null), fmt: (v) => Fmt.clock(Math.round(v)), clock: true },
  start: { label: 'Einschlafzeit', short: 'Einschlafen', value: (e) => (hasClock(e) ? sleepStart(e) : null), fmt: (v) => Fmt.clock(Math.round(v)), clock: true },
  naps: { label: 'Naps pro Tag', short: 'Naps', value: (e) => napMinutes(e), fmt: (v) => (v < 60 ? `${Math.round(v)} min` : durText(v)) },
};
const TREND_WINDOWS = [[0, 'Automatisch'], [7, '7 Tage'], [14, '14 Tage'], [30, '30 Tage'], [90, '90 Tage']];
const TREND_SPANS = [[0, 'Alles'], [365, 'Letzte 12 Monate'], [90, 'Letzte 3 Monate']];
const trendMetric = () => TREND_METRICS[state.trendMetric] || TREND_METRICS.total;

function renderTrend() {
  const card = $('#trend');
  card.hidden = !state.showTrend;
  state.trend = null;
  if (!state.showTrend) return;
  const plot = $('#trend-plot');
  const metric = trendMetric();
  const offset = state.trendSpan ? Math.max(0, state.days.length - state.trendSpan) : 0;
  const days = state.days.slice(offset);
  const n = days.length;
  const win = state.trendWindow || (n > 120 ? 30 : 7);
  $('#trend-window').textContent = `${metric.short} · Ø ${win} T.`;
  const values = days.map((d) => { const e = store.get(d); return e && isRecorded(e) ? metric.value(e) : null; });
  const rolled = rollingAverage(values, win, Math.max(2, Math.round(win * 0.27)));
  const have = rolled.filter((v) => v !== null);
  if (have.length < 2) {
    plot.innerHTML = '<div class="trend-empty">Der Trend erscheint, sobald ein paar Tage eingetragen sind.</div>';
    $('#trend-info').textContent = '';
    return;
  }
  const W = Math.max(120, plot.clientWidth || 300);
  const H = plot.clientHeight || 50;
  const top = 5;
  const bottom = H - 12; // room for axis labels
  const withGoal = metric.goal ? [state.goal] : [];
  let lo = Math.min(...withGoal, ...have);
  let hi = Math.max(...withGoal, ...have);
  const pad = Math.max(20, (hi - lo) * 0.12);
  lo -= pad; hi += pad;
  const x = (i) => (n <= 1 ? 0 : (i / (n - 1)) * W);
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  // Fewer points than pixels keep the path light, even with years of data
  const step = Math.max(1, Math.floor(n / (W * 1.5)));
  const segs = [];
  let cur = null;
  for (let i = 0; i < n; i += 1) {
    const v = rolled[i];
    if (v === null) { cur = null; continue; }
    if (i % step && i !== n - 1 && rolled[i + 1] !== null && cur) continue;
    if (!cur) { cur = []; segs.push(cur); }
    cur.push([x(i), y(v)]);
  }
  const line = segs.map((s) => `M${s.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L')}`).join('');
  const area = segs.filter((s) => s.length > 1)
    .map((s) => `M${s[0][0].toFixed(1)},${bottom}L${s.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L')}L${s[s.length - 1][0].toFixed(1)},${bottom}Z`).join('');
  // Axis: years for long spans, months otherwise
  const ticks = [];
  const years = n > 400;
  for (let i = 1; i < n; i += 1) {
    const d = days[i];
    if (years ? d.endsWith('-01-01') : d.endsWith('-01')) ticks.push([x(i), years ? d.slice(0, 4) : Day.monthShort(d)]);
  }
  const minGap = years ? 30 : 26;
  let lastX = -Infinity;
  const axis = ticks.map(([tx, t]) => {
    const label = tx - lastX >= minGap && tx < W - 14 ? (lastX = tx, `<text class="t-axis" x="${tx + 2}" y="${H - 2}">${years ? `’${t.slice(2)}` : t}</text>`) : '';
    return `<line class="t-tick" x1="${tx}" x2="${tx}" y1="${bottom}" y2="${bottom + 3}"/>${label}`;
  }).join('');
  const gy = y(state.goal).toFixed(1);
  plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="trend-grad" x1="0" x2="0" y1="0" y2="1">
      <stop offset="0" style="stop-color:var(--night);stop-opacity:0.32"/><stop offset="1" style="stop-color:var(--night);stop-opacity:0.02"/></linearGradient></defs>
    <rect class="t-win" id="trend-win" x="0" y="1" width="0" height="${bottom - 1}" rx="3"/>
    <path class="t-area" d="${area}"/>
    ${metric.goal ? `<line class="t-goal" x1="0" x2="${W}" y1="${gy}" y2="${gy}"/>
    <text class="t-goal-lbl" x="2" y="${Number(gy) - 3}">Ziel ${Fmt.dur(state.goal)} h</text>` : ''}
    <path class="t-line" d="${line}"/>
    ${axis}
    <g id="trend-cursor" visibility="hidden"><line class="t-cursor" y1="1" y2="${bottom}"/><circle class="t-dot" r="3.5"/></g>
  </svg>`;
  state.trend = { rolled, x, y, W, n, offset, win, metric };
  updateTrendWindow();
  setTrendInfo(null);
}

/** Header text: latest value + direction, or the value under the finger. */
function setTrendInfo(i) {
  const t = state.trend;
  const info = $('#trend-info');
  if (!t) return;
  if (i !== null) {
    let j = i;
    while (j > 0 && t.rolled[j] === null) j -= 1;
    const v = t.rolled[j];
    info.innerHTML = `${Day.german(state.days[i + t.offset])} · ${v === null ? 'keine Daten' : `<b>${t.metric.fmt(v)}</b>`}`;
    return;
  }
  let last = t.n - 1;
  while (last > 0 && t.rolled[last] === null) last -= 1;
  const v = t.rolled[last];
  const before = t.rolled[Math.max(0, last - t.win)];
  const delta = before === null ? 0 : v - before;
  let arrow = '';
  if (Math.abs(delta) >= 10) {
    // Longer sleep is good, an earlier or later clock time is neutral
    const cls = t.metric.goal ? (delta > 0 ? 'up' : 'down') : '';
    arrow = `<span class="${cls}">${delta > 0 ? '↗' : '↘'}</span> `;
  }
  let extra;
  if (t.metric.goal) {
    const gap = Math.round(state.goal - v);
    extra = gap <= 0 ? 'Ziel erreicht' : `${Fmt.dur(gap)} h unter Ziel`;
  } else {
    extra = before === null ? '' : `vor ${t.win} T. ${t.metric.fmt(before)}`;
  }
  info.innerHTML = `${arrow}<b>${t.metric.fmt(v)}</b>${extra ? ` · ${extra}` : ''}`;
}

/** Highlights the days the chart currently shows. */
function updateTrendWindow() {
  const t = state.trend;
  const rect = $('#trend-win');
  if (!t || !rect || !state.rowH) return;
  const scroll = $('#chart-scroll');
  const first = scroll.scrollTop / state.rowH - t.offset;
  const last = (scroll.scrollTop + scroll.clientHeight) / state.rowH - 1 - t.offset;
  if (last < 0) { rect.setAttribute('width', '0'); return; } // chart shows days before the trend span
  const a = clamp(first, 0, t.n - 1);
  const b = clamp(last, a, t.n - 1);
  const x0 = t.x(a);
  rect.setAttribute('x', x0.toFixed(1));
  rect.setAttribute('width', Math.max(3, t.x(b) - x0).toFixed(1));
}

function trendFieldsHTML() {
  const opt = (list, cur) => list.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${l}</option>`).join('');
  const goals = [];
  for (let m = 5 * 60; m <= 11 * 60; m += 15) goals.push([m, `${Fmt.dur(m)} h`]);
  return `<label class="cell"><span>Trendlinie anzeigen</span><input type="checkbox" class="switch" data-trend="on"${state.showTrend ? ' checked' : ''}></label>
    <label class="field"><span>Zeigt</span><select data-trend="metric">${opt(Object.entries(TREND_METRICS).map(([k, m]) => [k, m.label]), state.trendMetric)}</select></label>
    <label class="field"><span>Ø über</span><select data-trend="window">${opt(TREND_WINDOWS, state.trendWindow)}</select></label>
    <label class="field"><span>Zeitraum</span><select data-trend="span">${opt(TREND_SPANS, state.trendSpan)}</select></label>
    <label class="field" data-goal-row${trendMetric().goal ? '' : ' hidden'}><span>Schlafziel</span><select data-trend="goal">${opt(goals, state.goal)}</select></label>`;
}

/** Wires the trend fields inside root; onChange runs after every change. */
function bindTrendFields(root, onChange) {
  root.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-trend]');
    if (!el) return;
    const k = el.dataset.trend;
    if (k === 'on') { state.showTrend = el.checked; prefs.set('showTrend', el.checked); }
    if (k === 'metric') { state.trendMetric = el.value; prefs.set('trendMetric', el.value); }
    if (k === 'window') { state.trendWindow = Number(el.value); prefs.set('trendWindow', state.trendWindow); }
    if (k === 'span') { state.trendSpan = Number(el.value); prefs.set('trendSpan', state.trendSpan); }
    if (k === 'goal') { state.goal = Number(el.value); prefs.set('goalMinutes', state.goal); }
    const goalRow = $('[data-goal-row]', root);
    if (goalRow) goalRow.hidden = !trendMetric().goal;
    onChange();
  });
}

function openTrendOptions() {
  if (state.sheetOpen) return;
  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <span></span>
      <h2>Trend</h2>
      <button class="link strong" data-act="done">Fertig</button>
    </div>
    <div class="sheet-body">
      <div class="group" style="margin-top:16px">${trendFieldsHTML()}</div>
      <p class="footnote">Mehr Einstellungen findest du im Tab Einstellungen.</p>
    </div>`);
  bindTrendFields(sheet, () => { renderTrend(); });
  $('[data-act="done"]', sheet).addEventListener('click', close);
}

function setupTrend() {
  const plot = $('#trend-plot');
  const scroll = $('#chart-scroll');
  let raf = 0;
  scroll.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; updateTrendWindow(); updateYear(); });
  }, { passive: true });
  const indexAt = (ev) => {
    const r = plot.getBoundingClientRect();
    return Math.round(clamp((ev.clientX - r.left) / r.width, 0, 1) * (state.trend.n - 1));
  };
  const showCursor = (i) => {
    const t = state.trend;
    const g = $('#trend-cursor');
    if (!g) return;
    let j = i;
    while (j > 0 && t.rolled[j] === null) j -= 1;
    const cx = t.x(i).toFixed(1);
    $('line', g).setAttribute('x1', cx);
    $('line', g).setAttribute('x2', cx);
    const dot = $('circle', g);
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', t.rolled[j] === null ? -20 : t.y(t.rolled[j]).toFixed(1));
    g.setAttribute('visibility', 'visible');
    setTrendInfo(i);
  };
  const jumpTo = (i) => {
    const target = (i + state.trend.offset) * state.rowH - scroll.clientHeight / 2 + state.rowH / 2;
    scroll.scrollTop = clamp(target, 0, scroll.scrollHeight - scroll.clientHeight);
    updateTrendWindow();
  };
  let active = false;
  let hideTimer = 0;
  plot.addEventListener('pointerdown', (ev) => {
    if (!state.trend) return;
    active = true;
    plot.setPointerCapture(ev.pointerId);
    clearTimeout(hideTimer);
    const i = indexAt(ev);
    showCursor(i);
    jumpTo(i);
  });
  plot.addEventListener('pointermove', (ev) => {
    if (!state.trend) return;
    if (active) { const i = indexAt(ev); showCursor(i); jumpTo(i); return; }
    if (ev.pointerType === 'mouse') showCursor(indexAt(ev));
  });
  const end = () => {
    active = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      const g = $('#trend-cursor');
      if (g) g.setAttribute('visibility', 'hidden');
      setTrendInfo(null);
    }, 1400);
  };
  plot.addEventListener('pointerup', end);
  $('#trend-head').addEventListener('click', openTrendOptions);
  plot.addEventListener('pointercancel', end);
  plot.addEventListener('pointerleave', () => { if (!active) end(); });
}

function setupChart() {
  const scroll = $('#chart-scroll');
  const chart = $('#chart');

  $$('#zoom button').forEach((b) => b.addEventListener('click', () => {
    const d = Number(b.dataset.days);
    setDaysVisible(d === 0 ? state.days.length : d);
  }));

  chart.addEventListener('click', (ev) => {
    const bar = ev.target.closest('.bar');
    if (bar) { openEditor(bar.dataset.owner); return; }
    const row = ev.target.closest('.row');
    if (!row) return;
    const day = row.dataset.day;
    const track = $('.track', row);
    const rect = track.getBoundingClientRect();
    if (ev.clientX >= rect.left && rect.width > 0) {
      const minute = ((ev.clientX - rect.left) / rect.width) * 1440;
      const tol = (12 / rect.width) * 1440;
      const hits = store.segments(day).filter((s) => minute >= s.start - tol && minute <= s.end + tol);
      const hit = hits.find((s) => s.kind === 'nap') || hits[0];
      if (hit) { openEditor(hit.owner); return; }
    }
    if (day <= Day.today()) openEditor(day);
  });

  // Pinch zoom (iPhone) – two fingers
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroll.addEventListener('touchstart', (ev) => {
    if (ev.touches.length === 2) {
      const r = scroll.getBoundingClientRect();
      pinch = {
        d0: dist(ev.touches),
        v0: clamp(state.daysVisible || state.days.length, 4, state.days.length),
        y: (ev.touches[0].clientY + ev.touches[1].clientY) / 2 - r.top,
      };
    }
  }, { passive: true });
  scroll.addEventListener('touchmove', (ev) => {
    if (pinch && ev.touches.length === 2) {
      ev.preventDefault();
      const scale = dist(ev.touches) / pinch.d0;
      if (scale > 0) setDaysVisible(pinch.v0 / scale, { anchorY: pinch.y });
    }
  }, { passive: false });
  scroll.addEventListener('touchend', (ev) => { if (ev.touches.length < 2) pinch = null; });
  // Block Safari page zoom
  document.addEventListener('gesturestart', (ev) => ev.preventDefault());
  document.addEventListener('gesturechange', (ev) => ev.preventDefault());

  // Trackpad pinch / Ctrl+wheel (Mac browser)
  scroll.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    const r = scroll.getBoundingClientRect();
    const factor = Math.exp(ev.deltaY * 0.01);
    setDaysVisible((state.daysVisible || state.days.length) * factor, { anchorY: ev.clientY - r.top });
  }, { passive: false });

  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  $('#zoom-hint').textContent = isTouch ? '2 Finger: Zoom' : 'Trackpad-Pinch: Zoom';

  // Re-layout on size change (rotation, window resize)
  let lastW = 0;
  let lastH = 0;
  new ResizeObserver(() => {
    if (state.tab !== 'chart') return;
    const w = scroll.clientWidth;
    const h = scroll.clientHeight;
    if (Math.abs(w - lastW) > 2) { lastW = w; lastH = h; renderChart(); return; }
    if (Math.abs(h - lastH) > 2) { lastH = h; applyZoom(); }
  }).observe(scroll);
}

// ---------------------------------------------------------------------------
// Wheel picker (scroll-snap)

const ITEM_H = 40;

function makeWheel(items, index, onChange, { clock = false, label = '' } = {}) {
  const el = document.createElement('div');
  el.className = `wheel${clock ? ' clock' : ''}`;
  el.tabIndex = 0;
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', label);
  el.innerHTML = `<div class="spacer"></div>${items.map((t, i) => `<div class="item" data-i="${i}" role="option">${esc(t)}</div>`).join('')}<div class="spacer"></div>`;
  let current = index;
  let programmatic = false;
  const itemEls = $$('.item', el);
  const mark = (i) => itemEls.forEach((it, k) => {
    it.classList.toggle('sel', k === i);
    it.setAttribute('aria-selected', k === i ? 'true' : 'false');
  });
  const setIndex = (i, smooth = false) => {
    current = clamp(i, 0, items.length - 1);
    programmatic = !smooth;
    el.scrollTo({ top: current * ITEM_H, behavior: smooth ? 'smooth' : 'auto' });
    mark(current);
    if (!smooth) requestAnimationFrame(() => { programmatic = false; });
  };
  el.addEventListener('scroll', () => {
    const i = clamp(Math.round(el.scrollTop / ITEM_H), 0, items.length - 1);
    if (i !== current) {
      current = i;
      mark(i);
      if (!programmatic) onChange(i);
    }
  }, { passive: true });
  el.addEventListener('click', (ev) => {
    const it = ev.target.closest('.item');
    if (it) { const i = Number(it.dataset.i); setIndex(i, true); onChange(i); }
  });
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const i = clamp(current + (ev.key === 'ArrowDown' ? 1 : -1), 0, items.length - 1);
      setIndex(i, true);
      onChange(i);
    }
  });
  // Mouse wheel on desktop: one step per notch
  el.addEventListener('wheel', (ev) => {
    if (Math.abs(ev.deltaY) < 1 || ev.ctrlKey) return;
    if (window.matchMedia('(pointer: fine)').matches && Math.abs(ev.deltaY) >= 40) {
      ev.preventDefault();
      const i = clamp(current + Math.sign(ev.deltaY), 0, items.length - 1);
      setIndex(i, true);
      onChange(i);
    }
  }, { passive: false });
  mark(current);
  return { el, setIndex, get index() { return current; } };
}

/** Two wheels (hours + minutes in 5-min steps) bound to a minute value. */
function makeTimeWheels(container, initialMinutes, { mode, onChange }) {
  const hours = 24;
  const hItems = Array.from({ length: hours }, (_, h) => (mode === 'clock' ? String(h).padStart(2, '0') : `${h} Std`));
  const mItems = Array.from({ length: 12 }, (_, i) => (mode === 'clock' ? String(i * 5).padStart(2, '0') : `${String(i * 5).padStart(2, '0')} Min`));
  let value = initialMinutes;
  const split = (v) => ({ h: clamp(Math.floor(v / 60), 0, hours - 1), m: clamp(Math.round((v % 60) / 5), 0, 11) });
  const s = split(value);
  const update = () => { value = hw.index * 60 + mw.index * 5; onChange(value); };
  const hw = makeWheel(hItems, s.h, update, { clock: mode === 'clock', label: mode === 'clock' ? 'Stunde' : 'Stunden' });
  const mw = makeWheel(mItems, s.m, update, { clock: mode === 'clock', label: 'Minuten' });
  container.innerHTML = '';
  container.append(hw.el);
  if (mode === 'clock') {
    const colon = document.createElement('span');
    colon.className = 'colon';
    colon.textContent = ':';
    container.append(colon);
  }
  container.append(mw.el);
  return {
    sync(v) { value = v; const p = split(v); hw.setIndex(p.h); mw.setIndex(p.m); },
    layout() { const p = split(value); hw.setIndex(p.h); mw.setIndex(p.m); },
  };
}

// ---------------------------------------------------------------------------
// Sheets

function openSheet(html, { onClose } = {}) {
  const root = $('#sheet-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  root.append(backdrop);
  state.sheetOpen = true;
  const sheet = $('.sheet', backdrop);
  const close = () => {
    if (!backdrop.isConnected) return;
    sheet.classList.add('closing');
    backdrop.classList.add('closing');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => { backdrop.remove(); state.sheetOpen = !!$('.sheet-backdrop'); if (onClose) onClose(); }, 200);
  };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  return { sheet, close };
}

// ---------------------------------------------------------------------------
// Editor

function napRowHTML(n) {
  const opts = [];
  for (let m = 5; m <= 360; m += 5) opts.push(`<option value="${m}"${m === n.durationMinutes ? ' selected' : ''}>${m} min${m >= 60 ? ` (${Fmt.dur(m)} h)` : ''}</option>`);
  if (n.durationMinutes % 5 !== 0 || n.durationMinutes > 360) {
    opts.unshift(`<option value="${n.durationMinutes}" selected>${n.durationMinutes} min (${Fmt.dur(n.durationMinutes)} h)</option>`);
  }
  return `<div class="nap" data-id="${n.id}">
    <div class="nap-head"><span class="dot"></span><b class="num">${Fmt.clock(napStart(n))} – ${Fmt.clock(n.endMinute)}</b>
      <span class="len num">${Fmt.durLong(n.durationMinutes)}</span>
      <button class="nap-del" data-del="${n.id}" aria-label="Nap entfernen">Entfernen</button></div>
    <label class="field"><span>Aufgewacht um</span><input type="time" step="300" data-end="${n.id}" value="${Fmt.clock(n.endMinute)}"></label>
    <label class="field"><span>Dauer</span><select data-dur="${n.id}">${opts.join('')}</select></label>
  </div>`;
}

function greetingText() {
  const h = new Date().getHours();
  if (h < 11) return 'Guten Morgen!';
  if (h < 18) return 'Hallo!';
  return 'Guten Abend!';
}

const weekTitle = (day) => {
  const mon = Day.monday(day);
  return `Notiz zur Woche · KW ${Day.isoWeek(day)} (${Day.short(mon)}–${Day.short(Day.add(mon, 6))})`;
};

function catChipsHTML(selected) {
  return `<button class="cat-chip${!selected ? ' is-active' : ''}" data-tag="">Keine</button>`
    + store.categories.map((c) => `<button class="cat-chip${c.id === selected ? ' is-active' : ''}" data-tag="${esc(c.id)}" style="--c:${c.color}"><i></i>${esc(c.name)}</button>`).join('')
    + '<button class="cat-chip edit" data-act="cats">Bearbeiten …</button>';
}

function openEditor(day, { auto = false, wake: presetWake = null } = {}) {
  if (state.sheetOpen) return;
  const today = Day.today();
  if (day > today) return;

  const existing = store.get(day);
  const defaults = store.latestBefore(day) || store.latestBefore(null);
  const defWake = defaults ? defaults.wakeMinute : 7 * 60;
  const defDur = defaults ? defaults.durationMinutes : 7 * 60;
  const fields = (e) => (e ? {
    kind: e.kind,
    wake: e.kind === 'sleep' ? e.wakeMinute : defWake, // null = time unknown
    dur: e.kind === 'sleep' ? e.durationMinutes : defDur,
    naps: e.naps.map((n) => ({ ...n })),
    note: e.note || '',
    tag: e.tag || '',
  } : { kind: 'sleep', wake: defWake, dur: defDur, naps: [], note: '', tag: '' });
  const f = {
    day,
    sourceDay: existing ? day : null, // entry the editor was opened with
    loadedDay: existing ? day : null, // stored entry the form currently shows
    ...fields(existing),
    weekNote: store.weekNote(day),
  };
  if (!existing && presetWake !== null) f.wake = presetWake;

  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <button class="link" data-act="cancel">${auto && !existing ? 'Später' : 'Abbrechen'}</button>
      <h2 id="ed-title"></h2>
      <button class="link strong" data-act="save">Sichern</button>
    </div>
    <div class="sheet-body">
      ${auto && !existing ? `<div class="group greeting" style="margin-top:16px"><strong>${greetingText()}</strong><span>Trag kurz ein, wann du aufgewacht bist und wie lange du geschlafen hast.</span></div>` : ''}
      <h3 class="group-title">Tag</h3>
      <div class="group">
        <label class="field"><span>Aufgewacht am</span><input type="date" id="ed-date" max="${today}" value="${day}"></label>
        <div class="chips">
          <button class="chip" data-quick="0">Heute</button>
          <button class="chip" data-quick="-1">Gestern</button>
          <button class="chip" data-quick="-2">Vorgestern</button>
        </div>
        <p class="hint" id="ed-hint" hidden></p>
      </div>
      <p class="footnote" id="ed-long"></p>
      <div class="segmented kind-seg" id="ed-kind" role="group" aria-label="Art des Eintrags">
        <button data-kind="sleep">Geschlafen</button>
        <button data-kind="nosleep">Kein Schlaf</button>
        <button data-kind="none">Nicht erfasst</button>
      </div>
      <div id="ed-sleep">
        <h3 class="group-title">Aufgewacht um<button class="link-btn" data-act="wake-now" id="ed-now">Jetzt</button></h3>
        <div class="group">
          <div class="wheels" id="ed-wake"></div>
          <div class="cell" id="ed-wake-unknown"><span>Uhrzeit unbekannt</span><button class="link-btn" data-act="set-wake">Uhrzeit eintragen</button></div>
        </div>
        <h3 class="group-title">Geschlafen</h3>
        <div class="group"><div class="wheels" id="ed-dur"></div></div>
        <p class="footnote" id="ed-asleep"></p>
      </div>
      <p class="footnote" id="ed-kind-hint"></p>
      <div id="ed-naps-wrap">
        <h3 class="group-title">Naps (optional)</h3>
        <div class="group" id="ed-naps"></div>
      </div>
      <h3 class="group-title">Kategorie</h3>
      <div class="group"><div class="cat-chips" id="ed-cats"></div></div>
      <h3 class="group-title">Notiz zum Tag</h3>
      <div class="group"><textarea id="ed-note" rows="2" maxlength="2000" placeholder="z. B. krank, spät Kaffee, Reise"></textarea></div>
      <h3 class="group-title" id="ed-week-title"></h3>
      <div class="group"><textarea id="ed-week" rows="2" maxlength="2000" placeholder="gilt für die ganze Woche"></textarea></div>
      <h3 class="group-title">Summe</h3>
      <div class="group summary" id="ed-sum"></div>
      <button class="danger-btn" data-act="delete" id="ed-delete">Eintrag löschen</button>
    </div>`);

  const dateInput = $('#ed-date', sheet);
  const noteInput = $('#ed-note', sheet);
  const weekInput = $('#ed-week', sheet);
  const wakeWheels = makeTimeWheels($('#ed-wake', sheet), f.wake ?? defWake, { mode: 'clock', onChange: (v) => { f.wake = v; refresh(); } });
  const durWheels = makeTimeWheels($('#ed-dur', sheet), f.dur, { mode: 'duration', onChange: (v) => { f.dur = v; refresh(); } });
  const layoutWheels = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (f.wake !== null) wakeWheels.sync(f.wake);
    durWheels.sync(f.dur);
  }));

  function renderNaps() {
    $('#ed-naps', sheet).innerHTML = f.naps.map(napRowHTML).join('')
      + `<button class="cell-btn" data-act="add-nap"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>${f.naps.length ? 'Weiteren Nap hinzufügen' : 'Nap hinzufügen'}</button>`;
  }

  function renderCats() { $('#ed-cats', sheet).innerHTML = catChipsHTML(f.tag); }

  function fillTexts() {
    noteInput.value = f.note;
    weekInput.value = f.weekNote;
    $('#ed-week-title', sheet).textContent = weekTitle(f.day);
  }

  function refresh() {
    $('#ed-title', sheet).textContent = f.loadedDay ? 'Eintrag bearbeiten' : 'Neuer Eintrag';
    $('#ed-long', sheet).textContent = Day.long(f.day);
    $$('#ed-kind button', sheet).forEach((b) => b.classList.toggle('is-active', b.dataset.kind === f.kind));
    const sleep = f.kind === 'sleep';
    $('#ed-sleep', sheet).hidden = !sleep;
    $('#ed-naps-wrap', sheet).hidden = f.kind === 'none';
    $('#ed-wake', sheet).hidden = f.wake === null;
    $('#ed-wake-unknown', sheet).hidden = f.wake !== null;
    $('#ed-now', sheet).hidden = f.day !== today || f.wake === null;
    const kindHint = $('#ed-kind-hint', sheet);
    kindHint.textContent = f.kind === 'nosleep' ? 'Die Nacht zählt mit 0 Stunden. Naps kannst du trotzdem eintragen.'
      : (f.kind === 'none' ? 'Der Tag zählt nicht in die Statistik. Schreib den Grund in die Notiz, z. B. „krank“.' : '');
    kindHint.hidden = sleep;
    if (sleep && f.wake !== null) {
      const start = f.wake - f.dur;
      $('#ed-asleep', sheet).textContent = `Eingeschlafen ca. ${Fmt.clock(start)} Uhr${start < 0 ? ' am Vorabend' : ''}`;
    } else {
      $('#ed-asleep', sheet).textContent = sleep ? 'Ohne Uhrzeit wird nur die Dauer gezeigt.' : '';
    }
    const napSum = f.kind === 'none' ? 0 : f.naps.reduce((s, n) => s + n.durationMinutes, 0);
    const night = sleep ? f.dur : 0;
    let sum;
    if (f.kind === 'none') {
      sum = '<div class="cell"><span>Nicht erfasst</span><span class="v">zählt nicht</span></div>';
    } else {
      sum = `<div class="cell"><span>Nachtschlaf</span><span class="v">${sleep ? Fmt.durLong(night) : 'kein Schlaf'}</span></div>`
        + (f.naps.length ? `<div class="cell"><span>${f.naps.length === 1 ? 'Nap' : `${f.naps.length} Naps`}</span><span class="v">${Fmt.durLong(napSum)}</span></div>` : '')
        + `<div class="cell strong"><span>Gesamt</span><span class="v">${Fmt.durLong(night + napSum)}</span></div>`;
    }
    $('#ed-sum', sheet).innerHTML = sum;
    $('#ed-delete', sheet).hidden = !f.loadedDay;
    $('[data-act="save"]', sheet).disabled = sleep && f.dur <= 0;
    $$('.chip', sheet).forEach((c) => c.classList.toggle('is-active', Day.add(today, Number(c.dataset.quick)) === f.day));
    for (const n of f.naps) {
      const row = $(`.nap[data-id="${n.id}"]`, sheet);
      if (row) {
        $('b', row).textContent = `${Fmt.clock(napStart(n))} – ${Fmt.clock(n.endMinute)}`;
        $('.len', row).textContent = Fmt.durLong(n.durationMinutes);
      }
    }
  }

  function loadEntry(e) {
    Object.assign(f, fields(e));
    renderNaps();
    renderCats();
    noteInput.value = f.note;
    layoutWheels();
  }

  function setDay(newDay) {
    if (!newDay || !Day.isValid(newDay) || newDay > today) { dateInput.value = f.day; return; }
    if (Day.monday(newDay) !== Day.monday(f.day) && weekInput.value.trim() === store.weekNote(f.day)) {
      f.weekNote = store.weekNote(newDay); // unchanged week note follows the week
      weekInput.value = f.weekNote;
    }
    f.day = newDay;
    dateInput.value = newDay;
    $('#ed-week-title', sheet).textContent = weekTitle(newDay);
    const hint = $('#ed-hint', sheet);
    if (newDay === f.loadedDay) {
      hint.hidden = true;
    } else if (store.get(newDay)) {
      f.loadedDay = newDay;
      loadEntry(store.get(newDay));
      hint.textContent = 'Für diesen Tag gibt es schon einen Eintrag, er wurde geladen.';
      hint.hidden = false;
    } else if (f.sourceDay && f.loadedDay === f.sourceDay) {
      hint.textContent = `Beim Sichern wird der Eintrag vom ${Day.label(f.sourceDay)} auf diesen Tag verschoben.`;
      hint.hidden = false;
    } else {
      f.loadedDay = null;
      hint.hidden = true;
    }
    refresh();
  }

  dateInput.addEventListener('change', () => setDay(dateInput.value));
  noteInput.addEventListener('input', () => { f.note = noteInput.value; });
  weekInput.addEventListener('input', () => { f.weekNote = weekInput.value; });

  sheet.addEventListener('click', (ev) => {
    const quick = ev.target.closest('[data-quick]');
    if (quick) { setDay(Day.add(today, Number(quick.dataset.quick))); return; }
    const kind = ev.target.closest('[data-kind]');
    if (kind) {
      f.kind = kind.dataset.kind;
      refresh();
      if (f.kind === 'sleep') layoutWheels();
      return;
    }
    const tag = ev.target.closest('[data-tag]');
    if (tag) { f.tag = tag.dataset.tag; renderCats(); return; }
    const del = ev.target.closest('[data-del]');
    if (del) {
      f.naps = f.naps.filter((n) => n.id !== del.dataset.del);
      renderNaps(); refresh();
      return;
    }
    const act = ev.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'cancel') close();
    if (a === 'set-wake') { f.wake = defWake; refresh(); layoutWheels(); }
    if (a === 'wake-now') { f.wake = nowMinute(); wakeWheels.sync(f.wake); refresh(); }
    if (a === 'cats') {
      openCategories(() => {
        if (f.tag && !store.category(f.tag)) f.tag = '';
        renderCats();
      });
    }
    if (a === 'add-nap') {
      const tpl = f.naps[f.naps.length - 1] || store.latestNap();
      f.naps.push({ id: uuid(), endMinute: tpl ? tpl.endMinute : 17 * 60, durationMinutes: tpl ? tpl.durationMinutes : 90 });
      renderNaps(); refresh();
    }
    if (a === 'delete' && f.loadedDay) {
      if (window.confirm(`Eintrag vom ${Day.label(f.loadedDay)} löschen?`)) {
        store.delete(f.loadedDay);
        close();
        toast('Eintrag gelöscht');
      }
    }
    if (a === 'save') {
      if (f.kind === 'sleep' && f.dur <= 0) return;
      store.setWeekNote(f.day, weekInput.value, false);
      const note = noteInput.value.trim();
      if (f.kind === 'none' && !note && !f.tag) {
        // Nothing to keep for this day, only the week note
        if (f.loadedDay) store.delete(f.loadedDay); else store.persist();
        close();
        toast(f.loadedDay ? 'Eintrag entfernt' : 'Notiz gespeichert');
        return;
      }
      const wake = f.kind === 'sleep' && f.wake !== null ? f.wake % 1440 : null;
      store.save(makeEntry(f.day, wake, f.dur, f.naps, { kind: f.kind, note, tag: f.tag }), f.loadedDay);
      requestPersist();
      close();
      toast(`${Day.label(f.day)} gespeichert`);
    }
  });

  sheet.addEventListener('change', (ev) => {
    const end = ev.target.closest('[data-end]');
    if (end) {
      const n = f.naps.find((x) => x.id === end.dataset.end);
      const [h, m] = (end.value || '').split(':').map(Number);
      if (n && Number.isFinite(h) && Number.isFinite(m)) n.endMinute = h * 60 + m;
      refresh();
    }
    const dur = ev.target.closest('[data-dur]');
    if (dur) {
      const n = f.naps.find((x) => x.id === dur.dataset.dur);
      if (n) n.durationMinutes = Number(dur.value);
      refresh();
    }
  });

  renderNaps();
  renderCats();
  fillTexts();
  refresh();
  // Wheels need layout before they can scroll to the value
  layoutWheels();
}

// ---------------------------------------------------------------------------
// Kategorien (colour codes)

function openCategories(onDone) {
  const list = store.categories.map((c) => ({ ...c }));
  const counts = {};
  for (const e of store.sorted()) if (e.tag) counts[e.tag] = (counts[e.tag] || 0) + 1;
  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <button class="link" data-act="cancel">Abbrechen</button>
      <h2>Kategorien</h2>
      <button class="link strong" data-act="save">Sichern</button>
    </div>
    <div class="sheet-body">
      <p class="footnote" style="margin-top:16px">Eine Kategorie färbt den Tag in der Tabelle, z. B. Urlaub, Reise oder krank. Auf den Farbkreis tippen, um die Farbe zu ändern.</p>
      <div class="group" id="cat-list" style="margin-top:10px"></div>
    </div>`);
  const render = () => {
    $('#cat-list', sheet).innerHTML = list.map((c) => `<div class="cat-row">
        <input type="color" value="${c.color}" data-color="${esc(c.id)}" aria-label="Farbe">
        <input type="text" value="${esc(c.name)}" data-name="${esc(c.id)}" maxlength="40" aria-label="Name">
        <span class="cat-count">${counts[c.id] ? `${counts[c.id]} T.` : ''}</span>
        <button class="nap-del" data-remove="${esc(c.id)}">Löschen</button>
      </div>`).join('')
      + '<button class="cell-btn" data-act="add"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>Neue Kategorie</button>';
  };
  sheet.addEventListener('input', (ev) => {
    const n = ev.target.closest('[data-name]');
    if (n) list.find((c) => c.id === n.dataset.name).name = n.value;
    const c = ev.target.closest('[data-color]');
    if (c) list.find((x) => x.id === c.dataset.color).color = c.value;
  });
  sheet.addEventListener('click', (ev) => {
    const rm = ev.target.closest('[data-remove]');
    if (rm) {
      const c = list.find((x) => x.id === rm.dataset.remove);
      const n = counts[c.id] || 0;
      if (!n || window.confirm(`„${c.name}“ löschen? ${n} Tage verlieren damit ihre Farbe.`)) {
        list.splice(list.indexOf(c), 1);
        render();
      }
      return;
    }
    const act = ev.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'cancel') close();
    if (act.dataset.act === 'add') {
      list.push({ id: `k${Date.now().toString(36)}`, name: '', color: CATEGORY_COLORS[list.length % CATEGORY_COLORS.length] });
      render();
      const inputs = $$('[data-name]', sheet);
      inputs[inputs.length - 1].focus();
    }
    if (act.dataset.act === 'save') {
      store.saveCategories(list.map((c) => ({ ...c, name: c.name.trim() || 'Ohne Namen' })));
      close();
      if (onDone) onDone();
      toast('Kategorien gespeichert');
    }
  });
  render();
}

// ---------------------------------------------------------------------------
// Tabelle

function renderTable() {
  $$('#table-mode button').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === state.tableMode));
  $('#btn-missing').classList.toggle('is-off', !state.showMissing);
  $('#btn-missing').style.visibility = state.tableMode === 'days' ? 'visible' : 'hidden';
  if (state.tableMode === 'days') renderDaysTable(); else renderWeekdayTable();
}

function renderDaysTable() {
  const today = Day.today();
  let days = store.displayDays().filter((d) => d <= today).reverse();
  if (!state.showMissing) days = days.filter((d) => store.get(d) || d === today);
  // Month averages in one pass
  const byMonth = new Map();
  for (const e of store.sorted()) {
    const m = Day.month(e.day);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(e);
  }
  const parts = ['<div class="t-head t-grid"><span>Tag</span><span>Schlaf</span><span class="r">Nacht</span><span class="r">Nap</span><span class="r">Gesamt</span></div>'];
  let month = null;
  let week = null;
  for (const d of days) {
    if (Day.month(d) !== month) {
      month = Day.month(d);
      const ms = stats(byMonth.get(month) || []);
      parts.push(`<div class="t-month"><strong>${Day.monthTitle(month)}</strong>${ms.count ? `<span>Ø ${Fmt.dur(ms.avgNight)} h Nacht · Ø ${Fmt.dur(ms.avgTotal)} h gesamt</span>` : ''}</div>`);
    }
    const mon = Day.monday(d);
    if (mon !== week) {
      week = mon;
      const wn = store.weekNotes[mon];
      if (wn) {
        parts.push(`<button class="t-week" data-day="${d}"><span class="kw">KW ${Day.isoWeek(d)}</span><span class="wn">${esc(wn)}</span></button>`);
      }
    }
    const e = store.get(d);
    const cls = ['t-row', 't-grid'];
    if (Day.isWeekend(d)) cls.push('weekend');
    if (d === today) cls.push('today');
    const cat = e ? store.category(e.tag) : null;
    if (cat) cls.push('tagged');
    const style = cat ? ` style="--tag:${cat.color}"` : '';
    const dayCell = `<span class="d"><b>${Day.wd(d)}</b>${Day.short(d)}</span>`;
    const catLine = cat ? `<span class="t-cat"><i></i>${esc(cat.name)}</span>` : '';
    if (e && e.kind === 'none') {
      parts.push(`<button class="${cls.join(' ')}" data-day="${d}"${style}>${dayCell}`
        + `<span class="span2 none">${esc(e.note ? firstLine(e.note) : 'nicht erfasst')}</span><span class="r muted">–</span>`
        + `${catLine}</button>`);
    } else if (e) {
      const nap = e.naps.length
        ? `${Fmt.dur(napMinutes(e))}${e.naps.length > 1 ? `<sup>×${e.naps.length}</sup>` : ''}`
        : '<span class="muted">–</span>';
      let when;
      if (e.kind === 'nosleep') when = '<span class="nosleep">kein Schlaf</span>';
      else if (e.wakeMinute === null) when = '<span class="muted">ohne Uhrzeit</span>';
      else when = `${Fmt.clock(sleepStart(e))}–${Fmt.clock(e.wakeMinute)}`;
      const note = e.note ? `<span class="t-note">${esc(e.note)}</span>` : '';
      parts.push(`<button class="${cls.join(' ')}" data-day="${d}"${style}>${dayCell}`
        + `<span class="sec">${when}</span>`
        + `<span class="r">${Fmt.dur(e.durationMinutes)}</span><span class="r">${nap}</span>`
        + `<span class="r tot">${Fmt.dur(totalMinutes(e))}</span>${catLine}${note}</button>`);
    } else {
      parts.push(`<button class="${cls.join(' ')}" data-day="${d}">${dayCell}`
        + `<span class="span2">${d === today ? 'heute noch offen' : 'kein Eintrag'}</span><span class="plus">+</span></button>`);
    }
  }
  if (!store.size) {
    parts.push('<div class="empty" style="position:static;padding:60px 40px"><strong>Noch keine Einträge</strong><span>Tippe auf einen Tag, um ihn einzutragen.</span></div>');
  }
  $('#table').innerHTML = parts.join('');
}

function renderWeekdayTable() {
  const entries = state.wdPeriod === 0 ? store.sorted() : store.lastDays(state.wdPeriod);
  const rows = statsByWeekday(entries);
  const all = stats(entries);
  const cell = (v, f) => (v === null ? '–' : f(v));
  const tr = (name, s, cls = '') => `<tr class="${cls}"><td>${name}</td><td>${cell(s.avgNight, Fmt.dur)}</td>`
    + `<td>${cell(s.avgWake, Fmt.clock)}</td><td>${cell(s.avgTotal, Fmt.dur)}</td>`
    + `<td>${s.count ? s.napCount : '–'}</td><td>${s.count}</td></tr>`;
  $('#table').innerHTML = `<div class="wd-wrap">
    <div class="segmented" id="wd-period">
      <button data-p="30" class="${state.wdPeriod === 30 ? 'is-active' : ''}">30 Tage</button>
      <button data-p="90" class="${state.wdPeriod === 90 ? 'is-active' : ''}">90 Tage</button>
      <button data-p="0" class="${state.wdPeriod === 0 ? 'is-active' : ''}">Alle</button>
    </div>
    <table class="wd-table">
      <thead><tr><th>Tag</th><th>Nacht</th><th>Auf</th><th>Gesamt</th><th>Naps</th><th>n</th></tr></thead>
      <tbody>${rows.map((s, i) => tr(WEEKDAYS_LONG[i], s, i >= 5 ? 'we' : '')).join('')}${tr('Alle Tage', all, 'sum')}</tbody>
    </table>
    <p class="footnote">Durchschnittswerte. Auf = Aufwachzeit (nur Tage mit Uhrzeit), Naps = Anzahl Naps, n = eingetragene Tage. „Kein Schlaf“ zählt mit 0 h, „nicht erfasst“ zählt nicht.</p>
  </div>`;
}

function setupTable() {
  $$('#table-mode button').forEach((b) => b.addEventListener('click', () => { state.tableMode = b.dataset.mode; renderTable(); }));
  $('#btn-missing').addEventListener('click', () => {
    state.showMissing = !state.showMissing;
    prefs.set('showMissing', state.showMissing);
    renderTable();
    toast(state.showMissing ? 'Tage ohne Eintrag werden gezeigt' : 'Tage ohne Eintrag ausgeblendet');
  });
  $('#table').addEventListener('click', (ev) => {
    const row = ev.target.closest('.t-row, .t-week');
    if (row) { openEditor(row.dataset.day); return; }
    const p = ev.target.closest('[data-p]');
    if (p) { state.wdPeriod = Number(p.dataset.p); renderWeekdayTable(); }
  });
}

// ---------------------------------------------------------------------------
// Daten: export / import

function renderData() {
  const first = store.firstDay();
  const all = store.sorted();
  const naps = all.reduce((s, e) => s + e.naps.length, 0);
  const notes = all.filter((e) => e.note).length + Object.keys(store.weekNotes).length;
  $('#overview').innerHTML = `<div class="cell"><span>Eingetragene Tage</span><span class="v">${store.size}</span></div>`
    + (first ? `<div class="cell"><span>Seit</span><span class="v">${Day.german(first)}</span></div>` : '')
    + `<div class="cell"><span>Naps</span><span class="v">${naps}</span></div>`
    + `<div class="cell"><span>Notizen</span><span class="v">${notes}</span></div>`;
  $('#version').textContent = `Schlaftagebuch ${APP_VERSION}`;
}

/** Share sheet on iPhone, download elsewhere. */
async function shareFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(`${name} gespeichert`);
}

function exportFile(kind) {
  const stamp = Day.today();
  const entries = store.sorted();
  if (kind === 'image') { openImageExport(); return; }
  if (!entries.length) { toast('Noch keine Einträge zum Exportieren'); return; }
  if (kind === 'days') shareFile(new Blob([exportDaysCSV(entries, store.meta())], { type: 'text/csv' }), `Schlaftagebuch_${stamp}.csv`);
  if (kind === 'naps') shareFile(new Blob([exportNapsCSV(entries)], { type: 'text/csv' }), `Schlaftagebuch_Naps_${stamp}.csv`);
  if (kind === 'json') shareFile(new Blob([encodeBackup(entries, store.meta())], { type: 'application/json' }), `Schlaftagebuch_Backup_${stamp}.json`);
}

async function decodeFileText(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_) {
    return new TextDecoder('windows-1252').decode(buf); // older Excel CSV files
  }
}

async function importFile(file) {
  let data;
  let skipped = 0;
  try {
    const text = await decodeFileText(file);
    const trimmed = text.replace(/^﻿/, '').trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      data = decodeBackup(trimmed);
      const ok = data.entries.filter(isPlausible);
      skipped = data.entries.length - ok.length;
      data.entries = ok;
    } else {
      data = parseCSV(text, store.categories);
      ({ skipped } = data);
    }
    if (!data.entries.length) throw new Error('Keine gültigen Tage gefunden.');
  } catch (err) {
    window.alert(`Import nicht möglich: ${err.message}`);
    return;
  }
  openImportSheet(file.name, data, skipped);
}

function openImportSheet(name, data, skipped) {
  if (state.sheetOpen) return;
  const days = data.entries.map((e) => e.day).sort();
  const existing = data.entries.filter((e) => store.get(e.day)).length;
  const weekNotes = Object.keys(data.weekNotes || {}).length;
  const cats = (data.categories || []).length;
  const cell = (t, v) => `<div class="cell"><span>${t}</span><span class="v">${v}</span></div>`;
  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <button class="link" data-act="cancel">Abbrechen</button>
      <h2>Importieren</h2>
      <span></span>
    </div>
    <div class="sheet-body">
      <p class="footnote" style="margin-top:16px">${esc(name)}</p>
      <div class="group" style="margin-top:8px">
        ${cell('Tage in der Datei', data.entries.length)}
        ${cell('Zeitraum', `${Day.german(days[0])} – ${Day.german(days[days.length - 1])}`)}
        ${cell('Davon neu', data.entries.length - existing)}
        ${existing ? cell('Schon vorhanden', existing) : ''}
        ${weekNotes ? cell('Wochennotizen', weekNotes) : ''}
        ${cats ? cell('Kategorien', cats) : ''}
        ${skipped ? cell('Unlesbar (übersprungen)', skipped) : ''}
      </div>
      ${existing ? `<button class="primary-btn" data-mode="new">Nur neue Tage übernehmen</button>
        <button class="secondary-btn" data-mode="all">Alles übernehmen (${existing} Tage überschreiben)</button>
        <p class="footnote">„Nur neue Tage“ lässt deine vorhandenen Einträge unverändert.</p>`
    : '<button class="primary-btn" data-mode="all">Importieren</button>'}
    </div>`);
  sheet.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="cancel"]')) { close(); return; }
    const m = ev.target.closest('[data-mode]');
    if (!m) return;
    const r = store.merge(data, { overwrite: m.dataset.mode === 'all' });
    requestPersist();
    close();
    toast(`Import fertig: ${r.added} neue Tage${r.replaced ? `, ${r.replaced} aktualisiert` : ''}`);
  });
}

// ---------------------------------------------------------------------------
// Einstellungen

const THEME_COLORS = { light: '#f2f2f7', dark: '#000000' };

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme; else delete root.dataset.theme;
  // Status bar colour follows the chosen look
  $$('meta[name="theme-color"]').forEach((m) => {
    const media = m.getAttribute('media') || '';
    const own = media.includes('dark') ? 'dark' : 'light';
    m.setAttribute('content', THEME_COLORS[theme === 'system' ? own : theme]);
  });
}

function renderSettings() {
  renderSyncGroup();
  $$('#opt-theme button').forEach((b) => b.classList.toggle('is-active', b.dataset.theme === state.theme));
  $('#settings-trend').innerHTML = trendFieldsHTML();
  $('#opt-rhythm').checked = state.showRhythm;
  $('#cat-count').textContent = String(store.categories.length);
}

// ---------------------------------------------------------------------------
// Sync (private GitHub repo)

const syncConfig = () => { const c = prefs.get('sync', null); return c && c.repo && c.token ? c : null; };
let syncRunning = null;
let syncAgain = false;
let syncTimer = 0;
let syncErrorShown = false;

async function runSync({ manual = false } = {}) {
  const cfg = syncConfig();
  if (!cfg) return;
  if (syncRunning) { syncAgain = true; return; }
  state.syncing = true;
  if (state.tab === 'settings') renderSyncGroup();
  syncRunning = (async () => {
    try {
      const r = await syncOnce(cfg, store);
      prefs.set('syncStatus', { ok: true, at: Date.now() });
      if (r.fromRemote) toast(`Vom anderen Gerät übernommen: ${r.fromRemote} ${r.fromRemote === 1 ? 'Tag' : 'Tage'}`);
      else if (manual) toast(r.pushed ? 'Synchronisiert' : 'Alles aktuell');
    } catch (err) {
      const msg = err instanceof SyncError ? err.message : `Sync fehlgeschlagen: ${err.message}`;
      prefs.set('syncStatus', { ok: false, at: Date.now(), msg, code: err.code || '' });
      // Automatic runs stay quiet when offline and report other problems once
      if (manual || (!syncErrorShown && err.code !== 'offline')) { toast(msg); syncErrorShown = true; }
    } finally {
      state.syncing = false;
      syncRunning = null;
      if (state.tab === 'settings') renderSyncGroup();
      if (syncAgain) { syncAgain = false; runSync(); }
    }
  })();
  await syncRunning;
}

/** After a change: sync a few seconds later, so several quick edits go out together. */
function scheduleSync() {
  const cfg = syncConfig();
  if (!cfg || cfg.auto === false) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncTimer = 0; runSync(); }, 3000);
}

function syncStatusText() {
  if (state.syncing) return ['läuft …', false];
  const s = prefs.get('syncStatus', null);
  if (!s) return ['noch nicht', false];
  if (!s.ok) return [s.code === 'offline' ? 'offline' : 'Fehler', true];
  const d = new Date(s.at);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const today = Day.today();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return [key === today ? `heute ${time}` : `${Day.short(key)} ${time}`, false];
}

function renderSyncGroup() {
  const cfg = syncConfig();
  const el = $('#settings-sync');
  const note = $('#sync-note');
  if (!cfg) {
    el.innerHTML = '<p class="cell-text">Gleicht deine Einträge zwischen iPhone und Mac ab, über ein privates GitHub-Repo. Auf Wunsch verschlüsselt.</p>'
      + '<button class="cell-btn" data-sync="setup"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/></svg>Einrichten …</button>';
    note.textContent = 'Du brauchst ein privates GitHub-Repo und einen Zugangsschlüssel nur für dieses Repo (Fine-grained token, Contents: Read and write).';
    return;
  }
  const [status, isErr] = syncStatusText();
  const s = prefs.get('syncStatus', null);
  el.innerHTML = `<div class="cell"><span>Repo</span><span class="v ell">${esc(cfg.repo)}</span></div>
    <div class="cell"><span>Zuletzt</span><span class="v${isErr ? ' sync-err' : ''}">${status}</span></div>
    <div class="cell"><span>Verschlüsselt</span><span class="v">${cfg.pass ? 'ja' : 'nein'}</span></div>
    <label class="cell"><span>Automatisch</span><input type="checkbox" class="switch" data-sync="auto"${cfg.auto === false ? '' : ' checked'}></label>
    <button class="cell-btn" data-sync="now"${state.syncing ? ' disabled' : ''}><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3"/><path d="M18 3v4h-4M6 21v-4h4"/></svg>Jetzt synchronisieren</button>
    <button class="cell-btn" data-sync="setup"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>Ändern …</button>
    <button class="cell-btn danger" data-sync="off"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>Auf diesem Gerät trennen</button>`;
  note.textContent = s && !s.ok && s.code !== 'offline' ? s.msg
    : 'Automatisch heißt: beim Öffnen der App und kurz nach jeder Änderung. Der Schlüssel bleibt nur auf diesem Gerät.';
  note.classList.toggle('sync-err', !!(s && !s.ok && s.code !== 'offline'));
}

function openSyncSetup() {
  if (state.sheetOpen) return;
  const old = syncConfig();
  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <button class="link" data-act="cancel">Abbrechen</button>
      <h2>Sync einrichten</h2>
      <button class="link strong" data-act="connect">Verbinden</button>
    </div>
    <div class="sheet-body">
      <h3 class="group-title">Privates Repo</h3>
      <div class="group"><label class="field"><span>Repo</span><input class="wide" id="sy-repo" placeholder="name/schlaf-daten" autocapitalize="off" autocorrect="off" spellcheck="false" value="${old ? esc(old.repo) : ''}"></label></div>
      <p class="footnote">Dein GitHub-Name und der Name des privaten Repos, z. B. „maxmuster/schlaf-daten“.</p>
      <h3 class="group-title">Zugangsschlüssel</h3>
      <div class="group"><label class="field"><span>Schlüssel</span><input class="wide" id="sy-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${old ? 'gespeichert' : 'github_pat_…'}"></label></div>
      <p class="footnote">Erzeugst du auf github.com unter Settings → Developer settings → Fine-grained tokens: nur für dieses Repo, mit „Contents: Read and write“. Er bleibt nur auf diesem Gerät gespeichert.${old ? ' Leer lassen = gespeicherten behalten.' : ''}</p>
      <h3 class="group-title">Verschlüsselung (optional)</h3>
      <div class="group"><label class="field"><span>Passwort</span><input class="wide" id="sy-pass" type="password" autocomplete="new-password" placeholder="${old && old.pass ? 'gespeichert' : 'leer = ohne'}"></label></div>
      <p class="footnote">Mit Passwort liegt die Datei verschlüsselt im Repo, auch GitHub kann sie nicht lesen. Auf jedem Gerät das gleiche Passwort eingeben und gut merken: Ohne Passwort ist die Datei im Repo nicht mehr lesbar, die Daten auf deinen Geräten bleiben aber.</p>
      <p class="hint" id="sy-msg" hidden></p>
    </div>`);
  const msg = $('#sy-msg', sheet);
  const show = (t) => { msg.textContent = t; msg.hidden = !t; };
  sheet.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'cancel') { close(); return; }
    if (act.dataset.act !== 'connect') return;
    const repo = $('#sy-repo', sheet).value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
    const token = $('#sy-token', sheet).value.trim() || (old && old.repo === repo ? old.token : '');
    const pass = $('#sy-pass', sheet).value || (old && old.repo === repo ? old.pass || '' : '');
    if (!validRepo(repo)) { show('Bitte das Repo als „name/repo“ eingeben.'); return; }
    if (!token) { show('Bitte den Zugangsschlüssel einfügen.'); return; }
    act.disabled = true;
    show('Verbinde …');
    try {
      await checkRepo({ repo, token });
    } catch (err) {
      act.disabled = false;
      show(err instanceof SyncError ? err.message : `Verbindung fehlgeschlagen: ${err.message}`);
      return;
    }
    prefs.set('sync', { repo, token, pass, auto: old ? old.auto !== false : true });
    prefs.set('syncStatus', null);
    syncErrorShown = false;
    close();
    await runSync({ manual: true });
  });
}

function setupSync() {
  $('#settings-sync').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-sync]');
    if (!b) return;
    const a = b.dataset.sync;
    if (a === 'setup') openSyncSetup();
    if (a === 'now') runSync({ manual: true });
    if (a === 'off' && window.confirm('Sync auf diesem Gerät trennen? Deine Einträge bleiben hier und im Repo, nur der Schlüssel wird hier gelöscht.')) {
      prefs.set('sync', null);
      prefs.set('syncStatus', null);
      renderSyncGroup();
      toast('Sync getrennt');
    }
  });
  $('#settings-sync').addEventListener('change', (ev) => {
    const sw = ev.target.closest('[data-sync="auto"]');
    if (!sw) return;
    const cfg = syncConfig();
    if (cfg) prefs.set('sync', { ...cfg, auto: sw.checked });
  });
  const cfg = syncConfig();
  if (cfg && cfg.auto !== false) setTimeout(() => runSync(), 600);
}

function setupSettings() {
  $$('#opt-theme button').forEach((b) => b.addEventListener('click', () => {
    state.theme = b.dataset.theme;
    prefs.set('theme', state.theme);
    applyTheme(state.theme);
    renderSettings();
  }));
  bindTrendFields($('#settings-trend'), () => {});
  $('#opt-rhythm').addEventListener('change', (ev) => { state.showRhythm = ev.target.checked; prefs.set('showRhythm', state.showRhythm); });
  $('#btn-cats').addEventListener('click', () => openCategories(() => renderSettings()));
}

function setupData() {
  $$('[data-export]').forEach((b) => b.addEventListener('click', () => exportFile(b.dataset.export)));
  const input = $('#file-input');
  $('#btn-import').addEventListener('click', () => { input.value = ''; input.click(); });

  input.addEventListener('change', () => { if (input.files && input.files[0]) importFile(input.files[0]); });
}

// ---------------------------------------------------------------------------
// Image export (canvas)

function roundRect(ctx, x, y, w, h, [tl, tr, br, bl]) {
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

const segsDrawn = (d) => store.segments(d).length > 0;

function drawChartImage(days) {
  const W = 400;
  const P = 20;
  const LW = 70;
  const GAP = 6;
  const font = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif';
  const rowH = clamp(1800 / Math.max(days.length, 1), 1.2, 30);
  const entries = days.map((d) => store.get(d)).filter(Boolean);
  const hasUnknown = entries.some((e) => e.kind === 'sleep' && e.wakeMinute === null);
  const legend = [['#257de0', 'Nachtschlaf'], ['#f47230', 'Nap']];
  if (hasUnknown) legend.push(['unk', 'ohne Uhrzeit (nur Dauer)']);
  // Measure legend lines first
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `400 11px ${font}`;
  const legendPos = [];
  let lineX = P;
  let line = 0;
  for (const item of legend) {
    const w = 19 + measure.measureText(item[1]).width + 16;
    if (lineX + w > W - P && lineX > P) { line += 1; lineX = P; }
    legendPos.push([lineX, line]);
    lineX += w;
  }
  const axisY = P + 106 + line * 18 + 28;
  const headerH = axisY + 34 - P;
  const H = Math.ceil(headerH + rowH * days.length + P);
  let scale = 3;
  if (W * H * scale * scale > 16e6) scale = Math.max(1, Math.sqrt(16e6 / (W * H)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const s = stats(entries);
  // Days with only a duration: a pale dashed band without a clock position
  const UNK_FILL = 'rgba(37,125,224,0.13)';
  const UNK_LINE = 'rgba(37,125,224,0.6)';
  const unknownBand = (x, yy, w, h) => {
    roundRect(ctx, x, yy, w, h, [Math.min(4, h / 2), Math.min(4, h / 2), Math.min(4, h / 2), Math.min(4, h / 2)]);
    ctx.fillStyle = UNK_FILL;
    ctx.fill();
    if (h >= 5) {
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = UNK_LINE;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  };
  const black = '#111114';
  const gray = 'rgba(17,17,20,0.55)';
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = black;
  ctx.font = `700 20px ${font}`;
  ctx.fillText('Schlaftagebuch', P, P + 20);
  ctx.fillStyle = gray;
  ctx.font = `400 12px ${font}`;
  ctx.fillText(`${Day.german(days[0])} – ${Day.german(days[days.length - 1])} · ${days.length} Tage`, P, P + 38);

  const sums = [
    ['Ø Nacht', s.avgNight !== null ? `${Fmt.dur(s.avgNight)} h` : '–'],
    ['Ø Gesamt', s.avgTotal !== null ? `${Fmt.dur(s.avgTotal)} h` : '–'],
    ['Ø Aufgewacht', s.avgWake !== null ? Fmt.clock(s.avgWake) : '–'],
    ['Naps', String(s.napCount)],
  ];
  sums.forEach(([t, v], i) => {
    const x = P + i * 92;
    ctx.fillStyle = gray;
    ctx.font = `400 10px ${font}`;
    ctx.fillText(t, x, P + 62);
    ctx.fillStyle = black;
    ctx.font = `600 16px ${font}`;
    ctx.fillText(v, x, P + 81);
  });

  // Legend
  ctx.font = `400 11px ${font}`;
  legend.forEach(([c, t], i) => {
    const [lx, ln] = legendPos[i];
    const ly = P + 98 + ln * 18;
    if (c === 'unk') unknownBand(lx, ly, 14, 8);
    else {
      ctx.fillStyle = c;
      roundRect(ctx, lx, ly, 14, 8, [3, 3, 3, 3]);
      ctx.fill();
    }
    ctx.fillStyle = gray;
    ctx.fillText(t, lx + 19, ly + 8);
  });

  // Axis
  const tx = P + LW + GAP;
  const tw = W - P - tx;
  ctx.fillStyle = gray;
  ctx.font = `400 10.5px ${font}`;
  ctx.textAlign = 'center';
  [0, 6, 12, 18, 24].forEach((h) => ctx.fillText(String(h), tx + (h / 24) * tw, axisY));
  ctx.textAlign = 'left';

  const top = headerH;
  const chartH = rowH * days.length;
  // Weekend rows
  days.forEach((d, i) => {
    if (Day.isWeekend(d) && rowH >= 5) {
      ctx.fillStyle = 'rgba(0,0,0,0.035)';
      ctx.fillRect(tx, top + i * rowH, tw, rowH);
    }
  });
  // Grid
  for (let h = 0; h <= 24; h += 3) {
    const x = Math.min(Math.max(tx + (h / 24) * tw, tx + 0.5), tx + tw - 0.5);
    ctx.strokeStyle = h % 6 === 0 ? 'rgba(0,0,0,0.13)' : 'rgba(0,0,0,0.06)';
    ctx.lineWidth = h % 6 === 0 ? 0.75 : 0.5;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + chartH);
    ctx.stroke();
  }
  // Rows
  const barH = Math.max(1, Math.min(rowH * 0.62, 22));
  days.forEach((d, i) => {
    const y = top + i * rowH;
    const e = store.get(d);
    // Label
    if (rowH >= 15) {
      ctx.font = `600 ${rowH >= 24 ? 12 : 10.5}px ${font}`;
      ctx.fillStyle = e ? black : gray;
      ctx.fillText(Day.wd(d), P, y + rowH / 2 + 4);
      ctx.font = `400 ${rowH >= 24 ? 12 : 10.5}px ${font}`;
      ctx.fillText(Day.short(d), P + (rowH >= 24 ? 22 : 19), y + rowH / 2 + 4);
    } else if (rowH >= 9) {
      ctx.font = `400 8px ${font}`;
      ctx.fillStyle = gray;
      ctx.fillText(Day.short(d), P, y + rowH / 2 + 3);
    } else if (Day.dom(d) === 1) {
      ctx.font = `600 9px ${font}`;
      ctx.fillStyle = gray;
      ctx.fillText(`${Day.monthShort(d)} ${d.slice(2, 4)}`, P, y + 9);
    }
    if (e && !segsDrawn(d) && rowH >= 15) {
      ctx.fillStyle = gray;
      ctx.font = `400 10px ${font}`;
      ctx.fillText(e.kind === 'nosleep' ? 'kein Schlaf' : firstLine(e.note || 'nicht erfasst').slice(0, 40), tx + 6, y + rowH / 2 + 3.5);
    }
    // Bars
    const segs = store.segments(d).sort((a, b) => (a.kind === 'nap') - (b.kind === 'nap'));
    for (const sg of segs) {
      if (sg.unknown) {
        const uy = y + (rowH - barH) / 2;
        unknownBand(tx + 2, uy, tw - 4, barH);
        if (rowH >= 15 && barH >= 10) {
          ctx.fillStyle = '#257de0';
          ctx.font = `600 10px ${font}`;
          ctx.textAlign = 'center';
          ctx.fillText(`${Fmt.dur(sg.label)} h · ohne Uhrzeit`, tx + tw / 2, uy + barH / 2 + 3.5);
          ctx.textAlign = 'left';
        }
        continue;
      }
      const x0 = tx + (sg.start / 1440) * tw;
      const w = Math.max(1.5, ((sg.end - sg.start) / 1440) * tw);
      const r = Math.min(4, barH / 2, w / 2);
      const by = y + (rowH - barH) / 2;
      ctx.fillStyle = sg.kind === 'night' ? '#257de0' : '#f47230';
      roundRect(ctx, x0, by, w, barH, [sg.cutBefore ? 0 : r, sg.cutAfter ? 0 : r, sg.cutAfter ? 0 : r, sg.cutBefore ? 0 : r]);
      ctx.fill();
      if (rowH >= 24 && sg.label !== null && w >= 40 && barH >= 14) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 10px ${font}`;
        ctx.textAlign = 'center';
        ctx.fillText(Fmt.dur(sg.label), x0 + w / 2, by + barH / 2 + 3.5);
        ctx.textAlign = 'left';
      }
    }
  });
  return canvas;
}

function openImageExport() {
  if (state.sheetOpen) return;
  const ranges = [[7, '7 T'], [14, '14 T'], [30, '30 T'], [90, '90 T'], [0, 'Alle']];
  let range = 7;
  let blob = null;
  const { sheet, close } = openSheet(`
    <div class="sheet-header">
      <span></span>
      <h2>Diagramm als Bild</h2>
      <button class="link strong" data-act="done">Fertig</button>
    </div>
    <div class="sheet-body">
      <div class="segmented" style="margin-top:16px" id="img-range">
        ${ranges.map(([v, t]) => `<button data-r="${v}">${t}</button>`).join('')}
      </div>
      <div class="img-preview"><img id="img-out" alt="Vorschau des Diagramms"></div>
      <button class="primary-btn" id="img-share" disabled>
        <svg viewBox="0 0 24 24"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>
        Teilen oder sichern
      </button>
      <p class="footnote">Auf dem iPhone: „Bild sichern“ legt es in deine Fotos.</p>
    </div>`);

  const render = () => {
    $$('#img-range button', sheet).forEach((b) => b.classList.toggle('is-active', Number(b.dataset.r) === range));
    const days = range === 0 ? store.displayDays() : Day.range(Day.add(Day.today(), -(range - 1)), Day.today());
    const canvas = drawChartImage(days);
    $('#img-share', sheet).disabled = true;
    canvas.toBlob((b) => {
      blob = b;
      const img = $('#img-out', sheet);
      if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
      const url = URL.createObjectURL(b);
      img.dataset.url = url;
      img.src = url;
      img.style.width = '400px';
      $('#img-share', sheet).disabled = false;
    }, 'image/png');
  };

  sheet.addEventListener('click', (ev) => {
    const r = ev.target.closest('[data-r]');
    if (r) { range = Number(r.dataset.r); render(); return; }
    if (ev.target.closest('[data-act="done"]')) close();
    if (ev.target.closest('#img-share') && blob) {
      shareFile(blob, `Schlaftagebuch_${Day.today()}.png`);
    }
  });
  render();
}

// ---------------------------------------------------------------------------
// Misc

let toastTimer = null;
function toast(text, { action = '', onAction = null } = {}) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('has-action', !!action);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.addEventListener('click', () => { el.classList.remove('show'); if (onAction) onAction(); }, { once: true });
    el.append(b);
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2200);
}

let persistAsked = false;
function requestPersist() {
  if (persistAsked) return;
  persistAsked = true;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

/** Opens today's entry when it is missing; asks again at most every 4 hours after "Später". */
function promptIfNeeded() {
  if (state.sheetOpen || store.get(Day.today())) return;
  const last = prefs.get('lastAutoPrompt', 0);
  if (Date.now() - last < 4 * 3600 * 1000) return;
  prefs.set('lastAutoPrompt', Date.now());
  openEditor(Day.today(), { auto: true });
}

function init() {
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#btn-add').addEventListener('click', () => openEditor(Day.today()));
  $('#btn-add-2').addEventListener('click', () => openEditor(Day.today()));
  $('#btn-image').addEventListener('click', openImageExport);
  $('#banner-open').addEventListener('click', () => openEditor(Day.today()));
  $('#quick-same').addEventListener('click', quickSame);
  $('#quick-now').addEventListener('click', () => openEditor(Day.today(), { wake: nowMinute() }));
  setupChart();
  setupTrend();
  setupTable();
  setupData();
  setupSettings();
  setupSync();
  applyTheme(state.theme);

  store.onChange(() => {
    if (!state.syncing) scheduleSync();
    if (state.tab === 'chart') renderChart(); else if (state.tab === 'table') renderTable();
    else if (state.tab === 'data') renderData(); else renderSettings();
    if (state.tab !== 'chart') state.days = store.displayDays();
  });

  renderChart({ toBottom: true });
  if (store.error) window.alert(store.error);

  // New day while the app stayed open: re-render and maybe prompt
  let lastDay = Day.today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      // Going to the background: send pending changes now
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = 0; runSync(); }
      return;
    }
    const cfg = syncConfig();
    if (cfg && cfg.auto !== false) runSync();
    if (Day.today() !== lastDay) { lastDay = Day.today(); showTab(state.tab); }
    promptIfNeeded();
  });
  setTimeout(promptIfNeeded, 350);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
