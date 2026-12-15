// Nickland Edusoft — the class a pupil was in, in the year being looked at.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The defect: a school moved into 2026/2027 without running promotion, and
// the Assessment Compilation sheet for "Basic 1, First Term 2026/2027" listed
// last year's Basic 1. Every roster read `students.current_class_id`, which
// has no year, so every term of every year showed the same pupils in the same
// class. These tests run the real handlers over a real database.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`These tests need Node >= 22.5 for node:sqlite (running ${process.versions.node}).`);
  process.exit(1);
}

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { SCHEMA, runMigrations } = require(path.join(ROOT, 'electron/db/database.js'));
const enrolment = require(path.join(ROOT, 'electron/ipc/_enrolment.js'));
const registerScores = require(path.join(ROOT, 'electron/ipc/scores.js'));
const registerStudents = require(path.join(ROOT, 'electron/ipc/students.js'));
const registerSettings = require(path.join(ROOT, 'electron/ipc/settings.js'));
const reports = require(path.join(ROOT, 'electron/ipc/reports.js'));

let pass = 0, fail = 0;
const ck = (n, c) => { c ? pass++ : fail++; console.log((c ? '✓' : '✗') + ' ' + n); };

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    on() {}, once() {}, removeHandler() {}, removeAllListeners() {},
  };
}

// ENROLMENT_ON_PG=1 with DATABASE_URL runs the same scenario through the
// hosted Postgres adapter (a provisioned, throwaway database) — the rosters
// are plain SQL so the browser host answers them identically.
const onPg = process.env.ENROLMENT_ON_PG === '1' && process.env.DATABASE_URL;
let db;
if (onPg) {
  db = require(path.join(ROOT, 'host/db/neon')).openNeonDatabase(process.env.DATABASE_URL, { schema: process.env.DATABASE_SCHEMA || null, cacheTtlMs: 0 });
  for (const t of ['student_term_summary', 'scores', 'assessment_scores', 'assessment_columns', 'student_class_history', 'students', 'terms', 'academic_years']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_) {}
  }
} else {
  db = new DatabaseSync(':memory:');
  db.transaction = (fn) => (...a) => {
    if (db.isTransaction) return fn(...a);
    db.exec('BEGIN');
    try { const r = fn(...a); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  db.exec(SCHEMA);
  runMigrations(db);
}
db._getResourcePath = () => '';

const ipc = fakeIpcMain();
registerScores(ipc, db);
try { registerStudents(ipc, db, '/tmp', () => ''); } catch (e) { console.log('students register:', e.message); }
try { registerSettings(ipc, db, '/tmp', () => ''); } catch (e) { console.log('settings register:', e.message); }
const call = (ch, args) => ipc.handlers.get(ch)(null, args);

// ── A school: KG 2 → Basic 1 → Basic 2 → Basic 3 (top) ──
const execAll = sql => sql.split(';').map(x => x.trim()).filter(Boolean).forEach(x => db.prepare(x).run());
execAll(`
  DELETE FROM class_subjects;
  DELETE FROM class_groups;
  INSERT INTO class_groups (id, name, short_code, level_category, level_order) VALUES
    (1, 'KG 2', 'KG2', 'KG', 1),
    (2, 'Basic 1', 'BS1', 'Primary', 2),
    (3, 'Basic 2', 'BS2', 'Primary', 3),
    (4, 'Basic 3', 'BS3', 'Primary', 4);
  DELETE FROM academic_years; DELETE FROM terms;
  INSERT INTO academic_years (id, label, start_date, end_date, is_current) VALUES
    (10, '2025/2026', '2025-09-01', '2026-07-31', 0),
    (11, '2026/2027', '2026-09-01', '2027-07-31', 1),
    (12, '2027/2028', '2027-09-01', '2028-07-31', 0);
  INSERT INTO terms (id, academic_year_id, term_number, label, start_date, end_date, is_current) VALUES
    (101, 10, 1, 'First Term',  '2025-09-01', '2025-12-15', 0),
    (102, 10, 2, 'Second Term', '2026-01-05', '2026-04-01', 0),
    (103, 10, 3, 'Third Term',  '2026-04-20', '2026-07-31', 0),
    (111, 11, 1, 'First Term',  '2026-09-01', '2026-12-18', 1),
    (112, 11, 2, 'Second Term', '2027-01-05', '2027-04-01', 0),
    (121, 12, 1, 'First Term',  '2027-09-01', '2027-12-15', 0);
`);
const ins = db.prepare(`INSERT INTO students (id, index_number, surname, first_name, current_class_id, status)
                        VALUES (?, ?, ?, ?, ?, 'Active')`);
// The state the school was in: 2026/2027 is current, nobody was promoted,
// and nothing was ever written to the class register.
ins.run(1, 'AVE/21/00056', 'ABAMBEY', 'EMMANUELLA', 2);
ins.run(2, 'AVE/21/00057', 'ACHEAMPONG', 'RAPHAEL', 2);
ins.run(3, 'AVE/22/00001', 'KG', 'PUPIL', 1);
ins.run(4, 'AVE/19/00001', 'TOP', 'PUPIL', 4);
// Raphael's third-term report said he repeats Basic 1.
execAll(`INSERT INTO student_term_summary (student_id, term_id, class_group_id, promoted_to) VALUES
  (1, 103, 2, 'Basic 2'), (2, 103, 2, 'Basic 1')`);

const names = (classId, termId) =>
  call('scores:assessment-compilation-sheet', { classId, termId }).students.map(s => s.surname).sort().join(',');

console.log('\n── Before promotion: the state the school reported ──');
ck('2025/2026 Basic 1 lists last year\'s Basic 1', names(2, 101) === 'ABAMBEY,ACHEAMPONG');
const st0 = call('students:promotion-status');
ck('the missing promotion is detected', st0.pending === true && st0.target_year.label === '2026/2027' && st0.from_year.label === '2025/2026');

const plan = call('students:promotion-plan', {});
const it = id => plan.items.find(i => i.student_id === id);
ck('plan: Abambey Basic 1 → Basic 2', it(1).action === 'promote' && it(1).to_class_id === 3);
ck('plan: "Promoted To: Basic 1" on the report means Raphael repeats', it(2).action === 'repeat' && it(2).to_class_id === 2);
ck('plan: KG 2 → Basic 1', it(3).action === 'promote' && it(3).to_class_id === 2);
ck('plan: the top class graduates', it(4).action === 'graduate');

console.log('\n── Promote into 2026/2027 ──');
const res = call('students:promote-year', {});
ck('promotion ran', res.ok && res.promoted === 2 && res.repeated === 1 && res.graduated === 1);
ck('2025/2026 Basic 1 still shows who was in Basic 1 THAT year', names(2, 101) === 'ABAMBEY,ACHEAMPONG');
ck('2025/2026 Third Term Basic 1 the same', names(2, 103) === 'ABAMBEY,ACHEAMPONG');
ck('2026/2027 Basic 1 = the promoted KG 2 and the repeater', names(2, 111) === 'ACHEAMPONG,KG');
ck('2026/2027 Basic 2 = Abambey', names(3, 111) === 'ABAMBEY');
ck('2025/2026 Basic 3 still lists the pupil who graduated', names(4, 101) === 'TOP');
ck('2026/2027 Basic 3 is empty — they completed', names(4, 111) === '');
ck('2025/2026 KG 2 still lists the KG pupil', names(1, 101) === 'KG');
ck('promotion is not pending any more', call('students:promotion-status').pending === false);
const again = call('students:promote-year', {});
ck('running promotion again moves nobody', again.ok && again.promoted === 0 && again.graduated === 0);
ck('… Abambey is still in Basic 2', db.prepare('SELECT current_class_id c FROM students WHERE id = 1').get().c === 3);

console.log('\n── Everything that lists a class for a term ──');
ck('class sheet (per subject) follows the year', call('scores:class-sheet', { classId: 2, subjectId: 1, termId: 101 }).students.length === 2);
ck('exam sheet follows the year', call('scores:exam-sheet', { classId: 3, termId: 111 }).students.map(s => s.surname).join() === 'ABAMBEY');
ck('end-of-term results follow the year', call('scores:end-of-term', { classId: 2, termId: 101 }).students.length === 2);
ck('list-for-class follows the year', call('scores:list-for-class', { classId: 2, termId: 101 }).students.length === 2);
const rank = call('scores:rank-class', { classId: 2, termId: 101 });
ck('ranking a past term ranks that year\'s class', rank.ranked === 2);
ck('report card for 2025/2026 says Basic 1', enrolment.withClassForTerm(db, db.prepare('SELECT s.*, c.name class_name FROM students s JOIN class_groups c ON c.id = s.current_class_id WHERE s.id = 1').get(), 101).class_name === 'Basic 1');
ck('report card for 2026/2027 says Basic 2', enrolment.withClassForTerm(db, db.prepare('SELECT s.*, c.name class_name FROM students s JOIN class_groups c ON c.id = s.current_class_id WHERE s.id = 1').get(), 111).class_name === 'Basic 2');
try {
  const card = reports.renderCardHtml(db, () => '', { studentId: 1, termId: 101 });
  ck('printed 2025/2026 report card carries Basic 1', card.ok && /Basic 1/.test(card.html) && !/Basic 2<\//.test(card.html));
} catch (e) { ck('printed report card renders: ' + e.message, false); }
ck('term summary saved for a past term takes that year\'s class', (() => {
  call('scores:save-term-summary', { studentId: 1, termId: 102, teacher_remarks: 'Good' });
  return db.prepare('SELECT class_group_id c FROM student_term_summary WHERE student_id = 1 AND term_id = 102').get().c === 2;
})());

console.log('\n── A pupil admitted this year ──');
const created = registerStudents.createStudent(db, { surname: 'NEW', first_name: 'PUPIL', current_class_id: 2, gender: 'Female' });
ck('admitted', created && created.ok);
ck('… appears in 2026/2027 Basic 1', names(2, 111) === 'ACHEAMPONG,KG,NEW');
ck('… does NOT appear in 2025/2026 Basic 1', names(2, 101) === 'ABAMBEY,ACHEAMPONG');

console.log('\n── Back and forth with the current term ──');
call('settings:set-current-term', 103); // back to 2025/2026 Third Term
ck('back in 2025/2026: Abambey is in Basic 1 again', db.prepare('SELECT current_class_id c FROM students WHERE id = 1').get().c === 2);
ck('… and 2025/2026 Basic 1 lists her', names(2, 103).includes('ABAMBEY'));
ck('… 2026/2027 Basic 2 still lists her (future year, recorded)', names(3, 111) === 'ABAMBEY');
call('settings:set-current-term', 111); // forward again
ck('forward again: Abambey back in Basic 2, not promoted twice', db.prepare('SELECT current_class_id c FROM students WHERE id = 1').get().c === 3);
ck('… KG pupil in Basic 1, not Basic 2', db.prepare('SELECT current_class_id c FROM students WHERE id = 3').get().c === 2);

console.log('\n── Into the next year: promotion happens by itself ──');
call('settings:set-current-term', 121); // 2027/2028
ck('Abambey moved to Basic 3', db.prepare('SELECT current_class_id c FROM students WHERE id = 1').get().c === 4);
ck('2026/2027 Basic 2 still lists her', names(3, 111) === 'ABAMBEY');
ck('2027/2028 Basic 3 lists her', names(4, 121) === 'ABAMBEY');
ck('2025/2026 Basic 1 is unchanged', names(2, 101) === 'ABAMBEY,ACHEAMPONG');

console.log('\n── "They are already in the right classes" ──');
{
  const d2 = new DatabaseSync(':memory:');
  d2.transaction = db.transaction.bind(null);
  d2.transaction = (fn) => (...a) => { d2.exec('BEGIN'); try { const r = fn(...a); d2.exec('COMMIT'); return r; } catch (e) { d2.exec('ROLLBACK'); throw e; } };
  d2.exec(SCHEMA); runMigrations(d2);
  d2.exec(`DELETE FROM academic_years; DELETE FROM terms;
    INSERT INTO academic_years (id, label, is_current) VALUES (10, '2025/2026', 0), (11, '2026/2027', 1);
    INSERT INTO terms (id, academic_year_id, term_number, label, is_current) VALUES (101, 10, 3, 'Third Term', 0), (111, 11, 1, 'First Term', 1);
    INSERT INTO class_groups (id, name, short_code, level_category, level_order) VALUES (91, 'X1', 'X1', 'P', 91), (92, 'X2', 'X2', 'P', 92);
    INSERT INTO students (id, surname, first_name, current_class_id, status) VALUES (1, 'A', 'B', 92, 'Active');
    INSERT INTO student_term_summary (student_id, term_id, class_group_id) VALUES (1, 101, 91);`);
  const p2 = enrolment.promotionPlan(d2, null);
  ck('a pupil already moved by hand (summary shows the old class) is kept', p2.items[0].action === 'keep');
  enrolment.confirmCurrentClasses(d2);
  ck('confirming records the present classes and clears the prompt', enrolment.promotionStatus(d2).pending === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
