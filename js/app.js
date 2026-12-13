// UI: chart, editor, table, data tab, image export.
import {
  Day, Fmt, Store, stats, statsByWeekday, makeEntry, napStart, napMinutes, totalMinutes, sleepStart,
  encodeBackup, decodeBackup, isPlausible, exportDaysCSV, exportNapsCSV, parseCSV, WEEKDAYS_LONG, uuid,
} from './model.js';

const APP_VERSION = '1.0';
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
    const left = (s.start / 1440) * 100;
    const width = ((s.end - s.start) / 1440) * 100;
    const c = ['bar', s.kind];
    if (s.cutBefore) c.push('cb');
    if (s.cutAfter) c.push('ca');
    const label = s.label !== null && (s.end - s.start) >= minLabel ? `<span>${Fmt.dur(s.label)}</span>` : '';
    return `<div class="${c.join(' ')}" data-owner="${s.owner}" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%">${label}</div>`;
  }).join('');
  const sub = e ? `<span class="sub">${Fmt.dur(totalMinutes(e))} h${e.naps.length ? ' <i>●</i>' : ''}</span>` : '';
  const mon = Day.dom(day) === 1 ? `<span class="mon">${Day.monthShort(day)} ${day.slice(2, 4)}</span>` : '';
  const hint = !e && day <= today ? '<span class="add-hint">+ eintragen</span>' : '';
  return `<div class="${cls.join(' ')}" data-day="${day}">`
    + `<div class="lbl"><span class="full"><b>${Day.wd(day)}</b> ${Day.short(day)}</span>${sub}`
    + `<span class="short">${Day.short(day)}</span>${mon}</div>`
    + `<div class="track">${bars}${hint}</div></div>`;
}

function renderChart({ toBottom = false } = {}) {
  const scroll = $('#chart-scroll');
  const chart = $('#chart');
  const today = Day.today();
  const prevScroll = scroll.scrollTop;
  const prevHeight = chart.scrollHeight;
  state.days = store.displayDays();
  const minLabel = Math.ceil((40 / trackWidth()) * 1440);
  chart.innerHTML = state.days.map((d) => rowHTML(d, today, minLabel)).join('');
  $('#today-banner').hidden = !!store.get(today);
  applyZoom({ anchorY: null });
  scroll.scrollTop = toBottom || prevHeight === 0 ? scroll.scrollHeight : prevScroll;
  renderTiles();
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
      s.avgStart !== null ? `Schlaf ab ${Fmt.clock(s.avgStart)}` : period);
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
  $('#zoom-hint').textContent = isTouch ? 'Mit zwei Fingern zoomen' : 'Zoomen: Trackpad-Pinch';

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
    opts.unshift(`<option value="${n.durationMinutes}" selected>${n.durationMinutes} min</option>`);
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

function openEditor(day, { auto = false } = {}) {
  if (state.sheetOpen) return;
  const today = Day.today();
  if (day > today) return;

  const existing = store.get(day);
  const defaults = store.latestBefore(day) || store.latestBefore(null);
  const f = {
    day,
    sourceDay: existing ? day : null, // entry the editor was opened with
    loadedDay: existing ? day : null, // stored entry the form currently shows
    wake: existing ? existing.wakeMinute : (defaults ? defaults.wakeMinute : 7 * 60),
    dur: existing ? existing.durationMinutes : (defaults ? defaults.durationMinutes : 7 * 60),
    naps: existing ? existing.naps.map((n) => ({ ...n })) : [],
  };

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
      <h3 class="group-title">Aufgewacht um</h3>
      <div class="group"><div class="wheels" id="ed-wake"></div></div>
      <h3 class="group-title">Geschlafen</h3>
      <div class="group"><div class="wheels" id="ed-dur"></div></div>
      <p class="footnote" id="ed-asleep"></p>
      <h3 class="group-title">Naps (optional)</h3>
      <div class="group" id="ed-naps"></div>
      <h3 class="group-title">Summe</h3>
      <div class="group summary" id="ed-sum"></div>
      <button class="danger-btn" data-act="delete" id="ed-delete">Eintrag löschen</button>
    </div>`);

  const dateInput = $('#ed-date', sheet);
  const wakeWheels = makeTimeWheels($('#ed-wake', sheet), f.wake, { mode: 'clock', onChange: (v) => { f.wake = v; refresh(); } });
  const durWheels = makeTimeWheels($('#ed-dur', sheet), f.dur, { mode: 'duration', onChange: (v) => { f.dur = v; refresh(); } });

  function renderNaps() {
    $('#ed-naps', sheet).innerHTML = f.naps.map(napRowHTML).join('')
      + `<button class="cell-btn" data-act="add-nap"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>${f.naps.length ? 'Weiteren Nap hinzufügen' : 'Nap hinzufügen'}</button>`;
  }

  function refresh() {
    $('#ed-title', sheet).textContent = f.loadedDay ? 'Eintrag bearbeiten' : 'Neuer Eintrag';
    $('#ed-long', sheet).textContent = Day.long(f.day);
    const start = f.wake - f.dur;
    $('#ed-asleep', sheet).textContent = `Eingeschlafen ca. ${Fmt.clock(start)} Uhr${start < 0 ? ' am Vorabend' : ''}`;
    const napSum = f.naps.reduce((s, n) => s + n.durationMinutes, 0);
    $('#ed-sum', sheet).innerHTML = `<div class="cell"><span>Nachtschlaf</span><span class="v">${Fmt.durLong(f.dur)}</span></div>`
      + (f.naps.length ? `<div class="cell"><span>${f.naps.length === 1 ? 'Nap' : `${f.naps.length} Naps`}</span><span class="v">${Fmt.durLong(napSum)}</span></div>` : '')
      + `<div class="cell strong"><span>Gesamt</span><span class="v">${Fmt.durLong(f.dur + napSum)}</span></div>`;
    $('#ed-delete', sheet).hidden = !f.loadedDay;
    $('[data-act="save"]', sheet).disabled = f.dur <= 0;
    $$('.chip', sheet).forEach((c) => c.classList.toggle('is-active', Day.add(today, Number(c.dataset.quick)) === f.day));
    // Nap headers
    for (const n of f.naps) {
      const row = $(`.nap[data-id="${n.id}"]`, sheet);
      if (row) {
        $('b', row).textContent = `${Fmt.clock(napStart(n))} – ${Fmt.clock(n.endMinute)}`;
        $('.len', row).textContent = Fmt.durLong(n.durationMinutes);
      }
    }
  }

  function setDay(newDay) {
    if (!newDay || !Day.isValid(newDay) || newDay > today) { dateInput.value = f.day; return; }
    f.day = newDay;
    dateInput.value = newDay;
    const hint = $('#ed-hint', sheet);
    if (newDay === f.loadedDay) {
      hint.hidden = true;
    } else if (store.get(newDay)) {
      const e = store.get(newDay);
      f.loadedDay = newDay;
      f.wake = e.wakeMinute;
      f.dur = e.durationMinutes;
      f.naps = e.naps.map((n) => ({ ...n }));
      wakeWheels.sync(f.wake);
      durWheels.sync(f.dur);
      renderNaps();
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

  sheet.addEventListener('click', (ev) => {
    const quick = ev.target.closest('[data-quick]');
    if (quick) { setDay(Day.add(today, Number(quick.dataset.quick))); return; }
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
      if (f.dur <= 0) return;
      store.save(makeEntry(f.day, f.wake % 1440, f.dur, f.naps), f.loadedDay);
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
  refresh();
  // Wheels need layout before they can scroll to the value
  requestAnimationFrame(() => requestAnimationFrame(() => { wakeWheels.layout(); durWheels.layout(); }));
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
  let html = '<div class="t-head t-grid"><span>Tag</span><span>Schlaf</span><span class="r">Nacht</span><span class="r">Nap</span><span class="r">Gesamt</span></div>';
  let month = null;
  for (const d of days) {
    if (Day.month(d) !== month) {
      month = Day.month(d);
      const ms = stats(store.sorted().filter((e) => Day.month(e.day) === month));
      html += `<div class="t-month"><strong>${Day.monthTitle(month)}</strong>${ms.count ? `<span>Ø ${Fmt.dur(ms.avgNight)} h Nacht · Ø ${Fmt.dur(ms.avgTotal)} h gesamt</span>` : ''}</div>`;
    }
    const e = store.get(d);
    const cls = ['t-row', 't-grid'];
    if (Day.isWeekend(d)) cls.push('weekend');
    if (d === today) cls.push('today');
    const dayCell = `<span class="d"><b>${Day.wd(d)}</b>${Day.short(d)}</span>`;
    if (e) {
      const nap = e.naps.length
        ? `${Fmt.dur(napMinutes(e))}${e.naps.length > 1 ? `<sup>×${e.naps.length}</sup>` : ''}`
        : '<span class="muted">–</span>';
      html += `<button class="${cls.join(' ')}" data-day="${d}">${dayCell}`
        + `<span class="sec">${Fmt.clock(sleepStart(e))}–${Fmt.clock(e.wakeMinute)}</span>`
        + `<span class="r">${Fmt.dur(e.durationMinutes)}</span><span class="r">${nap}</span>`
        + `<span class="r tot">${Fmt.dur(totalMinutes(e))}</span></button>`;
    } else {
      html += `<button class="${cls.join(' ')}" data-day="${d}">${dayCell}`
        + `<span class="span2">${d === today ? 'heute noch offen' : 'kein Eintrag'}</span><span class="plus">+</span></button>`;
    }
  }
  if (!store.size) {
    html += '<div class="empty" style="position:static;padding:60px 40px"><strong>Noch keine Einträge</strong><span>Tippe auf einen Tag, um ihn einzutragen.</span></div>';
  }
  $('#table').innerHTML = html;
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
    <p class="footnote">Durchschnittswerte. Auf = Aufwachzeit, Naps = Anzahl Naps, n = eingetragene Tage.</p>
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
    const row = ev.target.closest('.t-row');
    if (row) { openEditor(row.dataset.day); return; }
    const p = ev.target.closest('[data-p]');
    if (p) { state.wdPeriod = Number(p.dataset.p); renderWeekdayTable(); }
  });
}

// ---------------------------------------------------------------------------
// Daten: export / import

function renderData() {
  const first = store.firstDay();
  const naps = store.sorted().reduce((s, e) => s + e.naps.length, 0);
  $('#overview').innerHTML = `<div class="cell"><span>Eingetragene Tage</span><span class="v">${store.size}</span></div>`
    + (first ? `<div class="cell"><span>Seit</span><span class="v">${Day.german(first)}</span></div>` : '')
    + `<div class="cell"><span>Naps</span><span class="v">${naps}</span></div>`;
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
  if (kind === 'days') shareFile(new Blob([exportDaysCSV(entries)], { type: 'text/csv' }), `Schlaftagebuch_${stamp}.csv`);
  if (kind === 'naps') shareFile(new Blob([exportNapsCSV(entries)], { type: 'text/csv' }), `Schlaftagebuch_Naps_${stamp}.csv`);
  if (kind === 'json') shareFile(new Blob([encodeBackup(entries)], { type: 'application/json' }), `Schlaftagebuch_Backup_${stamp}.json`);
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
  try {
    const text = await decodeFileText(file);
    const trimmed = text.replace(/^﻿/, '').trim();
    let entries;
    let skipped = 0;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const all = decodeBackup(trimmed);
      entries = all.filter(isPlausible);
      skipped = all.length - entries.length;
    } else {
      ({ entries, skipped } = parseCSV(text));
    }
    if (!entries.length) throw new Error('Keine gültigen Tage gefunden.');
    const existing = entries.filter((e) => store.get(e.day)).length;
    let msg = `„${file.name}“ importieren?\n\n${entries.length} Tage gefunden: ${entries.length - existing} neu, ${existing} überschreiben.`;
    if (skipped) msg += `\n${skipped} Zeilen waren unlesbar und werden übersprungen.`;
    if (!window.confirm(msg)) return;
    const r = store.merge(entries);
    requestPersist();
    window.alert(`Import fertig: ${r.added} neue Tage, ${r.replaced} aktualisiert.`);
  } catch (err) {
    window.alert(`Import nicht möglich: ${err.message}`);
  }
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

function drawChartImage(days) {
  const W = 400;
  const P = 20;
  const LW = 70;
  const GAP = 6;
  const font = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif';
  const rowH = clamp(1800 / Math.max(days.length, 1), 1.2, 30);
  const headerH = 168;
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

  const entries = days.map((d) => store.get(d)).filter(Boolean);
  const s = stats(entries);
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
  const legend = [['#257de0', 'Nachtschlaf'], ['#f47230', 'Nap']];
  let lx = P;
  ctx.font = `400 11px ${font}`;
  for (const [c, t] of legend) {
    ctx.fillStyle = c;
    roundRect(ctx, lx, P + 98, 14, 8, [3, 3, 3, 3]);
    ctx.fill();
    ctx.fillStyle = gray;
    ctx.fillText(t, lx + 19, P + 106);
    lx += 19 + ctx.measureText(t).width + 16;
  }

  // Axis
  const tx = P + LW + GAP;
  const tw = W - P - tx;
  ctx.fillStyle = gray;
  ctx.font = `400 10.5px ${font}`;
  ctx.textAlign = 'center';
  [0, 6, 12, 18, 24].forEach((h) => ctx.fillText(String(h), tx + (h / 24) * tw, P + 134));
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
    // Bars
    const segs = store.segments(d).sort((a, b) => (a.kind === 'nap') - (b.kind === 'nap'));
    for (const sg of segs) {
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
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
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
  $('#today-banner').addEventListener('click', () => openEditor(Day.today()));
  setupChart();
  setupTable();
  setupData();

  store.onChange(() => {
    if (state.tab === 'chart') renderChart(); else if (state.tab === 'table') renderTable(); else renderData();
    if (state.tab !== 'chart') state.days = store.displayDays();
  });

  renderChart({ toBottom: true });
  if (store.error) window.alert(store.error);

  // New day while the app stayed open: re-render and maybe prompt
  let lastDay = Day.today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Day.today() !== lastDay) { lastDay = Day.today(); showTab(state.tab); }
    promptIfNeeded();
  });
  setTimeout(promptIfNeeded, 350);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
