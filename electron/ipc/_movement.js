// Nickland Edusoft — moving pupils: between classes, and on and off the roll.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// ONE place that changes a pupil's class or status. The Students Status tab,
// the Students Sheet, the pupil's own form and the browser's office screens
// all come through here, so a move made on any of them:
//
//   * changes `students.current_class_id` / `status` — what every screen of
//     the current term reads;
//   * writes the class register (student_class_history) dated the day the
//     move took effect, so earlier terms keep the class the pupil was in and
//     their report cards stay right (see _enrolment.js);
//   * leaves a line on the pupil's record (student_events, type 'movement')
//     and in the audit log, saying what moved, from where, to where and why.
//
// Before this, the sheet wrote the column and nothing else, the status tab
// wrote the status and nothing else, and a class changed in one place was a
// silent overwrite nobody could trace.
//
// Actions:
//   promote  each pupil one class up from their own (by level order)
//   demote   each pupil one class down
//   class    every pupil into one chosen class (a stream change such as
//            Basic 1A → Basic 1B, or any class at all, up or down)
//   status   onto a status: off the roll (Withdrawn, Transferred, Dismissed,
//            Suspended, Graduated, Inactive) or back on it (Active), with an
//            optional class for a pupil being reinstated.

const enrolment = require('./_enrolment');
const studentStatus = require('./_student_status');

const todayISO = () => new Date().toISOString().slice(0, 10);
const ACTIONS = ['promote', 'demote', 'class', 'status'];

function currentUserId() {
  try { return require('./_security').getCurrentUserId() || null; } catch (_) { return null; }
}

function classIndex(db) {
  const all = db.prepare('SELECT id, name, short_code, level_order, is_active FROM class_groups ORDER BY level_order, id').all();
  const byId = new Map(all.map(c => [Number(c.id), c]));
  const active = all.filter(c => Number(c.is_active ?? 1) === 1);
  // Promotion goes to the next LEVEL, not the next row: two streams of one
  // level (Basic 1A, Basic 1B) share a level_order, and Basic 1A promotes to
  // the first class of the level above, never sideways into Basic 1B.
  const levels = [...new Set(active.map(c => Number(c.level_order)))].sort((a, b) => a - b);
  const firstAt = lvl => active.find(c => Number(c.level_order) === lvl) || null;
  const step = (fromId, dir) => {
    const c = byId.get(Number(fromId));
    if (!c) return null;
    const i = levels.indexOf(Number(c.level_order));
    const j = i < 0 ? -1 : i + dir;
    return j >= 0 && j < levels.length ? firstAt(levels[j]) : null;
  };
  return { byId, active, next: id => step(id, 1), prev: id => step(id, -1) };
}

function validDate(d) {
  if (!d) return todayISO();
  const s = String(d).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function nameOf(s) {
  return `${s.surname || ''}, ${s.first_name || ''}`.replace(/^, |, $/g, '').trim();
}

/**
 * What a movement would do, pupil by pupil. Read-only.
 * Returns { ok, error?, items: [{ student_id, name, index_number,
 *   from_class_id, from_class, to_class_id, to_class, from_status, to_status,
 *   change: true|false, skip_reason }], changing, skipped }.
 */
function planMovement(db, args = {}) {
  const action = String(args.action || '');
  if (!ACTIONS.includes(action)) return { ok: false, error: 'Choose what to do with the selected pupils.' };
  const ids = [...new Set((args.studentIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return { ok: false, error: 'Select at least one pupil.' };
  const date = validDate(args.date);
  if (!date) return { ok: false, error: 'The effective date must be a date (YYYY-MM-DD).' };

  const cls = classIndex(db);
  let toClass = null;
  if (action === 'class' || (action === 'status' && args.toClassId)) {
    toClass = cls.byId.get(Number(args.toClassId)) || null;
    if (!toClass) return { ok: false, error: 'Choose the class to move them to.' };
  }
  let toStatus = null;
  if (action === 'status') {
    toStatus = String(args.status || '');
    if (!studentStatus.isValid(toStatus)) return { ok: false, error: 'Choose a status.' };
  }

  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, index_number, surname, first_name, current_class_id, status
                           FROM students WHERE id IN (${marks})`).all(...ids);
  const found = new Map(rows.map(r => [Number(r.id), r]));

  const items = ids.map(id => {
    const s = found.get(id);
    if (!s) return { student_id: id, name: `#${id}`, change: false, skip_reason: 'Pupil not found' };
    const from = s.current_class_id ? cls.byId.get(Number(s.current_class_id)) : null;
    const fromStatus = s.status || 'Active';
    const item = {
      student_id: id, name: nameOf(s), index_number: s.index_number,
      from_class_id: from ? Number(from.id) : null, from_class: from ? from.name : null,
      to_class_id: from ? Number(from.id) : null, to_class: from ? from.name : null,
      from_status: fromStatus, to_status: fromStatus, change: false, skip_reason: null,
    };
    if (action === 'status') {
      item.to_status = toStatus;
      if (toClass && toStatus === 'Active') { item.to_class_id = Number(toClass.id); item.to_class = toClass.name; }
      const classChanges = item.to_class_id !== item.from_class_id;
      if (toStatus === fromStatus && !classChanges) { item.skip_reason = `Already ${fromStatus}`; return item; }
      if (toStatus === 'Active' && !item.to_class_id) { item.skip_reason = 'Has no class — choose one to reinstate into'; return item; }
      item.change = true;
      return item;
    }
    // Class moves are for pupils on the roll.
    if (fromStatus !== 'Active' && !args.allowOffRoll) { item.skip_reason = `${fromStatus} — reinstate first`; return item; }
    let target = null;
    if (action === 'promote') {
      if (!from) { item.skip_reason = 'Has no class'; return item; }
      target = cls.next(from.id);
      if (!target) { item.skip_reason = 'Already in the top class — use Graduated'; return item; }
    } else if (action === 'demote') {
      if (!from) { item.skip_reason = 'Has no class'; return item; }
      target = cls.prev(from.id);
      if (!target) { item.skip_reason = 'Already in the lowest class'; return item; }
    } else {
      target = toClass;
    }
    item.to_class_id = Number(target.id);
    item.to_class = target.name;
    if (item.to_class_id === item.from_class_id) { item.skip_reason = `Already in ${target.name}`; return item; }
    item.change = true;
    return item;
  });

  const changing = items.filter(i => i.change).length;
  return { ok: true, action, date, items, changing, skipped: items.length - changing };
}

function titleFor(action, it) {
  const moveText = `${it.from_class || 'no class'} → ${it.to_class}`;
  if (action === 'promote') return `Promoted: ${moveText}`;
  if (action === 'demote') return `Demoted: ${moveText}`;
  if (action === 'class') return `Moved class: ${moveText}`;
  // status
  const classPart = it.to_class_id !== it.from_class_id ? ` into ${it.to_class}` : '';
  if (it.to_status === 'Active') return `Reinstated${classPart} (was ${it.from_status})`;
  if (it.to_status === 'Suspended') return 'Suspended';
  if (it.to_status === 'Graduated') return `Graduated from ${it.from_class || 'the school'}`;
  return `Taken off the roll: ${it.to_status}`;
}

/**
 * Carry out a movement, in one transaction. `opts.requireReason` (default
 * true) insists on a reason for statuses that need one; the sheet, which has
 * its own Reason column, turns it off. `opts.source` is written to the audit
 * line ('status tab', 'students sheet', 'student form', 'browser').
 */
function applyMovement(db, args = {}, opts = {}) {
  const plan = planMovement(db, args);
  if (!plan.ok) return plan;
  const reason = String(args.reason || '').trim();
  const requireReason = opts.requireReason !== false;
  if (plan.action === 'status' && requireReason && args.status !== 'Active'
      && studentStatus.STATUSES.find(s => s.value === args.status && s.needs_reason) && reason.length < 3) {
    return { ok: false, error: `Say why the pupils are being marked ${args.status}.` };
  }
  if (!plan.changing) return { ok: true, moved: 0, skipped: plan.skipped, items: plan.items, action: plan.action };

  const yearId = enrolment.currentYearId(db);
  const user = currentUserId();
  const date = plan.date;
  const source = opts.source || 'status tab';
  const run = () => {
    const setClass = db.prepare('UPDATE students SET current_class_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    const setStatus = db.prepare('UPDATE students SET status = ?, inactive_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    const event = db.prepare(`INSERT INTO student_events (student_id, event_type, title, description, date, recorded_by)
                              VALUES (?, 'movement', ?, ?, ?, ?)`);
    const audit = db.prepare(`INSERT INTO audit_log (entity_type, entity_id, action, user_id, justification, severity)
                              VALUES ('student', ?, 'student_movement', ?, ?, ?)`);
    for (const it of plan.items) {
      if (!it.change) continue;
      if (it.to_class_id && it.to_class_id !== it.from_class_id) {
        setClass.run(it.to_class_id, it.student_id);
        if (yearId) enrolment.recordMove(db, it.student_id, it.from_class_id, it.to_class_id, yearId, date);
      }
      if (it.to_status !== it.from_status) {
        // The pupil keeps a register entry for this year, so the terms they
        // were here for still list them after they leave.
        if (yearId && it.to_status !== 'Active' && it.from_class_id) {
          const has = db.prepare('SELECT 1 AS x FROM student_class_history WHERE student_id = ? AND academic_year_id = ?').get(it.student_id, yearId);
          if (!has) enrolment.recordEnrolment(db, it.student_id, it.from_class_id, yearId, null);
        }
        setStatus.run(it.to_status, it.to_status === 'Active' ? null : (reason || null), it.student_id);
      }
      const title = titleFor(plan.action, it);
      event.run(it.student_id, title, reason || null, date, user);
      try {
        audit.run(it.student_id, user, `${it.name}: ${title}${reason ? ` (${reason})` : ''} — ${source}`,
          it.to_status !== 'Active' && it.to_status !== it.from_status ? 'high' : 'normal');
      } catch (_) { /* audit_log is best effort, never the reason a move fails */ }
    }
  };
  if (opts.inTransaction) run(); else db.transaction(run)();

  // Parents' apps and the cloud copy of each record.
  for (const it of plan.items) {
    if (!it.change) continue;
    try { require('../server/sync/outbox').enqueueStudentSnapshot(db, it.student_id); } catch (_) {}
  }
  return { ok: true, action: plan.action, moved: plan.changing, skipped: plan.skipped, items: plan.items };
}

/** The movement history: what moved, newest first. */
function listMovements(db, { studentId, classId, search, limit } = {}) {
  const where = ["se.event_type = 'movement'"];
  const params = [];
  if (studentId) { where.push('se.student_id = ?'); params.push(Number(studentId)); }
  if (classId) { where.push('s.current_class_id = ?'); params.push(Number(classId)); }
  if (search) {
    const q = `%${String(search).trim()}%`;
    where.push('(s.surname LIKE ? OR s.first_name LIKE ? OR s.index_number LIKE ? OR se.title LIKE ?)');
    params.push(q, q, q, q);
  }
  const n = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);
  return db.prepare(`
    SELECT se.id, se.student_id, se.title, se.description, se.date, se.created_at,
           s.index_number, s.surname, s.first_name, s.status, c.name AS class_name,
           u.full_name AS recorded_by_name
      FROM student_events se
      JOIN students s ON s.id = se.student_id
      LEFT JOIN class_groups c ON c.id = s.current_class_id
      LEFT JOIN users u ON u.id = se.recorded_by
     WHERE ${where.join(' AND ')}
     ORDER BY se.date DESC, se.id DESC
     LIMIT ${n}`).all(...params);
}

/**
 * A single field changed on one pupil (the sheet, the form, the browser):
 * a class or status change becomes a movement. Returns null when the change is
 * neither, so the caller writes it as before.
 */
function movementForField(db, studentId, field, value, { reason, source, inTransaction } = {}) {
  if (field !== 'current_class_id' && field !== 'status') return null;
  const cur = db.prepare('SELECT current_class_id, status, inactive_reason FROM students WHERE id = ?').get(studentId);
  if (!cur) return { ok: false, error: 'Pupil not found' };
  if (field === 'current_class_id') {
    if (value == null || value === '') return null; // clearing a class is not a move
    if (Number(value) === Number(cur.current_class_id)) return { ok: true, moved: 0 };
    if ((cur.status || 'Active') !== 'Active') {
      // A pupil off the roll can still have their class corrected; record it
      // in the register without a promotion/demotion label.
      return applyMovement(db, { action: 'class', studentIds: [studentId], toClassId: value, reason, allowOffRoll: true }, { requireReason: false, source, inTransaction });
    }
    return applyMovement(db, { action: 'class', studentIds: [studentId], toClassId: value, reason }, { requireReason: false, source, inTransaction });
  }
  if (!value || value === (cur.status || 'Active')) return { ok: true, moved: 0 };
  return applyMovement(db, { action: 'status', studentIds: [studentId], status: value, reason: reason ?? cur.inactive_reason }, { requireReason: false, source, inTransaction });
}

module.exports = { planMovement, applyMovement, listMovements, movementForField, ACTIONS };
