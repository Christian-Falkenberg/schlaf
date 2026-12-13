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

export const napStart = (n) => n.endMinute - n.durationMinutes;
export const napMinutes = (e) => e.naps.reduce((s, n) => s + n.durationMinutes, 0);
export const totalMinutes = (e) => e.durationMinutes + napMinutes(e);
/** Fall-asleep minute; negative = evening before. */
export const sleepStart = (e) => e.wakeMinute - e.durationMinutes;

export function makeEntry(day, wakeMinute, durationMinutes, naps = []) {
  return {
    day,
    wakeMinute: Math.round(wakeMinute),
    durationMinutes: Math.round(durationMinutes),
    naps: naps.map((n) => ({
      id: n.id || uuid(),
      endMinute: Math.round(n.endMinute),
      durationMinutes: Math.round(n.durationMinutes),
    })).sort((a, b) => a.endMinute - b.endMinute),
  };
}

export function isPlausible(e) {
  return !!e && Day.isValid(e.day)
    && Number.isInteger(e.wakeMinute) && e.wakeMinute >= 0 && e.wakeMinute < 1440
    && Number.isInteger(e.durationMinutes) && e.durationMinutes >= 1 && e.durationMinutes <= 1440
    && Array.isArray(e.naps)
    && e.naps.every((n) => Number.isInteger(n.endMinute) && n.endMinute >= 0 && n.endMinute <= 1440
      && Number.isInteger(n.durationMinutes) && n.durationMinutes >= 1 && n.durationMinutes <= 720);
}

// ---- Backup (same format as the native app) -------------------------------

export function encodeBackup(entries) {
  return JSON.stringify({
    app: 'Schlaftagebuch', version: 1, exportedAt: new Date().toISOString(), entries,
  }, null, 2);
}

/** Accepts the backup object or a bare array; normalizes every entry. */
export function decodeBackup(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.entries) ? data.entries : null);
  if (!list) throw new Error('Kein Schlaftagebuch-Backup.');
  return list.map((e) => makeEntry(e.day, e.wakeMinute, e.durationMinutes, Array.isArray(e.naps) ? e.naps : []));
}

// ---- Store ----------------------------------------------------------------

export class Store {
  constructor(storage = globalThis.localStorage, key = 'schlaftagebuch.v1') {
    this.storage = storage;
    this.key = key;
    this.entries = new Map();
    this.listeners = new Set();
    this.error = null;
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
      for (const e of decodeBackup(raw)) {
        if (isPlausible(e)) this.entries.set(e.day, e);
      }
    } catch (err) {
      // Never overwrite unreadable data silently: keep a copy.
      try { this.storage.setItem(`${this.key}.unlesbar.${Date.now()}`, raw); } catch (_) { /* ignore */ }
      this.error = 'Die gespeicherten Daten konnten nicht gelesen werden. Eine Kopie wurde aufbewahrt.';
    }
  }

  persist() {
    try {
      this.storage.setItem(this.key, encodeBackup(this.sorted()));
    } catch (err) {
      this.error = `Speichern fehlgeschlagen: ${err.message}`;
    }
    this.listeners.forEach((fn) => fn());
  }

  onChange(fn) { this.listeners.add(fn); }

  get(day) { return this.entries.get(day) || null; }
  get size() { return this.entries.size; }

  sorted() { return [...this.entries.values()].sort((a, b) => (a.day < b.day ? -1 : 1)); }

  firstDay() { let m = null; for (const k of this.entries.keys()) if (!m || k < m) m = k; return m; }
  lastDay() { let m = null; for (const k of this.entries.keys()) if (!m || k > m) m = k; return m; }

  /** Most recent entry before a day (for sensible defaults). */
  latestBefore(day) {
    let best = null;
    for (const e of this.entries.values()) {
      if ((!day || e.day < day) && (!best || e.day > best.day)) best = e;
    }
    return best;
  }

  latestNap() {
    const withNaps = this.sorted().filter((e) => e.naps.length);
    const last = withNaps[withNaps.length - 1];
    return last ? last.naps[last.naps.length - 1] : null;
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

  /** Saves an entry; when it moved to another day the old day is removed. */
  save(entry, replacing = null) {
    if (replacing && replacing !== entry.day) this.entries.delete(replacing);
    this.entries.set(entry.day, makeEntry(entry.day, entry.wakeMinute, entry.durationMinutes, entry.naps));
    this.persist();
  }

  delete(day) {
    this.entries.delete(day);
    this.persist();
  }

  /** Days that already exist are overwritten. */
  merge(list) {
    let added = 0;
    let replaced = 0;
    for (const e of list) {
      if (this.entries.has(e.day)) replaced += 1; else added += 1;
      this.entries.set(e.day, e);
    }
    this.persist();
    return { added, replaced };
  }

  /** All sleep inside one calendar day (0–1440), incl. the next night's part before midnight. */
  segments(day) {
    const out = [];
    const e = this.entries.get(day);
    if (e) {
      const start = sleepStart(e);
      out.push({
        start: Math.max(0, start), end: e.wakeMinute, kind: 'night', owner: day,
        cutBefore: start < 0, cutAfter: false, label: e.durationMinutes,
      });
      for (const n of e.naps) {
        out.push({
          start: Math.max(0, napStart(n)), end: Math.min(1440, n.endMinute), kind: 'nap', owner: day,
          cutBefore: false, cutAfter: false, label: n.durationMinutes,
        });
      }
    }
    const next = this.entries.get(Day.add(day, 1));
    if (next && sleepStart(next) < 0) {
      out.push({
        start: Math.max(0, 1440 + sleepStart(next)), end: 1440, kind: 'night', owner: next.day,
        cutBefore: false, cutAfter: true, label: null,
      });
    }
    return out.filter((s) => s.end > s.start);
  }
}

// ---- Statistics -------------------------------------------------------------

const avg = (values) => (values.length
  ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : null);

export function stats(entries) {
  const naps = entries.flatMap((e) => e.naps);
  return {
    count: entries.length,
    avgNight: avg(entries.map((e) => e.durationMinutes)),
    avgTotal: avg(entries.map(totalMinutes)),
    avgWake: avg(entries.map((e) => e.wakeMinute)),
    avgStart: avg(entries.map(sleepStart)),
    napCount: naps.length,
    napDays: entries.filter((e) => e.naps.length).length,
    avgNap: avg(naps.map((n) => n.durationMinutes)),
  };
}

export function statsByWeekday(entries) {
  return [0, 1, 2, 3, 4, 5, 6].map((wd) => stats(entries.filter((e) => Day.weekday(e.day) === wd)));
}

// ---- CSV --------------------------------------------------------------------

export const CSV_HEADER = ['Datum', 'Wochentag', 'Eingeschlafen', 'Aufgewacht', 'Schlaf (h)', 'Schlaf (min)',
  'Naps', 'Nap (min)', 'Gesamt (h)'];

const csvEscape = (f) => (/[;"\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f);
const csvJoin = (lines) => `﻿${lines.join('\r\n')}\r\n`;

/** Excel-friendly: semicolon, decimal comma, UTF-8 with BOM. */
export function exportDaysCSV(entries) {
  const lines = [CSV_HEADER.join(';')];
  for (const e of entries) {
    const naps = e.naps.map((n) => `${Fmt.clock(napStart(n))}-${Fmt.clock(n.endMinute)}`).join(', ');
    lines.push([
      Day.german(e.day), Day.wd(e.day), Fmt.clock(sleepStart(e)), Fmt.clock(e.wakeMinute),
      Fmt.hoursDec(e.durationMinutes), String(e.durationMinutes), naps, String(napMinutes(e)),
      Fmt.hoursDec(totalMinutes(e)),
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

export function parseCSV(rawText) {
  const text = String(rawText).replace(/^﻿/, '');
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
  if (iDate === null || iWake === null || (iMin === null && iHours === null && iStart === null)) {
    throw new Error('Spalten fehlen. Nötig sind „Datum“, „Aufgewacht“ und „Schlaf (h)“ oder „Schlaf (min)“.');
  }

  const entries = [];
  let skipped = 0;
  for (const row of rows.slice(1)) {
    if (row.every((f) => !f.trim())) continue;
    const v = (i) => (i !== null && i < row.length ? row[i].trim() : '');
    const day = parseDate(v(iDate));
    const wake = parseClock(v(iWake));
    if (!day || wake === null) { skipped += 1; continue; }
    let dur = null;
    if (/^\d+$/.test(v(iMin))) dur = Number(v(iMin));
    if (dur === null) dur = parseDuration(v(iHours));
    if (dur === null) {
      const s = parseClock(v(iStart));
      if (s !== null) dur = (((wake - s) % 1440) + 1440) % 1440;
    }
    if (dur === null) { skipped += 1; continue; }
    const entry = makeEntry(day, wake, dur, parseNaps(v(iNaps)));
    if (isPlausible(entry)) entries.push(entry); else skipped += 1;
  }
  if (!entries.length) throw new Error('In der Datei wurden keine gültigen Tage gefunden.');
  return { entries, skipped };
}
