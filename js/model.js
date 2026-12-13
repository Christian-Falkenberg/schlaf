// Data model, storage, statistics and CSV/JSON import/export. No DOM code here.

export const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const WEEKDAYS_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September',
  'Oktober', 'November', 'Dezember'];
export const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

const pad = (n, len = 2) => String(n).padStart(len, '0');

/** Days are "yyyy-MM-dd" keys in local time. */
export const Day = {
  key(date) {
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  },
  make(y, m, d) { return `${pad(y, 4)}-${pad(m)}-${pad(d)}`; },
  today() { return Day.key(new Date()); },
  parts(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  },
  /** Noon of that day (avoids daylight-saving edge cases). */
  date(key) {
    const p = Day.parts(key);
    return p ? new Date(p.y, p.m - 1, p.d, 12) : null;
  },
  isValid(key) {
    const d = Day.date(key);
    return !!d && Day.key(d) === key;
  },
  add(key, n) {
    const d = Day.date(key);
    d.setDate(d.getDate() + n);
    return Day.key(d);
  },
  /** Inclusive, ascending. */
  range(from, to) {
    const out = [];
    let cur = from;
    while (cur <= to && out.length < 40000) {
      out.push(cur);
      cur = Day.add(cur, 1);
    }
    return out;
  },
  /** 0 = Monday ... 6 = Sunday */
  weekday(key) { return (Day.date(key).getDay() + 6) % 7; },
  isWeekend(key) { return Day.weekday(key) >= 5; },
  wd(key) { return WEEKDAYS[Day.weekday(key)]; },
  short(key) { const p = Day.parts(key); return `${pad(p.d)}.${pad(p.m)}.`; },
  german(key) { const p = Day.parts(key); return `${pad(p.d)}.${pad(p.m)}.${p.y}`; },
  label(key) { return `${Day.wd(key)} ${Day.short(key)}`; },
  long(key) {
    const p = Day.parts(key);
    return `${WEEKDAYS_LONG[Day.weekday(key)]}, ${p.d}. ${MONTHS[p.m - 1]} ${p.y}`;
  },
  month(key) { return key.slice(0, 7); },
  monthTitle(key) { const [y, m] = key.split('-'); return `${MONTHS[+m - 1]} ${y}`; },
  monthShort(key) { return MONTHS_SHORT[Day.parts(key).m - 1]; },
  /** Monday of the week (key used for week notes). */
  monday(key) { return Day.add(key, -Day.weekday(key)); },
  /** ISO calendar week number. */
  isoWeek(key) {
    const d = Day.date(key);
    d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const jan4 = new Date(d.getFullYear(), 0, 4, 12);
    return 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  },
  dom(key) { return Day.parts(key).d; },
};

export const Fmt = {
  /** Minute of day (may be negative) as "09:05". */
  clock(min) {
    const m = ((Math.round(min) % 1440) + 1440) % 1440;
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  },
  /** "7:05" */
  dur(min) {
    const m = Math.max(0, Math.round(min));
    return `${Math.floor(m / 60)}:${pad(m % 60)}`;
  },
  /** "7 h 05 min", "45 min", "8 h" */
  durLong(min) {
    const m = Math.max(0, Math.round(min));
    if (m < 60) return `${m} min`;
    if (m % 60 === 0) return `${m / 60} h`;
    return `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
  },
  /** "7,25" */
  hoursDec(min) { return (min / 60).toFixed(2).replace('.', ','); },
};

export const uuid = () => (globalThis.crypto && crypto.randomUUID
  ? crypto.randomUUID().toUpperCase()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16).toUpperCase();
  }));

// ---- Entry helpers --------------------------------------------------------

/** kind: 'sleep' (default), 'nosleep' (awake all night), 'none' (not recorded, e.g. sick). */
export const KINDS = ['sleep', 'nosleep', 'none'];
export const napStart = (n) => n.endMinute - n.durationMinutes;
export const napMinutes = (e) => e.naps.reduce((s, n) => s + n.durationMinutes, 0);
export const totalMinutes = (e) => e.durationMinutes + napMinutes(e);
/** Fall-asleep minute; negative = evening before. Only for entries with a known wake time. */
export const sleepStart = (e) => e.wakeMinute - e.durationMinutes;
export const isRecorded = (e) => e.kind !== 'none';
export const hasClock = (e) => e.kind === 'sleep' && e.wakeMinute !== null;

const cleanText = (t) => (typeof t === 'string' ? t.trim().slice(0, 2000) : '');

export function makeEntry(day, wakeMinute, durationMinutes, naps = [], extra = {}) {
  const kind = KINDS.includes(extra.kind) ? extra.kind : 'sleep';
  const sleep = kind === 'sleep';
  const e = {
    day,
    kind,
    wakeMinute: sleep && wakeMinute !== null && wakeMinute !== undefined && Number.isFinite(Number(wakeMinute))
      ? Math.round(Number(wakeMinute)) : null,
    durationMinutes: sleep ? Math.round(Number(durationMinutes)) : 0,
    naps: kind === 'none' ? [] : (naps || []).map((n) => ({
      id: n.id || uuid(),
      endMinute: Math.round(n.endMinute),
      durationMinutes: Math.round(n.durationMinutes),
    })).sort((a, b) => a.endMinute - b.endMinute),
  };
  const note = cleanText(extra.note);
  if (note) e.note = note;
  if (extra.tag) e.tag = String(extra.tag);
  const u = Number(extra.updatedAt);
  if (Number.isFinite(u) && u > 0) e.updatedAt = Math.round(u);
  return e;
}

export function isPlausible(e) {
  if (!e || !Day.isValid(e.day) || !KINDS.includes(e.kind) || !Array.isArray(e.naps)) return false;
  const napsOk = e.naps.every((n) => Number.isInteger(n.endMinute) && n.endMinute >= 0 && n.endMinute <= 1440
    && Number.isInteger(n.durationMinutes) && n.durationMinutes >= 1 && n.durationMinutes <= 1440);
  if (e.kind === 'none') return true;
  if (e.kind === 'nosleep') return napsOk;
  return napsOk
    && (e.wakeMinute === null || (Number.isInteger(e.wakeMinute) && e.wakeMinute >= 0 && e.wakeMinute < 1440))
    && Number.isInteger(e.durationMinutes) && e.durationMinutes >= 1 && e.durationMinutes <= 1440;
}

/** Entry as stored in JSON: defaults left out to keep the backup small. */
function entryJSON(e) {
  const o = { day: e.day };
  if (e.kind !== 'sleep') o.kind = e.kind;
  if (e.kind === 'sleep') { o.wakeMinute = e.wakeMinute; o.durationMinutes = e.durationMinutes; }
  if (e.naps.length) o.naps = e.naps.map((n) => ({ endMinute: n.endMinute, durationMinutes: n.durationMinutes }));
  if (e.note) o.note = e.note;
  if (e.tag) o.tag = e.tag;
  if (e.updatedAt) o.u = e.updatedAt;
  return o;
}

// ---- Categories (colour codes) ---------------------------------------------

export const CATEGORY_COLORS = ['#34c759', '#ffcc00', '#af52de', '#ff6fb5', '#00c7be', '#ff3b30', '#8e8e93',
  '#a2845e', '#5ac8fa', '#ff9500'];

export const DEFAULT_CATEGORIES = [
  { id: 'urlaub', name: 'Urlaub', color: '#34c759' },
  { id: 'reise', name: 'Reise', color: '#af52de' },
  { id: 'krank', name: 'Krank', color: '#8e8e93' },
];

function normCategories(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  return list.filter((c) => c && c.id && !seen.has(c.id) && seen.add(c.id)).map((c) => ({
    id: String(c.id),
    name: cleanText(c.name) || 'Kategorie',
    color: /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color.toLowerCase() : '#8e8e93',
  }));
}

function normWeekNotes(obj) {
  const out = {};
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const t = cleanText(v);
      if (t && Day.isValid(k)) out[Day.monday(k)] = t;
    }
  }
  return out;
}

// ---- Backup (same format as the native app) -------------------------------

/** Version 2: entries + categories + week notes. pretty = indented (for files), compact for storage. */
export function encodeBackup(entries, meta = {}, pretty = true) {
  return JSON.stringify(backupObject(entries, meta), null, pretty ? 1 : 0);
}

function backupObject(entries, { categories = [], weekNotes = {}, deleted = {}, weekNoteTimes = {}, categoriesTime = 0 } = {}) {
  const o = {
    app: 'Schlaftagebuch',
    version: 2,
    exportedAt: new Date().toISOString(),
    categories,
    weekNotes,
    entries: entries.map(entryJSON),
  };
  if (Object.keys(deleted).length) o.deleted = deleted;
  if (Object.keys(weekNoteTimes).length) o.weekNoteTimes = weekNoteTimes;
  if (categoriesTime) o.categoriesTime = categoriesTime;
  return o;
}

/** Same content as a backup, one entry per line and without export time: for the sync file. */
export function encodeSyncFile(entries, meta) {
  const o = backupObject(entries, meta);
  delete o.exportedAt;
  return JSON.stringify(o).replace(/\},\{"day"/g, '},\n{"day"');
}

/** Accepts version 1 and 2 or a bare array; normalizes every entry. */
export function decodeBackup(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.entries) ? data.entries : null);
  if (!list) throw new Error('Kein Schlaftagebuch-Backup.');
  const entries = list.map((e) => makeEntry(e.day, e.wakeMinute, e.durationMinutes,
    Array.isArray(e.naps) ? e.naps : [], { kind: e.kind, note: e.note, tag: e.tag, updatedAt: e.u ?? e.updatedAt }));
  const obj = Array.isArray(data) ? {} : data;
  return {
    entries,
    categories: Array.isArray(data) ? null : normCategories(data.categories),
    weekNotes: Array.isArray(data) ? {} : normWeekNotes(data.weekNotes),
    deleted: normTimes(obj.deleted),
    weekNoteTimes: normTimes(obj.weekNoteTimes),
    categoriesTime: Number(obj.categoriesTime) > 0 ? Number(obj.categoriesTime) : 0,
  };
}

function normTimes(obj) {
  const out = {};
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) if (Day.isValid(k) && Number(v) > 0) out[k] = Number(v);
  }
  return out;
}

/** Same content, the change time aside. */
function sameEntry(a, b) {
  if (!a || !b) return !a && !b;
  const strip = (e) => { const o = entryJSON(e); delete o.u; return JSON.stringify(o); };
  return strip(a) === strip(b);
}

/**
 * Merges two sync states; per day (and per week note) the newer change wins, deleted days included.
 * Ties go to the remote side, so both devices end up with the same data.
 */
export function mergeSync(local, remote) {
  const out = { entries: [], deleted: {}, weekNotes: {}, weekNoteTimes: {}, categories: local.categories, categoriesTime: local.categoriesTime || 0 };
  const side = (data) => {
    const m = new Map();
    for (const e of data.entries) m.set(e.day, { entry: e, t: e.updatedAt || 0 });
    for (const [day, t] of Object.entries(data.deleted || {})) {
      const cur = m.get(day);
      if (!cur || t > cur.t) m.set(day, { entry: null, t });
    }
    return m;
  };
  const L = side(local);
  const R = side(remote);
  let fromRemote = 0;
  for (const day of new Set([...L.keys(), ...R.keys()])) {
    const l = L.get(day);
    const r = R.get(day);
    const win = !r ? l : !l ? r : (r.t >= l.t ? r : l);
    if (win === r && !sameEntry(l && l.entry, r.entry)) fromRemote += 1;
    if (win.entry) out.entries.push(win.entry); else out.deleted[day] = win.t;
  }
  out.entries.sort((a, b) => (a.day < b.day ? -1 : 1));
  const keys = new Set([...Object.keys(local.weekNotes || {}), ...Object.keys(local.weekNoteTimes || {}),
    ...Object.keys(remote.weekNotes || {}), ...Object.keys(remote.weekNoteTimes || {})]);
  for (const k of keys) {
    const has = (d) => (d.weekNotes && d.weekNotes[k]) || (d.weekNoteTimes && d.weekNoteTimes[k]);
    const lt = (local.weekNoteTimes || {})[k] || 0;
    const rt = (remote.weekNoteTimes || {})[k] || 0;
    const src = !has(remote) ? local : !has(local) ? remote : (rt >= lt ? remote : local);
    const text = (src.weekNotes || {})[k];
    if (text) out.weekNotes[k] = text;
    const t = Math.max(lt, rt);
    if (t) out.weekNoteTimes[k] = t;
  }
  if (remote.categories && (remote.categoriesTime || 0) >= (local.categoriesTime || 0)) {
    out.categories = remote.categories;
    out.categoriesTime = remote.categoriesTime || 0;
  }
  return { data: out, fromRemote };
}

// ---- Store ----------------------------------------------------------------

export class Store {
  constructor(storage = globalThis.localStorage, key = 'schlaftagebuch.v1') {
    this.storage = storage;
    this.key = key;
    this.entries = new Map();
    this.categories = DEFAULT_CATEGORIES.map((c) => ({ ...c }));
    this.weekNotes = {};
    this.deleted = {}; // day -> time of deletion (so other devices delete it too)
    this.weekNoteTimes = {};
    this.categoriesTime = 0;
    this.listeners = new Set();
    this.error = null;
    this.sortedCache = null;
    this.load();
  }

  load() {
    let raw = null;
    try {
      raw = this.storage.getItem(this.key);
    } catch (err) {
      this.error = 'Der Speicher des Browsers ist nicht verfügbar. Einträge werden nicht gesichert.';
      return;
    }
    if (!raw) return;
    try {
      const data = decodeBackup(raw);
      for (const e of data.entries) {
        if (isPlausible(e)) this.entries.set(e.day, e);
      }
      if (data.categories) this.categories = data.categories;
      this.weekNotes = data.weekNotes;
      this.deleted = data.deleted;
      this.weekNoteTimes = data.weekNoteTimes;
      this.categoriesTime = data.categoriesTime;
    } catch (err) {
      // Never overwrite unreadable data silently: keep a copy.
      try { this.storage.setItem(`${this.key}.unlesbar.${Date.now()}`, raw); } catch (_) { /* ignore */ }
      this.error = 'Die gespeicherten Daten konnten nicht gelesen werden. Eine Kopie wurde aufbewahrt.';
    }
  }

  persist() {
    this.sortedCache = null;
    try {
      this.storage.setItem(this.key, encodeBackup(this.sorted(), this.meta(), false));
    } catch (err) {
      this.error = `Speichern fehlgeschlagen: ${err.message}`;
    }
    this.listeners.forEach((fn) => fn());
  }

  meta() {
    return { categories: this.categories, weekNotes: this.weekNotes, deleted: this.deleted,
      weekNoteTimes: this.weekNoteTimes, categoriesTime: this.categoriesTime };
  }

  /** Everything the sync compares, as decodeBackup returns it. */
  syncState() {
    return { entries: this.sorted(), ...this.meta() };
  }

  /** Replaces all data with a merged sync state (no new change times). */
  replaceAll(data) {
    this.entries = new Map(data.entries.filter(isPlausible).map((e) => [e.day, e]));
    this.deleted = { ...data.deleted };
    this.weekNotes = { ...data.weekNotes };
    this.weekNoteTimes = { ...data.weekNoteTimes };
    if (data.categories) this.categories = data.categories;
    this.categoriesTime = data.categoriesTime || 0;
    this.persist();
  }

  onChange(fn) { this.listeners.add(fn); }

  get(day) { return this.entries.get(day) || null; }
  get size() { return this.entries.size; }

  /** Ascending by day; cached until the next change. Do not mutate. */
  sorted() {
    if (!this.sortedCache) this.sortedCache = [...this.entries.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    return this.sortedCache;
  }

  firstDay() { const s = this.sorted(); return s.length ? s[0].day : null; }
  lastDay() { const s = this.sorted(); return s.length ? s[s.length - 1].day : null; }

  /** Most recent entry with a wake time before a day (for sensible defaults). */
  latestBefore(day) {
    const s = this.sorted();
    for (let i = s.length - 1; i >= 0; i -= 1) {
      if ((!day || s[i].day < day) && hasClock(s[i])) return s[i];
    }
    return null;
  }

  latestNap() {
    const s = this.sorted();
    for (let i = s.length - 1; i >= 0; i -= 1) if (s[i].naps.length) return s[i].naps[s[i].naps.length - 1];
    return null;
  }

  /** Entries of the last n days up to today. */
  lastDays(n) {
    const today = Day.today();
    const start = Day.add(today, -(Math.max(1, n) - 1));
    return this.sorted().filter((e) => e.day >= start && e.day <= today);
  }

  /** From the first entry (at least one week back) to today. */
  displayDays() {
    const today = Day.today();
    const weekAgo = Day.add(today, -6);
    const first = this.firstDay();
    const last = this.lastDay();
    const start = first && first < weekAgo ? first : weekAgo;
    const end = last && last > today ? last : today;
    return Day.range(start, end);
  }

  category(id) { return id ? this.categories.find((c) => c.id === id) || null : null; }

  weekNote(day) { return this.weekNotes[Day.monday(day)] || ''; }

  setWeekNote(day, text, persist = true) {
    const key = Day.monday(day);
    const t = cleanText(text);
    if (t !== (this.weekNotes[key] || '')) this.weekNoteTimes[key] = Date.now();
    if (t) this.weekNotes[key] = t; else delete this.weekNotes[key];
    if (persist) this.persist();
  }

  /** Saves an entry; when it moved to another day the old day is removed. */
  save(entry, replacing = null) {
    const now = Date.now();
    if (replacing && replacing !== entry.day && this.entries.delete(replacing)) this.deleted[replacing] = now;
    delete this.deleted[entry.day];
    this.entries.set(entry.day, makeEntry(entry.day, entry.wakeMinute, entry.durationMinutes, entry.naps, { ...entry, updatedAt: now }));
    this.persist();
  }

  delete(day) {
    if (this.entries.delete(day)) this.deleted[day] = Date.now();
    this.persist();
  }

  saveCategories(list) {
    const now = Date.now();
    this.categories = normCategories(list) || [];
    this.categoriesTime = now;
    const ids = new Set(this.categories.map((c) => c.id));
    for (const e of this.entries.values()) if (e.tag && !ids.has(e.tag)) { delete e.tag; e.updatedAt = now; }
    this.persist();
  }

  /** overwrite = false keeps days that already exist. Categories and week notes are merged. */
  merge(data, { overwrite = true } = {}) {
    let added = 0;
    let replaced = 0;
    const now = Date.now(); // an import counts as a change, so it reaches other devices
    for (const e of data.entries) {
      if (this.entries.has(e.day)) {
        if (!overwrite) continue;
        replaced += 1;
      } else added += 1;
      this.entries.set(e.day, { ...e, updatedAt: now });
      delete this.deleted[e.day];
    }
    const catsBefore = JSON.stringify(this.categories);
    for (const c of data.categories || []) {
      const old = this.categories.find((x) => x.id === c.id);
      // Keep the user's own name and colour unless the import may overwrite
      if (!old) this.categories.push(c); else if (overwrite) Object.assign(old, c);
    }
    if (JSON.stringify(this.categories) !== catsBefore) this.categoriesTime = now;
    for (const [k, v] of Object.entries(data.weekNotes || {})) {
      if ((overwrite || !this.weekNotes[k]) && this.weekNotes[k] !== v) { this.weekNotes[k] = v; this.weekNoteTimes[k] = now; }
    }
    this.persist();
    return { added, replaced };
  }

  /** All sleep inside one calendar day (0–1440), incl. the next day's parts before midnight. */
  segments(day) {
    const out = [];
    const e = this.entries.get(day);
    if (e) {
      if (e.kind === 'sleep' && e.wakeMinute === null) {
        // Only the duration is known: drawn from 0 with its own style
        out.push({ start: 0, end: Math.min(1440, e.durationMinutes), kind: 'night', unknown: true, owner: day,
          cutBefore: false, cutAfter: false, label: e.durationMinutes });
      } else if (e.kind === 'sleep') {
        const start = sleepStart(e);
        out.push({
          start: Math.max(0, start), end: e.wakeMinute, kind: 'night', owner: day,
          cutBefore: start < 0, cutAfter: false, label: e.durationMinutes,
        });
      }
      for (const n of e.naps) {
        out.push({
          start: Math.max(0, napStart(n)), end: Math.min(1440, n.endMinute), kind: 'nap', owner: day,
          cutBefore: napStart(n) < 0, cutAfter: false, label: n.durationMinutes,
        });
      }
    }
    const next = this.entries.get(Day.add(day, 1));
    if (next && hasClock(next) && sleepStart(next) < 0) {
      out.push({
        start: Math.max(0, 1440 + sleepStart(next)), end: 1440, kind: 'night', owner: next.day,
        cutBefore: false, cutAfter: true, label: null,
      });
    }
    if (next) {
      for (const n of next.naps) {
        if (napStart(n) < 0) {
          out.push({ start: Math.max(0, 1440 + napStart(n)), end: Math.min(1440, 1440 + n.endMinute), kind: 'nap',
            owner: next.day, cutBefore: false, cutAfter: true, label: null });
        }
      }
    }
    return out.filter((s) => s.end > s.start);
  }
}

// ---- Statistics -------------------------------------------------------------

const avg = (values) => (values.length
  ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null);

/** Days marked "nicht erfasst" are left out; "kein Schlaf" counts as 0 h. */
export function stats(all) {
  const entries = all.filter(isRecorded);
  const timed = entries.filter(hasClock);
  const naps = entries.flatMap((e) => e.naps);
  return {
    count: entries.length,
    avgNight: avg(entries.map((e) => e.durationMinutes)),
    avgTotal: avg(entries.map(totalMinutes)),
    avgWake: avg(timed.map((e) => e.wakeMinute)),
    avgStart: avg(timed.map(sleepStart)),
    napCount: naps.length,
    napDays: entries.filter((e) => e.naps.length).length,
    avgNap: avg(naps.map((n) => n.durationMinutes)),
    noSleep: entries.filter((e) => e.kind === 'nosleep').length,
  };
}

/**
 * Rolling mean over a fixed number of calendar days. values: one number or null per day.
 * Returns null where the window holds fewer than minCount values.
 */
export function rollingAverage(values, window, minCount = 1) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (values[i] !== null) { sum += values[i]; count += 1; }
    const drop = i - window;
    if (drop >= 0 && values[drop] !== null) { sum -= values[drop]; count -= 1; }
    if (count >= minCount) out[i] = sum / count;
  }
  return out;
}

const RHYTHM_LABELS = [[30, 'sehr regelmäßig'], [60, 'regelmäßig'], [90, 'wechselhaft'], [Infinity, 'unregelmäßig']];

/**
 * How regular the wake time is: typical deviation from the average wake time (minutes)
 * and how much later the weekend starts. Needs at least 3 days with a wake time.
 */
export function rhythm(entries) {
  const timed = entries.filter((e) => isRecorded(e) && hasClock(e));
  if (timed.length < 3) return null;
  // Circular mean, so 23:50 and 00:10 average to midnight
  const angle = (m) => (m / 1440) * 2 * Math.PI;
  const sx = timed.reduce((s, e) => s + Math.cos(angle(e.wakeMinute)), 0);
  const sy = timed.reduce((s, e) => s + Math.sin(angle(e.wakeMinute)), 0);
  const mean = ((Math.atan2(sy, sx) / (2 * Math.PI)) * 1440 + 1440) % 1440;
  const diff = (e) => ((((e.wakeMinute - mean) % 1440) + 2160) % 1440) - 720;
  const spread = Math.round(Math.sqrt(timed.reduce((s, e) => s + diff(e) ** 2, 0) / timed.length));
  const weekend = timed.filter((e) => Day.isWeekend(e.day));
  const workdays = timed.filter((e) => !Day.isWeekend(e.day));
  const meanDiff = (list) => list.reduce((s, e) => s + diff(e), 0) / list.length;
  const weekendShift = weekend.length >= 2 && workdays.length >= 2
    ? Math.round(meanDiff(weekend) - meanDiff(workdays)) : null;
  return { spread, weekendShift, count: timed.length, label: RHYTHM_LABELS.find(([max]) => spread <= max)[1] };
}

export function statsByWeekday(entries) {
  const groups = [[], [], [], [], [], [], []];
  for (const e of entries) groups[Day.weekday(e.day)].push(e);
  return groups.map(stats);
}

// ---- CSV --------------------------------------------------------------------

export const CSV_HEADER = ['Datum', 'Wochentag', 'Eingeschlafen', 'Aufgewacht', 'Schlaf (h)', 'Schlaf (min)',
  'Naps', 'Nap (min)', 'Gesamt (h)', 'Art', 'Kategorie', 'Notiz', 'Wochennotiz'];

const KIND_LABEL = { sleep: '', nosleep: 'kein Schlaf', none: 'nicht erfasst' };

const csvEscape = (f) => (/[;"\n\r]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f);
const csvJoin = (lines) => `\ufeff${lines.join('\r\n')}\r\n`;

/** Excel-friendly: semicolon, decimal comma, UTF-8 with BOM. */
export function exportDaysCSV(entries, { categories = [], weekNotes = {} } = {}) {
  const lines = [CSV_HEADER.join(';')];
  const catName = (id) => (categories.find((c) => c.id === id) || {}).name || '';
  const weeksDone = new Set();
  for (const e of entries) {
    const naps = e.naps.map((n) => `${Fmt.clock(napStart(n))}-${Fmt.clock(n.endMinute)}`).join(', ');
    const week = Day.monday(e.day);
    const wn = !weeksDone.has(week) ? weekNotes[week] || '' : '';
    weeksDone.add(week);
    const rec = isRecorded(e);
    lines.push([
      Day.german(e.day), Day.wd(e.day), hasClock(e) ? Fmt.clock(sleepStart(e)) : '', hasClock(e) ? Fmt.clock(e.wakeMinute) : '',
      rec ? Fmt.hoursDec(e.durationMinutes) : '', rec ? String(e.durationMinutes) : '', naps, String(napMinutes(e)),
      rec ? Fmt.hoursDec(totalMinutes(e)) : '', KIND_LABEL[e.kind], catName(e.tag), e.note || '', wn,
    ].map(csvEscape).join(';'));
  }
  return csvJoin(lines);
}

export function exportNapsCSV(entries) {
  const lines = ['Datum;Wochentag;Von;Bis;Dauer (min);Dauer (h)'];
  for (const e of entries) {
    for (const n of e.naps) {
      lines.push([Day.german(e.day), Day.wd(e.day), Fmt.clock(napStart(n)), Fmt.clock(n.endMinute),
        String(n.durationMinutes), Fmt.hoursDec(n.durationMinutes)].map(csvEscape).join(';'));
    }
  }
  return csvJoin(lines);
}

/** RFC-4180 style rows with quotes. */
export function parseRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** "13.12.2026", "13.12.26", "2026-12-13", optionally followed by a time. */
export function parseDate(raw) {
  const token = String(raw).trim().split(' ')[0];
  let key = null;
  if (token.includes('.')) {
    const p = token.split('.').filter(Boolean).map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) key = Day.make(p[2] < 100 ? 2000 + p[2] : p[2], p[1], p[0]);
  } else if (token.includes('-')) {
    const p = token.split('-').map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) key = Day.make(p[0], p[1], p[2]);
  }
  return key && Day.isValid(key) ? key : null;
}

/** "9:00", "09:00:00", "9" or an Excel day fraction like "0,375". Returns minute of day. */
export function parseClock(raw) {
  const s = String(raw).trim().replace(',', '.');
  if (!s) return null;
  if (s.includes(':')) {
    const p = s.split(':').map(Number);
    if (p.length < 2 || !Number.isInteger(p[0]) || !Number.isInteger(p[1]) || p[0] < 0 || p[0] > 24 || p[1] < 0 || p[1] > 59) return null;
    return (p[0] * 60 + p[1]) % 1440;
  }
  const d = Number(s);
  if (!Number.isFinite(d) || d < 0) return null;
  if (d < 1 && s.includes('.')) return Math.round(d * 1440) % 1440;
  if (d > 24) return null;
  return Math.round(d * 60) % 1440;
}

/** "7,5" hours, "7:30" or "7.5 h". Returns minutes. */
export function parseDuration(raw) {
  const s = String(raw).trim().replace(',', '.').replace(/h$/i, '').trim();
  if (!s) return null;
  if (s.includes(':')) {
    const p = s.split(':').map(Number);
    return p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p[0] * 60 + p[1] : null;
  }
  const d = Number(s);
  return Number.isFinite(d) ? Math.round(d * 60) : null;
}

/** "15:30-17:00, 12:00-12:20" */
export function parseNaps(raw) {
  return String(raw || '').split(/[,|/]/).map((part) => {
    const range = part.replace('–', '-').split('-');
    if (range.length !== 2) return null;
    const start = parseClock(range[0]);
    const end = parseClock(range[1]);
    if (start === null || end === null) return null;
    const dur = (((end - start) % 1440) + 1440) % 1440;
    return dur > 0 ? { endMinute: end === 0 ? 1440 : end, durationMinutes: dur } : null;
  }).filter(Boolean);
}

/** Reads the own CSV export and simple Excel tables. Unknown category names become new categories. */
export function parseCSV(rawText, knownCategories = []) {
  const text = String(rawText).replace(/^\ufeff/, '');
  const firstLine = text.split(/\r?\n/)[0] || '';
  if (!firstLine.trim()) throw new Error('Die Datei ist leer.');
  const count = (ch) => firstLine.split(ch).length - 1;
  const delimiter = [';', ',', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ';');
  const rows = parseRows(text, delimiter);
  const names = rows[0].map((n) => n.trim().toLowerCase());
  const col = (options) => {
    const i = names.findIndex((n) => options.includes(n));
    return i >= 0 ? i : null;
  };
  const iDate = col(['datum', 'date', 'tag']);
  const iWake = col(['aufgewacht', 'aufgewacht um', 'aufwachen', 'wach', 'wake']);
  const iMin = col(['schlaf (min)', 'schlaf min', 'dauer (min)', 'minuten']);
  const iHours = col(['schlaf (h)', 'schlaf', 'geschlafen', 'stunden', 'schlaf (std)', 'dauer (h)', 'dauer']);
  const iStart = col(['eingeschlafen', 'eingeschlafen um']);
  const iNaps = col(['naps', 'nap-zeiten', 'nap zeiten']);
  const iKind = col(['art', 'status']);
  const iCat = col(['kategorie', 'category']);
  const iNote = col(['notiz', 'anmerkung', 'note']);
  const iWeek = col(['wochennotiz']);
  if (iDate === null || (iMin === null && iHours === null && iStart === null)) {
    throw new Error('Spalten fehlen. Nötig sind „Datum“ und „Schlaf (h)“ oder „Schlaf (min)“, am besten auch „Aufgewacht“.');
  }

  const categories = [];
  const catId = (name) => {
    const n = name.trim();
    if (!n) return null;
    const hit = [...knownCategories, ...categories].find((c) => c.name.toLowerCase() === n.toLowerCase());
    if (hit) return hit.id;
    const c = { id: `k${Date.now().toString(36)}${categories.length}`, name: n,
      color: CATEGORY_COLORS[(knownCategories.length + categories.length) % CATEGORY_COLORS.length] };
    categories.push(c);
    return c.id;
  };
  const entries = [];
  const weekNotes = {};
  let skipped = 0;
  for (const row of rows.slice(1)) {
    if (row.every((f) => !f.trim())) continue;
    const v = (i) => (i !== null && i < row.length ? row[i].trim() : '');
    const day = parseDate(v(iDate));
    if (!day) { skipped += 1; continue; }
    const kindRaw = v(iKind).toLowerCase();
    let kind = /kein|no ?sleep/.test(kindRaw) ? 'nosleep' : (/nicht|none/.test(kindRaw) ? 'none' : 'sleep');
    const wake = parseClock(v(iWake));
    let dur = null;
    if (/^\d+$/.test(v(iMin))) dur = Number(v(iMin));
    if (dur === null) dur = parseDuration(v(iHours));
    if (dur === null && wake !== null) {
      const s0 = parseClock(v(iStart));
      if (s0 !== null) dur = (((wake - s0) % 1440) + 1440) % 1440;
    }
    if (kind === 'sleep' && dur === 0) kind = 'nosleep';
    if (kind === 'sleep' && dur === null) { skipped += 1; continue; }
    if (v(iWeek)) weekNotes[Day.monday(day)] = v(iWeek);
    const entry = makeEntry(day, wake, dur, parseNaps(v(iNaps)), { kind, note: v(iNote), tag: catId(v(iCat)) });
    if (isPlausible(entry)) entries.push(entry); else skipped += 1;
  }
  if (!entries.length) throw new Error('In der Datei wurden keine gültigen Tage gefunden.');
  return { entries, skipped, categories, weekNotes };
}
