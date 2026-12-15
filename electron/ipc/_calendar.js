// Nickland Edusoft — the academic calendar: years and the periods inside them
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// An academic year holds its periods — three terms in the usual Ghanaian
// year, or two semesters — and every period sits inside its year's dates.
// This is the one place that creates, re-spaces, adds and removes them, so
// the settings screen, onboarding and any later caller all keep the same
// rules:
//
//   * a new year gets its periods straight away, spread across its dates
//     with a short break between them (editable afterwards);
//   * a period's dates must fall inside its year and must not overlap the
//     year's other periods;
//   * a year is on terms or semesters — the labels say which, so the choice
//     travels with the data to every copy of it without a schema change;
//   * a period that already holds work (scores, bills, attendance …) or is
//     the current one cannot be removed.
//
// All SQL is plain so the hosted Postgres adapter runs it unchanged.

const { getSetting, setSetting } = require('../utils/idgen');

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'];
const SYSTEMS = {
  term:     { noun: 'Term',     plural: 'terms',     count: 3 },
  semester: { noun: 'Semester', plural: 'semesters', count: 2 },
};
const MAX_PERIODS = 6;
const DAY = 86400000;

// ── Dates ──────────────────────────────────────────────
// Every date the calendar stores is YYYY-MM-DD. Anything else that has found
// its way in (a timestamp from an import, a Date from a driver, 08/09/2026
// typed into a spreadsheet) is read back to that, so comparisons against
// "today" are never comparisons between two different spellings.
function normDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // day first, as Ghana writes it
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
const toMs = iso => Date.parse(iso + 'T00:00:00Z');
const fromMs = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => fromMs(toMs(iso) + n * DAY);
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);

// ── Names ──────────────────────────────────────────────
function normSystem(s) { return s === 'semester' ? 'semester' : 'term'; }
function defaultLabel(system, n) {
  const noun = SYSTEMS[normSystem(system)].noun;
  return ORDINALS[n - 1] ? `${ORDINALS[n - 1]} ${noun}` : `${noun} ${n}`;
}
// A label the system wrote itself, which it may therefore rewrite when the
// periods are renumbered or the year changes system. A school's own name
// ("Christmas Term") is left alone.
function isDefaultLabel(label) {
  return /^\s*((first|second|third|fourth|fifth|sixth)\s+(term|semester)|(term|semester)\s+\d+)\s*$/i.test(label || '');
}
function schoolDefaultSystem(db) {
  return normSystem(getSetting(db, 'academic_period_system', 'term'));
}
function periodsOf(db, yearId) {
  return db.prepare(`
    SELECT * FROM terms WHERE academic_year_id = ?
    ORDER BY term_number, start_date, id
  `).all(yearId).map(t => ({ ...t, start_date: normDate(t.start_date), end_date: normDate(t.end_date) }));
}
function yearSystem(db, yearId, periods) {
  const list = periods || periodsOf(db, yearId);
  if (!list.length) return schoolDefaultSystem(db);
  return list.some(t => /semester/i.test(t.label || '')) ? 'semester' : 'term';
}
function getYear(db, yearId) {
  const y = db.prepare('SELECT * FROM academic_years WHERE id = ?').get(yearId);
  return y ? { ...y, start_date: normDate(y.start_date), end_date: normDate(y.end_date) } : null;
}

// ── Spreading periods across a year ────────────────────
// Equal periods with an equal break between them; the last period ends on
// the year's last day. A 47-week Ghanaian year comes out close to the GES
// pattern (Sept–Dec, Jan–Apr, Apr/May–Jul), and the school adjusts from
// there. Returns null when the year is too short to hold them.
function planPeriods(start, end, count, system = 'term') {
  start = normDate(start); end = normDate(end);
  count = Math.max(1, Math.min(MAX_PERIODS, Number(count) || 1));
  if (!start || !end || end < start) return null;
  const span = daysBetween(start, end) + 1;
  const gap = count > 1 ? Math.max(3, Math.min(21, Math.round(span * 0.04))) : 0;
  const len = Math.floor((span - gap * (count - 1)) / count);
  if (len < 7) return null;
  const out = [];
  let s = start;
  for (let i = 1; i <= count; i++) {
    const e = i === count ? end : addDays(s, len - 1);
    out.push({ term_number: i, label: defaultLabel(system, i), start_date: s, end_date: e, vacation_date: e, reopening_date: null });
    s = addDays(e, gap + 1);
  }
  for (let i = 0; i < out.length - 1; i++) out[i].reopening_date = out[i + 1].start_date;
  return out;
}

// ── Checks ─────────────────────────────────────────────
function fmt(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

// Why a period cannot be saved as given, or null. `siblings` are the year's
// other periods (the period itself left out).
function periodProblem(year, p, siblings) {
  const name = p.label || 'This period';
  if (!p.start_date || !p.end_date) return `${name} needs a start date and an end date.`;
  if (p.end_date < p.start_date) return `${name} ends before it starts.`;
  if (year.start_date && p.start_date < year.start_date) {
    return `${name} starts on ${fmt(p.start_date)}, before ${year.label} begins (${fmt(year.start_date)}).`;
  }
  if (year.end_date && p.end_date > year.end_date) {
    return `${name} ends on ${fmt(p.end_date)}, after ${year.label} ends (${fmt(year.end_date)}).`;
  }
  for (const o of siblings) {
    if (!o.start_date || !o.end_date) continue;
    if (p.start_date <= o.end_date && o.start_date <= p.end_date) {
      return `${name} overlaps ${o.label} (${fmt(o.start_date)} – ${fmt(o.end_date)}).`;
    }
  }
  const n = Number(p.term_number);
  if (!Number.isInteger(n) || n < 1) return `${name} needs a number (1, 2, 3 …).`;
  if (siblings.some(o => Number(o.term_number) === n)) {
    return `${year.label} already has a period numbered ${n}.`;
  }
  return null;
}

function yearProblem(db, data, excludeId) {
  const label = String(data.label || '').trim();
  if (!label) return 'Give the year a name, e.g. 2026/2027.';
  const start = normDate(data.start_date), end = normDate(data.end_date);
  if (!start || !end) return 'The year needs a start date and an end date.';
  if (end <= start) return 'The year ends before it starts.';
  if (daysBetween(start, end) > 550) return 'An academic year cannot run for more than 18 months — check the dates.';
  const clash = db.prepare('SELECT id FROM academic_years WHERE LOWER(label) = LOWER(?)').all(label)
    .find(r => Number(r.id) !== Number(excludeId));
  if (clash) return `There is already an academic year called ${label}.`;
  const overlap = db.prepare('SELECT id, label, start_date, end_date FROM academic_years').all()
    .filter(r => Number(r.id) !== Number(excludeId))
    .map(r => ({ ...r, start_date: normDate(r.start_date), end_date: normDate(r.end_date) }))
    .find(r => r.start_date && r.end_date && start <= r.end_date && r.start_date <= end);
  if (overlap) return `These dates overlap ${overlap.label} (${fmt(overlap.start_date)} – ${fmt(overlap.end_date)}).`;
  return null;
}

// What already hangs off a period. Tables a school's database may not have
// yet are skipped rather than failing the check.
const TERM_TABLES = [
  ['scores', 'scores'], ['student_term_summary', 'report summaries'], ['assessment_columns', 'assessment columns'],
  ['class_score_components', 'score components'], ['student_attendance', 'attendance records'],
  ['student_bills', 'bills'], ['payments', 'payments'], ['fee_templates', 'fee templates'],
  ['canteen_payments', 'canteen payments'], ['exam_papers', 'exam papers'], ['lesson_notes', 'lesson notes'],
  ['staff_assignments', 'staff assignments'], ['school_calendar', 'calendar days'],
  ['income_records', 'income records'], ['expense_records', 'expense records'], ['budgets', 'budgets'],
  ['welfare_records', 'welfare records'],
];
function periodUsage(db, termId) {
  const used = [];
  for (const [table, what] of TERM_TABLES) {
    try {
      const c = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE term_id = ?`).get(termId).c) || 0;
      if (c) used.push({ table, what, count: c });
    } catch (_) { /* table not in this database */ }
  }
  return used;
}

// ── Which period a date belongs to ─────────────────────
// The one answer every module uses — attendance, the canteen, the ledger —
// so a day is never in First Term on one screen and nowhere on another.
// When two periods cover the date (an overlap older screens allowed) the
// current one wins, then the later-starting one. Null outside every period.
function periodForDate(db, date) {
  const d = normDate(date);
  if (!d) return null;
  const covering = db.prepare('SELECT * FROM terms').all()
    .map(t => ({ ...t, start_date: normDate(t.start_date), end_date: normDate(t.end_date) }))
    .filter(t => t.start_date && t.end_date && t.start_date <= d && d <= t.end_date)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  return covering.find(t => Number(t.is_current)) || covering[covering.length - 1] || null;
}
function periodIdForDate(db, date) {
  const t = periodForDate(db, date);
  return t ? t.id : null;
}

// A period's canteen/school days follow its dates. Once a school has laid
// out a period's days, moving the period's dates drops the days now outside
// it and lays out the new ones (weekdays as school days, weekends off) —
// days already there keep whatever the school marked them.
function syncSchoolDays(db, termId) {
  let rows;
  try { rows = db.prepare('SELECT date FROM school_calendar WHERE term_id = ?').all(termId); }
  catch (_) { return; }
  if (!rows.length) return;
  const t = db.prepare('SELECT start_date, end_date FROM terms WHERE id = ?').get(termId);
  const start = normDate(t && t.start_date), end = normDate(t && t.end_date);
  if (!start || !end) return;
  db.prepare('DELETE FROM school_calendar WHERE term_id = ? AND (date < ? OR date > ?)').run(termId, start, end);
  const have = new Set(rows.map(r => normDate(r.date)));
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (have.has(d)) continue;
    const taken = db.prepare('SELECT id FROM school_calendar WHERE date = ?').get(d);
    if (taken) continue;
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    const weekend = dow === 0 || dow === 6;
    db.prepare('INSERT INTO school_calendar (date, day_type, label, term_id) VALUES (?, ?, ?, ?)')
      .run(d, weekend ? 'holiday' : 'school_day', weekend ? (dow === 0 ? 'Sunday' : 'Saturday') : '', termId);
  }
}

// ── Writes ─────────────────────────────────────────────
function insertPeriod(db, yearId, p) {
  const r = db.prepare(`
    INSERT INTO terms (academic_year_id, term_number, label, start_date, end_date, vacation_date, reopening_date, is_current)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `).run(yearId, p.term_number, p.label, p.start_date, p.end_date, p.vacation_date || p.end_date, p.reopening_date || null);
  return Number(r.lastInsertRowid);
}
function writePeriodDates(db, id, p) {
  db.prepare(`UPDATE terms SET term_number = ?, label = ?, start_date = ?, end_date = ?, vacation_date = ?, reopening_date = ? WHERE id = ?`)
    .run(p.term_number, p.label, p.start_date, p.end_date, p.vacation_date || p.end_date, p.reopening_date || null, id);
}
// After periods are added, removed or moved: number them 1…n in date order,
// rename the ones the system named, and point each one's "reopening date"
// at the start of the next (the last keeps whatever the school typed).
function tidyYear(db, yearId, system) {
  const list = periodsOf(db, yearId).sort((a, b) =>
    String(a.start_date || '9999').localeCompare(String(b.start_date || '9999')) || a.term_number - b.term_number);
  const sys = normSystem(system || yearSystem(db, yearId, list));
  // Two passes so a renumber never trips over a unique (year, number) index.
  list.forEach((t, i) => db.prepare('UPDATE terms SET term_number = ? WHERE id = ?').run(1000 + i, t.id));
  list.forEach((t, i) => {
    const label = isDefaultLabel(t.label) ? defaultLabel(sys, i + 1) : t.label;
    const next = list[i + 1];
    const reopening = next ? next.start_date : (normDate(t.reopening_date) || null);
    db.prepare('UPDATE terms SET term_number = ?, label = ?, reopening_date = ? WHERE id = ?')
      .run(i + 1, label, reopening, t.id);
  });
}

function tx(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(fn)();
  return fn();
}

// Create a year and its periods. `periods`, if given, are the dates the
// school adjusted on the preview; otherwise they are spread evenly.
function createYear(db, data) {
  const problem = yearProblem(db, data, null);
  if (problem) return { ok: false, error: problem };
  const system = normSystem(data.period_system || schoolDefaultSystem(db));
  const year = { label: String(data.label).trim(), start_date: normDate(data.start_date), end_date: normDate(data.end_date) };
  const count = Number(data.period_count) || SYSTEMS[system].count;
  let periods = Array.isArray(data.periods) && data.periods.length
    ? data.periods.map((p, i) => ({
        term_number: i + 1,
        label: String(p.label || '').trim() || defaultLabel(system, i + 1),
        start_date: normDate(p.start_date), end_date: normDate(p.end_date),
        vacation_date: normDate(p.vacation_date) || normDate(p.end_date),
        reopening_date: normDate(p.reopening_date),
      }))
    : planPeriods(year.start_date, year.end_date, count, system);
  if (!periods) return { ok: false, error: `${year.label} is too short to hold ${count} ${SYSTEMS[system].plural}.` };
  if (periods.length > MAX_PERIODS) return { ok: false, error: `A year can hold at most ${MAX_PERIODS} periods.` };
  for (let i = 0; i < periods.length; i++) {
    const err = periodProblem(year, periods[i], periods.slice(0, i));
    if (err) return { ok: false, error: err };
  }
  let id;
  tx(db, () => {
    id = Number(db.prepare('INSERT INTO academic_years (label, start_date, end_date, is_current) VALUES (?, ?, ?, 0)')
      .run(year.label, year.start_date, year.end_date).lastInsertRowid);
    for (const p of periods) insertPeriod(db, id, p);
    tidyYear(db, id, system);
  });
  setSetting(db, 'academic_period_system', system, 'academic');
  return { ok: true, id, created: periods.length };
}

// Change a year's name or dates. Periods that would fall outside the new
// dates are reported by name — or, with `fit`, spread again across them.
function updateYear(db, data) {
  const year = getYear(db, data.id);
  if (!year) return { ok: false, error: 'That academic year no longer exists.' };
  const problem = yearProblem(db, data, data.id);
  if (problem) return { ok: false, error: problem };
  const next = { ...year, label: String(data.label).trim(), start_date: normDate(data.start_date), end_date: normDate(data.end_date) };
  const periods = periodsOf(db, year.id);
  const outside = periods.filter(p => p.start_date && p.end_date && (p.start_date < next.start_date || p.end_date > next.end_date));
  if (outside.length && !data.fit) {
    return {
      ok: false, needs_fit: true,
      error: `${outside.map(p => p.label).join(' and ')} would fall outside ${fmt(next.start_date)} – ${fmt(next.end_date)}. `
        + 'Move them first, or let the system spread the periods across the new dates.',
    };
  }
  tx(db, () => {
    db.prepare('UPDATE academic_years SET label = ?, start_date = ?, end_date = ? WHERE id = ?')
      .run(next.label, next.start_date, next.end_date, year.id);
    if (outside.length && data.fit) respaceRaw(db, year.id, next);
  });
  return { ok: true, id: year.id, respaced: !!(outside.length && data.fit) };
}

function respaceRaw(db, yearId, year) {
  const list = periodsOf(db, yearId);
  const system = yearSystem(db, yearId, list);
  const plan = planPeriods(year.start_date, year.end_date, list.length, system);
  if (!plan) throw new Error(`${year.label} is too short to hold ${list.length} periods.`);
  list.forEach((t, i) => db.prepare('UPDATE terms SET term_number = ? WHERE id = ?').run(1000 + i, t.id));
  list.forEach((t, i) => writePeriodDates(db, t.id, {
    ...plan[i], label: isDefaultLabel(t.label) ? plan[i].label : t.label,
  }));
  tidyYear(db, yearId, system);
  list.forEach(t => syncSchoolDays(db, t.id));
}
function respaceYear(db, yearId) {
  const year = getYear(db, yearId);
  if (!year) return { ok: false, error: 'That academic year no longer exists.' };
  if (!year.start_date || !year.end_date) return { ok: false, error: `Give ${year.label} a start and end date first.` };
  if (!periodsOf(db, yearId).length) return { ok: false, error: `${year.label} has no periods to spread.` };
  try { tx(db, () => respaceRaw(db, yearId, year)); }
  catch (e) { return { ok: false, error: e.message }; }
  return { ok: true };
}

// Save one period. Its year may change, but it must land inside that year.
function savePeriod(db, data) {
  const yearId = Number(data.academic_year_id);
  const year = getYear(db, yearId);
  if (!year) return { ok: false, error: 'Choose the academic year this period belongs to.' };
  const p = {
    term_number: Number(data.term_number),
    label: String(data.label || '').trim(),
    start_date: normDate(data.start_date), end_date: normDate(data.end_date),
    vacation_date: normDate(data.vacation_date), reopening_date: normDate(data.reopening_date),
  };
  const siblings = periodsOf(db, yearId).filter(t => Number(t.id) !== Number(data.id));
  if (!p.term_number) p.term_number = siblings.reduce((m, t) => Math.max(m, Number(t.term_number) || 0), 0) + 1;
  if (!p.label) p.label = defaultLabel(yearSystem(db, yearId, siblings), p.term_number);
  const err = periodProblem(year, p, siblings);
  if (err) return { ok: false, error: err };
  if (p.vacation_date && (p.vacation_date < p.start_date || p.vacation_date > p.end_date)) {
    return { ok: false, error: `The vacation date must fall within ${p.label} (${fmt(p.start_date)} – ${fmt(p.end_date)}).` };
  }
  if (p.reopening_date && p.reopening_date <= p.end_date) {
    return { ok: false, error: 'The reopening date is when school resumes after this period, so it must come after the period ends.' };
  }
  let id = Number(data.id) || null;
  tx(db, () => {
    if (id) {
      const before = db.prepare('SELECT academic_year_id FROM terms WHERE id = ?').get(id);
      db.prepare(`UPDATE terms SET academic_year_id = ?, term_number = ?, label = ?, start_date = ?, end_date = ?,
                    vacation_date = ?, reopening_date = ? WHERE id = ?`)
        .run(yearId, p.term_number, p.label, p.start_date, p.end_date, p.vacation_date || null, p.reopening_date || null, id);
      if (before && Number(before.academic_year_id) !== yearId) tidyYear(db, before.academic_year_id);
      syncSchoolDays(db, id);
    } else {
      id = insertPeriod(db, yearId, { ...p, vacation_date: p.vacation_date || p.end_date });
    }
  });
  return { ok: true, id };
}

// Add one more period to a year: into the room after its last period if
// there are three weeks or more, otherwise by halving the last period.
function addPeriod(db, yearId) {
  const year = getYear(db, yearId);
  if (!year) return { ok: false, error: 'That academic year no longer exists.' };
  const list = periodsOf(db, yearId);
  if (list.length >= MAX_PERIODS) return { ok: false, error: `A year can hold at most ${MAX_PERIODS} periods.` };
  const system = yearSystem(db, yearId, list);
  if (!list.length) {
    const plan = planPeriods(year.start_date, year.end_date, 1, system);
    if (!plan) return { ok: false, error: `Give ${year.label} its dates first.` };
    let id; tx(db, () => { id = insertPeriod(db, yearId, plan[0]); });
    return { ok: true, id };
  }
  const last = list[list.length - 1];
  const room = year.end_date && last.end_date ? daysBetween(last.end_date, year.end_date) : 0;
  let id;
  tx(db, () => {
    if (room >= 21) {
      const start = addDays(last.end_date, Math.min(14, Math.floor(room / 3)) + 1);
      id = insertPeriod(db, yearId, { term_number: list.length + 1, label: defaultLabel(system, list.length + 1), start_date: start, end_date: year.end_date });
    } else {
      const span = daysBetween(last.start_date, last.end_date) + 1;
      if (span < 21) throw Object.assign(new Error(`There is no room left in ${year.label} for another period. Widen the year or shorten a period first.`), { soft: true });
      const half = Math.floor((span - 7) / 2);
      const firstEnd = addDays(last.start_date, half - 1);
      writePeriodDates(db, last.id, { ...last, end_date: firstEnd, vacation_date: firstEnd });
      syncSchoolDays(db, last.id);
      id = insertPeriod(db, yearId, { term_number: list.length + 1, label: defaultLabel(system, list.length + 1), start_date: addDays(firstEnd, 8), end_date: last.end_date });
    }
    tidyYear(db, yearId, system);
  });
  return { ok: true, id };
}
function safeAdd(db, yearId) {
  try { return addPeriod(db, yearId); }
  catch (e) { if (e.soft) return { ok: false, error: e.message }; throw e; }
}

function removePeriod(db, termId) {
  const t = db.prepare('SELECT * FROM terms WHERE id = ?').get(termId);
  if (!t) return { ok: false, error: 'That period no longer exists.' };
  if (Number(t.is_current)) return { ok: false, error: `${t.label} is the current period. Make another period current before removing it.` };
  const used = periodUsage(db, termId);
  if (used.length) {
    return {
      ok: false, used,
      error: `${t.label} already holds ${used.map(u => `${u.count} ${u.what}`).join(', ')}, so it cannot be removed. `
        + 'Rename it or change its dates instead.',
    };
  }
  tx(db, () => {
    db.prepare('DELETE FROM terms WHERE id = ?').run(termId);
    tidyYear(db, t.academic_year_id);
  });
  return { ok: true };
}

// Put a year on terms or semesters. Renames the periods the system named.
// With `reshape`, also brings the count to the usual number for that system
// (3 terms, 2 semesters) — adding periods, or removing trailing ones that
// hold nothing — and spreads them across the year.
function setYearSystem(db, yearId, system, { reshape = false } = {}) {
  const year = getYear(db, yearId);
  if (!year) return { ok: false, error: 'That academic year no longer exists.' };
  const sys = normSystem(system);
  const list = periodsOf(db, yearId);
  const want = SYSTEMS[sys].count;
  if (reshape && list.length > want) {
    for (const t of list.slice(want)) {
      if (Number(t.is_current)) return { ok: false, error: `${t.label} is the current period, so ${year.label} cannot drop to ${want} ${SYSTEMS[sys].plural}.` };
      const used = periodUsage(db, t.id);
      if (used.length) return { ok: false, error: `${t.label} already holds ${used.map(u => `${u.count} ${u.what}`).join(', ')}, so ${year.label} cannot drop to ${want} ${SYSTEMS[sys].plural}. Switch without changing the number of periods instead.` };
    }
  }
  try {
    tx(db, () => {
      // Rename first so the periods added below take the new noun.
      list.forEach(t => {
        if (isDefaultLabel(t.label)) db.prepare('UPDATE terms SET label = ? WHERE id = ?').run(defaultLabel(sys, t.term_number), t.id);
      });
      if (reshape) {
        if (list.length > want) for (const t of list.slice(want)) db.prepare('DELETE FROM terms WHERE id = ?').run(t.id);
        const have = Math.min(list.length, want);
        for (let i = have; i < want; i++) {
          insertPeriod(db, yearId, { term_number: 900 + i, label: defaultLabel(sys, i + 1), start_date: null, end_date: null });
        }
        if (year.start_date && year.end_date) respaceRaw(db, yearId, year);
      }
      tidyYear(db, yearId, sys);
    });
  } catch (e) { return { ok: false, error: e.message }; }
  setSetting(db, 'academic_period_system', sys, 'academic');
  return { ok: true };
}

// The whole calendar for the settings screen: each year with its system and
// its periods (and what each period already holds, so the screen can say
// before it is asked why a period cannot be removed).
function overview(db) {
  const years = db.prepare('SELECT * FROM academic_years').all()
    .map(y => ({ ...y, start_date: normDate(y.start_date), end_date: normDate(y.end_date) }))
    .sort((a, b) => String(b.start_date || '').localeCompare(String(a.start_date || '')) || b.id - a.id);
  return {
    default_system: schoolDefaultSystem(db),
    years: years.map(y => {
      const periods = periodsOf(db, y.id).map(t => {
        const used = periodUsage(db, t.id);
        return { ...t, vacation_date: normDate(t.vacation_date), reopening_date: normDate(t.reopening_date), year_label: y.label, in_use: used.reduce((n, u) => n + u.count, 0) };
      });
      const problems = [];
      periods.forEach((p, i) => {
        const err = periodProblem(y, p, periods.slice(0, i));
        if (err) problems.push(err);
      });
      // Not errors — things worth a second look.
      const notes = [];
      const sys = yearSystem(db, y.id, periods);
      if (y.start_date && y.end_date) {
        const wks = Math.round((daysBetween(y.start_date, y.end_date) + 1) / 7);
        if (wks > 56) notes.push(`${y.label} runs ${wks} weeks (${fmt(y.start_date)} – ${fmt(y.end_date)}). A school year is usually 40–48 weeks — check the end date.`);
      }
      const usual = SYSTEMS[sys].count;
      if (periods.length && periods.length < usual) {
        notes.push(`${y.label} has ${periods.length} ${SYSTEMS[sys].noun.toLowerCase()}${periods.length === 1 ? '' : 's'} so far; a year on ${SYSTEMS[sys].plural} usually has ${usual}. Add the rest so the system knows when each one starts.`);
      }
      return { ...y, system: sys, periods, problems, notes };
    }),
  };
}

module.exports = {
  SYSTEMS, MAX_PERIODS,
  normDate, periodForDate, periodIdForDate, syncSchoolDays, defaultLabel, isDefaultLabel, planPeriods, periodProblem, yearProblem, periodUsage,
  yearSystem, schoolDefaultSystem,
  createYear, updateYear, respaceYear, savePeriod, addPeriod: safeAdd, removePeriod, setYearSystem, overview,
};
