// Nickland Edusoft — moving pupils, from every screen that can move one.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The Students Status tab, the Students Sheet and the pupil's form all change
// a pupil's class or status. They used to write the column and nothing else,
// so a class changed on the sheet was invisible to the class register and a
// pupil moved from Basic 1A to Basic 1B in the second term disappeared from
// Basic 1A's first-term lists and report cards. These run the real handlers.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`These tests need Node >= 22.5 for node:sqlite (running ${process.versions.node}).`);
  process.exit(1);
}

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { SCHEMA, runMigrations } = require(path.join(ROOT, 'electron/db/database.js'));
const registerScores = require(path.join(ROOT, 'electron/ipc/scores.js'));
const registerStudents = require(path.join(ROOT, 'electron/ipc/students.js'));
const registerSheet = require(path.join(ROOT, 'electron/ipc/students_sheet.js'));
const enrolment = require(path.join(ROOT, 'electron/ipc/_enrolment.js'));

let pass = 0, fail = 0;
const ck = (n, c) => { c ? pass++ : fail++; console.log((c ? '✓' : '✗') + ' ' + n); };

const db = new DatabaseSync(':memory:');
db.transaction = (fn) => (...a) => {
  if (db.isTransaction) return fn(...a);
  db.exec('BEGIN');
  try { const r = fn(...a); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
};
db.exec(SCHEMA);
runMigrations(db);
db._getResourcePath = () => '';

const handlers = new Map();
const ipc = { handle: (c, f) => handlers.set(c, f), on() {}, once() {}, removeHandler() {}, removeAllListeners() {} };
registerScores(ipc, db);
registerStudents(ipc, db, '/tmp', () => '');
registerSheet(ipc, db);
const call = (ch, args) => handlers.get(ch)(null, args);

db.exec(`
  DELETE FROM class_subjects; DELETE FROM class_groups;
  INSERT INTO class_groups (id, name, short_code, level_category, level_order) VALUES
    (1, 'Basic 1A', 'B1A', 'Primary', 1),
    (2, 'Basic 1B', 'B1B', 'Primary', 1),
    (3, 'Basic 2',  'B2',  'Primary', 2),
    (4, 'Basic 3',  'B3',  'Primary', 3);
  DELETE FROM academic_years; DELETE FROM terms;
  INSERT INTO academic_years (id, label, start_date, end_date, is_current) VALUES (11, '2026/2027', '2026-09-01', '2027-07-31', 1);
  INSERT INTO terms (id, academic_year_id, term_number, label, start_date, end_date, is_current) VALUES
    (111, 11, 1, 'First Term',  '2026-09-01', '2026-12-18', 0),
    (112, 11, 2, 'Second Term', '2027-01-05', '2027-04-01', 1),
    (113, 11, 3, 'Third Term',  '2027-04-20', '2027-07-31', 0);
`);
const ins = db.prepare(`INSERT INTO students (id, index_number, surname, first_name, current_class_id, status) VALUES (?, ?, ?, ?, ?, 'Active')`);
ins.run(1, 'A/1', 'ADJEI', 'AMA', 1);
ins.run(2, 'A/2', 'BOATENG', 'KOFI', 1);
ins.run(3, 'A/3', 'MENSAH', 'ESI', 3);
ins.run(4, 'A/4', 'OWUSU', 'YAW', 4);
// Everyone has been in their class since the year began.
for (const [id, c] of [[1, 1], [2, 1], [3, 3], [4, 4]]) enrolment.recordEnrolment(db, id, c, 11, '2026-09-01');

const roll = (classId, termId) => enrolment.rosterStudents(db, classId, termId, 'id').map(r => r.id).sort().join(',');
const cls = id => db.prepare('SELECT current_class_id c, status FROM students WHERE id = ?').get(id);
const events = id => db.prepare("SELECT title, description FROM student_events WHERE student_id = ? AND event_type = 'movement' ORDER BY id").all(id);

console.log('\n── Preview, then promote and demote ──');
const pv = call('students:movement-preview', { action: 'promote', studentIds: [1, 3, 4] });
const pi = id => pv.items.find(i => i.student_id === id);
ck('preview: Basic 1A promotes to the next LEVEL (Basic 2), not sideways to Basic 1B', pi(1).change && pi(1).to_class === 'Basic 2');
ck('preview: Basic 3 is the top — left, with the reason', !pi(4).change && /top class/.test(pi(4).skip_reason));
ck('preview writes nothing', cls(1).c === 1);
const dm = call('students:movement-preview', { action: 'demote', studentIds: [3, 1] });
ck('demote preview: Basic 2 → the first class of the level below', dm.items.find(i => i.student_id === 3).to_class === 'Basic 1A');
ck('demote preview: the lowest class is left', !dm.items.find(i => i.student_id === 1).change);

console.log('\n── A stream change in the second term (Basic 1A → Basic 1B) ──');
const mv = call('students:move', { action: 'class', studentIds: [2], toClassId: 2, date: '2027-01-10', reason: 'Balancing streams' });
ck('moved', mv.ok && mv.moved === 1 && cls(2).c === 2);
ck('First Term Basic 1A still lists Kofi (lists, rankings, report cards)', roll(1, 111) === '1,2');
ck('First Term Basic 1B does not', roll(2, 111) === '');
ck('Second Term (current) Basic 1B lists him', roll(2, 112) === '2');
ck('Second Term Basic 1A no longer does', roll(1, 112) === '1');
ck('First Term report card prints Basic 1A', enrolment.classForTerm(db, 2, 111) === 1);
ck('the move is on his record with the reason', events(2).some(e => e.title === 'Moved class: Basic 1A → Basic 1B' && e.description === 'Balancing streams'));
ck('and in the audit log', !!db.prepare("SELECT 1 FROM audit_log WHERE action = 'student_movement' AND entity_id = 2").get());

console.log('\n── Many at once ──');
const many = call('students:move', { action: 'class', studentIds: [1, 2, 3], toClassId: 3, date: '2027-01-12' });
ck('three selected, two moved, one already there', many.ok && many.moved === 2 && many.skipped === 1);
ck('Ama and Kofi now in Basic 2', cls(1).c === 3 && cls(2).c === 3);
const back = call('students:move', { action: 'class', studentIds: [1, 2], toClassId: 1, date: '2027-01-12' });
ck('a second move the same day replaces the first (no clutter in the register)', back.ok &&
  db.prepare("SELECT COUNT(*) n FROM student_class_history WHERE student_id = 1 AND enrolled_date = '2027-01-12'").get().n === 1);

console.log('\n── Off the roll and back ──');
const noReason = call('students:move', { action: 'status', studentIds: [3], status: 'Dismissed' });
ck('Dismissed needs a reason', !noReason.ok && /why/i.test(noReason.error));
const off = call('students:move', { action: 'status', studentIds: [3], status: 'Dismissed', reason: 'Repeated misconduct — board decision' });
ck('dismissed', off.ok && cls(3).status === 'Dismissed');
ck('… gone from the current roll', !roll(3, 112).split(',').includes('3'));
ck('… still on the First Term roll she was part of', roll(3, 111).split(',').includes('3'));
ck('… reason on the record', db.prepare('SELECT inactive_reason r FROM students WHERE id = 3').get().r.includes('misconduct'));
const promoteOff = call('students:movement-preview', { action: 'promote', studentIds: [3] });
ck('a pupil off the roll cannot be promoted until reinstated', !promoteOff.items[0].change && /reinstate/.test(promoteOff.items[0].skip_reason));
const re = call('students:move', { action: 'status', studentIds: [3], status: 'Active', toClassId: 4 });
ck('reinstated into another class in one step', re.ok && cls(3).status === 'Active' && cls(3).c === 4);
ck('reinstatement clears the reason', db.prepare('SELECT inactive_reason r FROM students WHERE id = 3').get().r === null);
const grad = call('students:move', { action: 'status', studentIds: [4], status: 'Graduated' });
ck('Graduated needs no reason', grad.ok && cls(4).status === 'Graduated');

console.log('\n── The Students Sheet is the same move ──');
const cell = call('students:sheet-update-cell', { studentId: 1, field: 'current_class_id', value: 2 });
ck('class changed on the sheet', cell.ok && cls(1).c === 2);
ck('… written to the register', enrolment.classForTerm(db, 1, 112) === 2);
ck('… and to the pupil\'s history, marked as moved', events(1).some(e => e.title === 'Moved class: Basic 1A → Basic 1B'));
ck('… while the First Term still has her in Basic 1A', enrolment.classForTerm(db, 1, 111) === 1);
const batch = call('students:sheet-batch-update', { changes: [
  { studentId: 2, field: 'status', value: 'Withdrawn' },
  { studentId: 2, field: 'inactive_reason', value: 'Family moved to Kumasi' },
  { studentId: 2, field: 'other_names', value: 'KWAME' },
] });
ck('sheet batch: status + reason + an ordinary field', batch.ok && cls(2).status === 'Withdrawn'
  && db.prepare('SELECT other_names o FROM students WHERE id = 2').get().o === 'KWAME');
ck('… the withdrawal is on his history', events(2).some(e => e.title === 'Taken off the roll: Withdrawn'));
ck('the sheet refuses a class that is not a number, as before', !call('students:sheet-update-cell', { studentId: 1, field: 'current_class_id', value: 'abc' }).ok);

console.log('\n── The pupil\'s own form ──');
const form = call('students:update', { id: 1, data: { surname: 'ADJEI', first_name: 'AMA', current_class_id: 3, status: 'Active' } });
ck('form save moves the class', form.ok && cls(1).c === 3);
ck('… recorded as a movement', events(1).some(e => e.title === 'Moved class: Basic 1B → Basic 2'));
const same = call('students:update', { id: 1, data: { surname: 'ADJEI', first_name: 'AMA', current_class_id: 3, status: 'Active' } });
const before = events(1).length;
ck('saving the form unchanged records no movement', same.ok && events(1).length === before);

console.log('\n── History ──');
const hist = call('students:movement-history', {});
ck('history lists every movement, newest first', hist.length >= 8 && hist[0].date >= hist[hist.length - 1].date);
ck('history searches by pupil', call('students:movement-history', { search: 'MENSAH' }).every(r => r.surname === 'MENSAH'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
