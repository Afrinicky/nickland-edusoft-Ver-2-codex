// Nickland Edusoft — which class a pupil was in, in which academic year.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// == The defect this exists to end ==
//
// `students.current_class_id` is ONE number with no year attached to it. Every
// screen that lists "the pupils of Basic 1 for <term>" used to read it and
// ignore the term's year, so choosing First Term 2025/2026 or First Term
// 2026/2027 in the Assessment Compilation sheet gave the same pupils in the
// same class. A school that had not run promotion when it moved into a new
// year then had its old Basic 1 sitting in the new year's Basic 1, entering
// marks into the wrong class's report cards.
//
// == The model ==
//
// `student_class_history` is the class register by year: one row per pupil
// per academic year, saying which class they were in that year.
//
//   * The CURRENT year is `students.current_class_id` — every screen that is
//     about "now" keeps reading it exactly as before, so nothing about today's
//     work changes. Whenever the current year changes, the register and
//     current_class_id are brought into line (promotion going forward,
//     restoring the recorded class going back).
//   * A PAST year is the register. A pupil with a row for that year is in
//     that row's class (even if they have since graduated or left). A pupil
//     with no rows at all predates the register, and their current class is
//     the only thing known about them, as before. A pupil whose rows all
//     belong to other years was not on roll that year.
//   * A FUTURE year is its row if one exists, otherwise the current class.
//
// Every query here is plain SQL that runs on SQLite (the office PC) and on
// the Postgres host alike — no user-defined functions.

// ── Years ───────────────────────────────────────────────────────────────────

function currentYearId(db) {
  try {
    const t = db.prepare('SELECT academic_year_id FROM terms WHERE is_current = 1 ORDER BY id DESC LIMIT 1').get();
    if (t && t.academic_year_id) return Number(t.academic_year_id);
  } catch (_) {}
  try {
    const y = db.prepare('SELECT id FROM academic_years WHERE is_current = 1 ORDER BY id DESC LIMIT 1').get();
    if (y && y.id) return Number(y.id);
  } catch (_) {}
  return null;
}

function yearOfTerm(db, termId) {
  if (termId == null || termId === '') return null;
  try {
    const t = db.prepare('SELECT academic_year_id FROM terms WHERE id = ?').get(termId);
    return t && t.academic_year_id ? Number(t.academic_year_id) : null;
  } catch (_) { return null; }
}

// Academic years in chronological order. Ordered by start date where every
// year has one, else by label ("2025/2026" sorts correctly as text), else id.
function orderedYears(db) {
  const rows = db.prepare('SELECT id, label, start_date, end_date FROM academic_years').all();
  const allDated = rows.length > 0 && rows.every(r => r.start_date);
  const key = r => (allDated ? String(r.start_date) : String(r.label || ''));
  return rows.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    return Number(a.id) - Number(b.id);
  });
}

function yearPosition(db, yearId) {
  const list = orderedYears(db);
  return list.findIndex(y => Number(y.id) === Number(yearId));
}

// 'current' | 'past' | 'future' for a year relative to the current one.
function yearTense(db, yearId) {
  const cur = currentYearId(db);
  if (!yearId || !cur || Number(yearId) === Number(cur)) return 'current';
  const list = orderedYears(db);
  const a = list.findIndex(y => Number(y.id) === Number(yearId));
  const b = list.findIndex(y => Number(y.id) === Number(cur));
  if (a < 0 || b < 0) return 'current';
  return a < b ? 'past' : 'future';
}

function previousYearId(db, yearId) {
  const list = orderedYears(db);
  const i = list.findIndex(y => Number(y.id) === Number(yearId));
  return i > 0 ? Number(list[i - 1].id) : null;
}

// The term a calendar date falls in (for date-based screens such as the
// attendance register). Null when the date is outside every term — the
// caller then gets the current roll.
function termIdForDate(db, date) {
  if (!date) return null;
  try {
    const d = String(date).slice(0, 10);
    const t = db.prepare(`SELECT id FROM terms WHERE start_date IS NOT NULL AND end_date IS NOT NULL
                          AND start_date <= ? AND end_date >= ? ORDER BY start_date DESC LIMIT 1`).get(d, d);
    return t ? t.id : null;
  } catch (_) { return null; }
}

// ── Rosters ─────────────────────────────────────────────────────────────────
//
// A year can hold more than one register entry for a pupil: a move from
// Basic 1A to Basic 1B in the second term is a second row, dated the day it
// took effect. A term then reads the entry in force when it ended — the
// latest one dated on or before its end date — so the first term's lists and
// report cards keep the pupil in 1A. Undated entries count from the start of
// the year. When no entry is dated early enough, the year's first entry is
// used (entries written by promotion carry the day promotion ran).

const FAR_FUTURE = '9999-12-31';

function termRow(db, termId) {
  if (termId == null || termId === '') return null;
  try { return db.prepare('SELECT id, academic_year_id, term_number, start_date, end_date FROM terms WHERE id = ?').get(termId) || null; }
  catch (_) { return null; }
}

function currentTermRow(db) {
  try { return db.prepare('SELECT id, academic_year_id, term_number, start_date, end_date FROM terms WHERE is_current = 1 ORDER BY id DESC LIMIT 1').get() || null; }
  catch (_) { return null; }
}

// 'current' — the current term, a later term of the current year, or no term
//             at all: today's classes (students.current_class_id).
// 'earlier' — an earlier term of the current year: the register, falling
//             back to today's class.
// 'past' / 'future' — another academic year (see yearTense).
function termTense(db, termId) {
  const t = termRow(db, termId);
  if (!t || !t.academic_year_id) return { tense: 'current', term: t };
  const yt = yearTense(db, t.academic_year_id);
  if (yt !== 'current') return { tense: yt, term: t };
  const cur = currentTermRow(db);
  if (!cur || Number(cur.id) === Number(t.id) || Number(cur.academic_year_id) !== Number(t.academic_year_id)) {
    return { tense: 'current', term: t };
  }
  const earlier = (t.start_date && cur.start_date)
    ? String(t.start_date) < String(cur.start_date)
    : Number(t.term_number) < Number(cur.term_number);
  return { tense: earlier ? 'earlier' : 'current', term: t };
}

// SQL for "the register's class for this pupil in year ? as at date ?".
// Parameters, in order: yearId, asAt, yearId.
function registerClassSql(a) {
  return `COALESCE(
    (SELECT h.class_group_id FROM student_class_history h
      WHERE h.student_id = ${a}.id AND h.academic_year_id = ? AND COALESCE(h.enrolled_date, '') <= ?
      ORDER BY COALESCE(h.enrolled_date, '') DESC, h.id DESC LIMIT 1),
    (SELECT h.class_group_id FROM student_class_history h
      WHERE h.student_id = ${a}.id AND h.academic_year_id = ?
      ORDER BY COALESCE(h.enrolled_date, '') ASC, h.id ASC LIMIT 1))`;
}

// The WHERE fragment for "pupils on the roll of <class> in <term>".
//
//   const r = rosterWhere(db, termId, 's');
//   db.prepare(`SELECT ... FROM students s WHERE ${r.sql}`).all(...r.params(classId))
//
// `alias` is the students table's alias in the query (or 'students' when it
// has none). It must be given: the register's own `id` column would otherwise
// capture an unqualified `id` inside the subquery.
function rosterWhere(db, termId, alias = 'students') {
  const a = alias || 'students';
  const { tense, term } = termTense(db, termId);
  const yearId = term ? Number(term.academic_year_id) : null;
  const asAt = (term && term.end_date) || FAR_FUTURE;

  if (tense === 'current') {
    return {
      sql: `${a}.current_class_id = ? AND ${a}.status = 'Active'`,
      params: classId => [classId],
      yearId, tense,
    };
  }
  const reg = registerClassSql(a);
  const registered = `EXISTS (SELECT 1 FROM student_class_history h3
                              WHERE h3.student_id = ${a}.id AND h3.academic_year_id = ?)`;
  if (tense === 'future') {
    return {
      sql: `COALESCE(${reg}, ${a}.current_class_id) = ? AND ${a}.status = 'Active'`,
      params: classId => [yearId, asAt, yearId, classId],
      yearId, tense,
    };
  }
  if (tense === 'earlier') {
    // Earlier this year: a pupil who has since left is still on that term's
    // roll if they were registered in the year.
    return {
      sql: `COALESCE(${reg}, ${a}.current_class_id) = ? AND (${a}.status = 'Active' OR ${registered})`,
      params: classId => [yearId, asAt, yearId, classId, yearId],
      yearId, tense,
    };
  }
  // Past year.
  return {
    sql: `COALESCE(${reg},
            CASE WHEN NOT EXISTS (SELECT 1 FROM student_class_history h2 WHERE h2.student_id = ${a}.id)
                 THEN ${a}.current_class_id ELSE NULL END) = ?
          AND (${a}.status = 'Active' OR ${registered})`,
    params: classId => [yearId, asAt, yearId, classId, yearId],
    yearId, tense,
  };
}

// Pupils (id, index_number, names) on the roll of a class in a term.
function rosterStudents(db, classId, termId, columns = 'id, index_number, surname, first_name, other_names') {
  const r = rosterWhere(db, termId, 's');
  const cols = columns.split(',').map(c => `s.${c.trim()}`).join(', ');
  return db.prepare(`SELECT ${cols} FROM students s WHERE ${r.sql} ORDER BY s.surname, s.first_name`)
    .all(...r.params(classId));
}

function registerClassAt(db, studentId, yearId, asAt) {
  const r = db.prepare(`SELECT class_group_id FROM student_class_history
      WHERE student_id = ? AND academic_year_id = ? AND COALESCE(enrolled_date, '') <= ?
      ORDER BY COALESCE(enrolled_date, '') DESC, id DESC LIMIT 1`).get(studentId, yearId, asAt || FAR_FUTURE)
    || db.prepare(`SELECT class_group_id FROM student_class_history
      WHERE student_id = ? AND academic_year_id = ?
      ORDER BY COALESCE(enrolled_date, '') ASC, id ASC LIMIT 1`).get(studentId, yearId);
  return r && r.class_group_id ? Number(r.class_group_id) : null;
}

// One pupil's class in a given academic year as at a date (null if not on
// roll that year). Without a date, the class they finished the year in.
function classForYear(db, studentId, yearId, asAt) {
  const stu = db.prepare('SELECT current_class_id FROM students WHERE id = ?').get(studentId);
  if (!stu) return null;
  const tense = yearId ? yearTense(db, yearId) : 'current';
  if (tense === 'current' && !asAt) return stu.current_class_id ?? null;
  const reg = registerClassAt(db, studentId, yearId, asAt);
  if (reg) return reg;
  if (tense === 'current' || tense === 'future') return stu.current_class_id ?? null;
  const any = db.prepare('SELECT 1 AS x FROM student_class_history WHERE student_id = ? LIMIT 1').get(studentId);
  return any ? null : (stu.current_class_id ?? null);
}

function classForTerm(db, studentId, termId) {
  const { tense, term } = termTense(db, termId);
  if (tense === 'current') {
    const stu = db.prepare('SELECT current_class_id FROM students WHERE id = ?').get(studentId);
    return stu ? (stu.current_class_id ?? null) : null;
  }
  return classForYear(db, studentId, Number(term.academic_year_id), term.end_date || FAR_FUTURE);
}

// A student row with class_name / class_short / current_class_id describing
// the class they were in for that term — for anything printed about a term.
function withClassForTerm(db, student, termId) {
  if (!student || !termId) return student;
  const classId = classForTerm(db, student.id, termId);
  if (!classId || Number(classId) === Number(student.current_class_id)) return student;
  const c = db.prepare('SELECT name, short_code FROM class_groups WHERE id = ?').get(classId);
  return { ...student, current_class_id: classId, class_name: c ? c.name : student.class_name, class_short: c ? c.short_code : student.class_short };
}

// ── Writing the register ────────────────────────────────────────────────────

const todayISO = () => new Date().toISOString().slice(0, 10);

// The pupil's class for a whole year: sets the year's latest entry (or makes
// the first). Used by promotion and admission.
function recordEnrolment(db, studentId, classId, yearId, date) {
  if (!studentId || !classId || !yearId) return;
  const ex = db.prepare(`SELECT id, class_group_id FROM student_class_history
                         WHERE student_id = ? AND academic_year_id = ?
                         ORDER BY COALESCE(enrolled_date, '') DESC, id DESC LIMIT 1`)
    .get(studentId, yearId);
  if (ex) {
    if (Number(ex.class_group_id) !== Number(classId)) {
      db.prepare('UPDATE student_class_history SET class_group_id = ? WHERE id = ?').run(classId, ex.id);
    }
    return;
  }
  db.prepare(`INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
              VALUES (?, ?, ?, ?)`).run(studentId, classId, yearId, date || todayISO());
}

// A move during the year, effective `date`: a new dated entry, so the terms
// before it keep the class the pupil was in. The class being left is written
// first when the pupil had no entry yet this year (undated: the whole year
// up to the move). A second move on the same day replaces the first.
function recordMove(db, studentId, fromClassId, toClassId, yearId, date) {
  if (!studentId || !toClassId || !yearId) return;
  const when = date || todayISO();
  const latest = db.prepare(`SELECT id, class_group_id, enrolled_date FROM student_class_history
                             WHERE student_id = ? AND academic_year_id = ?
                             ORDER BY COALESCE(enrolled_date, '') DESC, id DESC LIMIT 1`).get(studentId, yearId);
  if (!latest) {
    if (fromClassId && Number(fromClassId) !== Number(toClassId)) {
      db.prepare(`INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
                  VALUES (?, ?, ?, NULL)`).run(studentId, fromClassId, yearId);
    }
  } else {
    if (Number(latest.class_group_id) === Number(toClassId)) return;
    if (String(latest.enrolled_date || '') >= when) {
      db.prepare('UPDATE student_class_history SET class_group_id = ? WHERE id = ?').run(toClassId, latest.id);
      return;
    }
  }
  db.prepare(`INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
              VALUES (?, ?, ?, ?)`).run(studentId, toClassId, yearId, when);
}

// Call whenever a pupil's current class is set (admission, edit, import):
// writes this year's register entry so the class is remembered when the year
// is over. Never throws — the caller's save must not fail because of it.
function noteCurrentClass(db, studentId, classId) {
  try {
    const yearId = currentYearId(db);
    if (yearId && classId) recordEnrolment(db, studentId, classId, yearId);
  } catch (err) {
    console.warn(`[enrolment] could not record class for student ${studentId}: ${err.message}`);
  }
}

// ── Promotion ───────────────────────────────────────────────────────────────

function activeClasses(db) {
  return db.prepare('SELECT id, name, short_code, level_order FROM class_groups WHERE is_active = 1 ORDER BY level_order, id').all();
}

function defaultNextMap(classes) {
  const map = {};
  classes.forEach((c, i) => { map[c.id] = classes[i + 1] ? classes[i + 1].id : '__graduate__'; });
  return map;
}

function resolveClassName(classes, text) {
  if (!text) return null;
  const t = String(text).trim().toLowerCase().replace(/^promoted to\s+/, '');
  if (!t) return null;
  const hit = classes.find(c => String(c.name || '').trim().toLowerCase() === t)
           || classes.find(c => String(c.short_code || '').trim().toLowerCase() === t);
  return hit ? hit.id : null;
}

// What moving every pupil into `targetYearId` would do. Read-only.
//
// `useEvidence` (default on) is for catching up AFTER the year has already
// changed: a pupil whose previous-year term summaries show another class was
// moved by hand and is kept. At a live year change current_class_id is the
// truth for the year being left, so the change itself turns it off.
//
// A pupil already registered in the target year is left alone (promotion is
// therefore safe to run twice). Otherwise:
//   * if their term summaries for the previous year put them in a DIFFERENT
//     class from their current one, they were already moved by hand — they
//     stay where they are;
//   * if the previous year's third-term "Promoted To" names a class, they go
//     there;
//   * else they follow the class mapping (default: the next class up; the
//     top class graduates).
function promotionPlan(db, targetYearId, mappingOverride, { useEvidence = true } = {}) {
  const target = targetYearId || currentYearId(db);
  if (!target) return { ok: false, error: 'No current academic year is set.' };
  const fromYear = previousYearId(db, target);
  const classes = activeClasses(db);
  const mapping = { ...defaultNextMap(classes), ...(mappingOverride || {}) };
  const yearRow = id => (id ? db.prepare('SELECT id, label, start_date FROM academic_years WHERE id = ?').get(id) : null);

  const students = db.prepare(`
    SELECT s.id, s.surname, s.first_name, s.current_class_id
    FROM students s
    WHERE s.status = 'Active'
      AND NOT EXISTS (SELECT 1 FROM student_class_history h
                      WHERE h.student_id = s.id AND h.academic_year_id = ?)
    ORDER BY s.surname, s.first_name
  `).all(target);

  const prevTerms = fromYear
    ? db.prepare('SELECT id, term_number FROM terms WHERE academic_year_id = ? ORDER BY term_number DESC, id DESC').all(fromYear)
    : [];
  const summaryStmt = prevTerms.length
    ? db.prepare(`SELECT term_id, class_group_id, promoted_to FROM student_term_summary
                  WHERE student_id = ? AND term_id IN (${prevTerms.map(() => '?').join(',')})`)
    : null;
  const termRank = new Map(prevTerms.map((t, i) => [Number(t.id), i])); // 0 = latest term

  const items = [];
  for (const s of students) {
    const from = s.current_class_id ? Number(s.current_class_id) : null;
    let evidenceClass = null, promotedTo = null;
    if (summaryStmt) {
      const sums = summaryStmt.all(s.id, ...prevTerms.map(t => t.id))
        .sort((x, y) => (termRank.get(Number(x.term_id)) ?? 99) - (termRank.get(Number(y.term_id)) ?? 99));
      const withClass = sums.find(r => r.class_group_id);
      if (withClass) evidenceClass = Number(withClass.class_group_id);
      const third = sums.find(r => r.promoted_to && String(r.promoted_to).trim());
      if (third) promotedTo = String(third.promoted_to).trim();
    }
    let action, to = null, reason;
    if (!from) {
      action = 'skip'; reason = 'No class assigned';
    } else if (useEvidence && fromYear && evidenceClass && evidenceClass !== from) {
      action = 'keep'; to = from; reason = 'Already moved to this class';
    } else {
      const named = resolveClassName(classes, promotedTo);
      const m = named || mapping[from];
      if (m === '__graduate__') { action = 'graduate'; reason = 'Completed the top class'; }
      else if (m === '__stay__' || (m && Number(m) === from)) { action = 'repeat'; to = from; reason = 'Repeats the class'; }
      else if (m) { action = 'promote'; to = Number(m); reason = named ? `"Promoted To" on the report: ${promotedTo}` : 'Next class up'; }
      else { action = 'skip'; reason = 'Class is not active'; }
    }
    items.push({ student_id: s.id, name: `${s.surname || ''}, ${s.first_name || ''}`, from_class_id: from, prev_class_id: (useEvidence && evidenceClass) || from, to_class_id: to, action, reason });
  }

  const byClass = {};
  for (const it of items) {
    const k = it.from_class_id || 0;
    byClass[k] = byClass[k] || { from_class_id: it.from_class_id, count: 0, promote: 0, repeat: 0, keep: 0, graduate: 0, skip: 0 };
    byClass[k].count++;
    byClass[k][it.action]++;
  }
  return {
    ok: true,
    target_year: yearRow(target),
    from_year: yearRow(fromYear),
    classes,
    mapping,
    items,
    by_class: Object.values(byClass),
    pending: items.filter(i => i.action !== 'skip').length,
  };
}

// Carry out the plan, in one transaction. Records the year being left
// (from-year register = the class the pupil was in) and the year entered.
function promoteIntoYear(db, targetYearId, mappingOverride, opts = {}) {
  const plan = promotionPlan(db, targetYearId, mappingOverride, { useEvidence: opts.useEvidence !== false });
  if (!plan.ok) return plan;
  const target = plan.target_year && plan.target_year.id;
  const fromYear = plan.from_year && plan.from_year.id;
  const date = (plan.target_year && plan.target_year.start_date) || new Date().toISOString().slice(0, 10);
  const result = { ok: true, promoted: 0, repeated: 0, kept: 0, graduated: 0, skipped: 0, target_year: plan.target_year, from_year: plan.from_year };
  const run = () => {
    const setClass = db.prepare('UPDATE students SET current_class_id = ? WHERE id = ?');
    const setGrad = db.prepare("UPDATE students SET status = 'Graduated' WHERE id = ?");
    // The pupil's history (Students Status → Movement history) says what the
    // year-end did, the same as a move made by hand.
    const names = new Map(plan.classes.map(c => [Number(c.id), c.name]));
    const yr = (plan.target_year && plan.target_year.label) || '';
    let userId = null;
    try { userId = require('./_security').getCurrentUserId() || null; } catch (_) {}
    const event = db.prepare(`INSERT INTO student_events (student_id, event_type, title, description, date, recorded_by)
                              VALUES (?, 'movement', ?, ?, ?, ?)`);
    const note = (id, title) => { try { event.run(id, title, `Year-end promotion into ${yr}`, date, userId); } catch (_) {} };
    for (const it of plan.items) {
      if (it.action === 'skip') { result.skipped++; continue; }
      if (fromYear && it.prev_class_id) recordEnrolment(db, it.student_id, it.prev_class_id, fromYear, (plan.from_year && plan.from_year.start_date) || null);
      if (it.action === 'graduate') {
        if (opts.graduate !== false) {
          setGrad.run(it.student_id); result.graduated++;
          note(it.student_id, `Graduated from ${names.get(Number(it.from_class_id)) || 'the school'}`);
        }
        continue;
      }
      if (it.action === 'promote') {
        setClass.run(it.to_class_id, it.student_id); result.promoted++;
        note(it.student_id, `Promoted: ${names.get(Number(it.from_class_id)) || '—'} → ${names.get(Number(it.to_class_id)) || '—'}`);
      } else if (it.action === 'repeat') note(it.student_id, `Repeating ${names.get(Number(it.to_class_id)) || 'the class'}`);
      if (it.action === 'repeat') result.repeated++;
      else if (it.action === 'keep') result.kept++;
      recordEnrolment(db, it.student_id, it.to_class_id, target, date);
    }
  };
  if (opts.inTransaction) run(); else db.transaction(run)();
  return result;
}

// Record every active pupil's present class as their class in the current
// year, without moving anyone. "They are already in the right classes."
function confirmCurrentClasses(db, yearId) {
  const target = yearId || currentYearId(db);
  if (!target) return { ok: false, error: 'No current academic year is set.' };
  let n = 0;
  db.transaction(() => {
    const rows = db.prepare(`SELECT s.id, s.current_class_id FROM students s
      WHERE s.status = 'Active' AND s.current_class_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM student_class_history h WHERE h.student_id = s.id AND h.academic_year_id = ?)`).all(target);
    for (const r of rows) { recordEnrolment(db, r.id, r.current_class_id, target); n++; }
  })();
  return { ok: true, recorded: n };
}

// Is the current year missing its promotion? True when there is an earlier
// year and active pupils have no register entry for the current one.
function promotionStatus(db) {
  const cur = currentYearId(db);
  if (!cur) return { ok: true, pending: false };
  const prev = previousYearId(db, cur);
  if (!prev) return { ok: true, pending: false };
  const plan = promotionPlan(db, cur);
  if (!plan.ok) return { ok: true, pending: false };
  const moving = plan.items.filter(i => i.action === 'promote' || i.action === 'graduate').length;
  return {
    ok: true,
    pending: plan.pending > 0,
    target_year: plan.target_year,
    from_year: plan.from_year,
    unregistered: plan.pending,
    moving,
  };
}

// The current year has changed from `oldYearId` to `newYearId`. Bring the
// register and current classes into line:
//   * the year being left keeps any class change made during it;
//   * going FORWARD, pupils not yet registered in the new year are promoted
//     (`promote: false` skips that, leaving them for the Promote screen);
//   * pupils who ARE registered in the new year (going back to a year, or
//     forward again) take that year's recorded class.
function onCurrentYearChanged(db, oldYearId, newYearId, { promote = true } = {}) {
  const out = { ok: true, promoted: 0, graduated: 0, restored: 0 };
  if (!newYearId || Number(oldYearId) === Number(newYearId)) return out;
  const today = new Date().toISOString().slice(0, 10);
  if (oldYearId) {
    // Only pupils already registered in the year being left are updated (to
    // keep any class change made during it). A pupil with no entry there was
    // never promoted into it, and writing one now would freeze them in their
    // old class — promotion records that year itself when it moves them.
    const rows = db.prepare(`SELECT s.id, s.current_class_id FROM students s
      WHERE s.status = 'Active' AND s.current_class_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM student_class_history h WHERE h.student_id = s.id AND h.academic_year_id = ?)`).all(oldYearId);
    for (const r of rows) recordEnrolment(db, r.id, r.current_class_id, oldYearId, today);
  }
  // Restore recorded classes for the year now current.
  const reg = db.prepare(`SELECT h.student_id, h.class_group_id, s.current_class_id FROM student_class_history h
                          JOIN students s ON s.id = h.student_id
                          WHERE h.academic_year_id = ? AND s.status = 'Active' ORDER BY h.id`).all(newYearId);
  const setClass = db.prepare('UPDATE students SET current_class_id = ? WHERE id = ?');
  const seen = new Map();
  for (const r of reg) seen.set(r.student_id, r);
  for (const r of seen.values()) {
    if (Number(r.class_group_id) !== Number(r.current_class_id)) { setClass.run(r.class_group_id, r.student_id); out.restored++; }
  }
  const forward = oldYearId && yearPosition(db, newYearId) > yearPosition(db, oldYearId);
  if (forward && promote) {
    // The old year is recorded above; promotion needs it to be the year
    // immediately before the new one, which is the normal case. When years
    // were skipped the plan still promotes one step from the present class.
    const res = promoteIntoYear(db, newYearId, null, { inTransaction: true, useEvidence: false });
    if (res.ok) { out.promoted = res.promoted; out.graduated = res.graduated; }
  }
  return out;
}

module.exports = {
  currentYearId, yearOfTerm, termIdForDate, orderedYears, yearTense, previousYearId,
  rosterWhere, rosterStudents, classForYear, classForTerm, withClassForTerm, termTense,
  recordEnrolment, recordMove, noteCurrentClass,
  promotionPlan, promoteIntoYear, confirmCurrentClasses, promotionStatus, onCurrentYearChanged,
};
