// The academic calendar: years hold their terms (or semesters), every period
// sits inside its year, and the In Session / On Vacation reading follows the
// dates however they were stored.
//
// Run: node test/calendar.js
process.removeAllListeners('warning');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { SCHEMA, runMigrations } = require(path.join(ROOT, 'electron/db/database.js'));
const calendar = require(path.join(ROOT, 'electron/ipc/_calendar.js'));
const session = require(path.join(ROOT, 'electron/ipc/session.js'));
const registerSettings = require(path.join(ROOT, 'electron/ipc/settings.js'));
require(path.join(ROOT, 'electron/ipc/_security.js')).setCurrentUser(1, 'Administrator');

let pass = 0, fail = 0;
const ck = (n, c, extra) => { c ? pass++ : fail++; console.log((c ? '✓' : '✗') + ' ' + n + (c || extra === undefined ? '' : '  → ' + JSON.stringify(extra))); };

// CALENDAR_ON_PG=1 with DATABASE_URL runs the same checks through the hosted
// Postgres adapter (a provisioned, throwaway database): the browser host
// answers these screens with the same handlers.
const onPg = process.env.CALENDAR_ON_PG === '1' && process.env.DATABASE_URL;
let db;
if (onPg) {
  db = require(path.join(ROOT, 'host/db/neon')).openNeonDatabase(process.env.DATABASE_URL, { schema: process.env.DATABASE_SCHEMA || null, cacheTtlMs: 0 });
  db.exec = sql => sql.split(';').map(x => x.trim()).filter(Boolean).forEach(x => db.prepare(x).run());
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
for (const t of ['school_calendar', 'student_term_summary', 'scores', 'student_class_history', 'students', 'terms', 'academic_years']) {
  try { db.prepare(`DELETE FROM ${t}`).run(); } catch (_) {}
}
try { db.prepare("UPDATE settings SET value = 'auto' WHERE key = 'session_status_mode'").run(); } catch (_) {}

const handlers = new Map();
registerSettings({ handle: (c, f) => handlers.set(c, f), on() {} }, db, '/tmp', () => '');
const call = (ch, a) => handlers.get(ch)(null, a);
const periods = yearId => db.prepare('SELECT * FROM terms WHERE academic_year_id = ? ORDER BY term_number').all(yearId);

// ── Dates read back to one spelling ──
ck('a plain date stays as it is', calendar.normDate('2026-09-08') === '2026-09-08');
ck('a timestamp is read as its date', calendar.normDate('2026-09-08T00:00:00.000Z') === '2026-09-08');
ck('a day-first date is read the Ghanaian way', calendar.normDate('08/09/2026') === '2026-09-08');
ck('nothing is nothing', calendar.normDate('') === null && calendar.normDate(null) === null);

// ── A new year gets its three terms, inside its dates ──
let r = call('settings:save-academic-year', { label: '2025/2026', start_date: '2025-09-01', end_date: '2026-07-31' });
ck('creating a year succeeds', r.ok, r);
const y1 = r.id;
let ps = periods(y1);
ck('it holds three terms', ps.length === 3, ps.length);
ck('named First, Second and Third Term', ps.map(p => p.label).join('|') === 'First Term|Second Term|Third Term', ps.map(p => p.label));
ck('the first starts with the year and the last ends with it', ps[0].start_date === '2025-09-01' && ps[2].end_date === '2026-07-31');
ck('the terms do not overlap and leave a break between them',
  ps[0].end_date < ps[1].start_date && ps[1].end_date < ps[2].start_date, ps.map(p => [p.start_date, p.end_date]));
ck('each term says when school reopens after it', ps[0].reopening_date === ps[1].start_date && ps[1].reopening_date === ps[2].start_date);

// ── Semesters ──
r = call('settings:save-academic-year', { label: '2026/2027', start_date: '2026-09-08', end_date: '2027-07-30', period_system: 'semester' });
ck('a year can start on semesters', r.ok, r);
const y2 = r.id;
ps = periods(y2);
ck('it holds two semesters', ps.length === 2 && ps[1].label === 'Second Semester', ps.map(p => p.label));
ck('the school default follows the last choice', calendar.schoolDefaultSystem(db) === 'semester');

r = call('settings:set-year-system', { yearId: y2, system: 'term', reshape: true });
ck('switching to terms with reshape gives three terms', r.ok && periods(y2).length === 3, r);
ck('…renamed as terms and spread across the year',
  periods(y2).map(p => p.label).join('|') === 'First Term|Second Term|Third Term' && periods(y2)[2].end_date === '2027-07-30');

r = call('settings:set-year-system', { yearId: y2, system: 'semester' });
ck('switching without reshape keeps the three periods, renamed', r.ok && periods(y2).length === 3 && periods(y2)[2].label === 'Third Semester', periods(y2).map(p => p.label));
call('settings:set-year-system', { yearId: y2, system: 'term' });

// ── Every period sits inside its year ──
const t1 = periods(y2)[0];
r = call('settings:save-term', { ...t1, start_date: '2026-08-01' });
ck('a term cannot start before its year', !r.ok && /before 2026\/2027 begins/.test(r.error), r);
r = call('settings:save-term', { ...t1, end_date: '2027-12-01' });
ck('a term cannot end after its year (or run into the next term)', !r.ok, r);
r = call('settings:save-term', { ...t1, end_date: periods(y2)[1].start_date });
ck('a term cannot overlap its neighbour', !r.ok && /overlaps Second Term/.test(r.error), r);
r = call('settings:save-term', { ...t1, end_date: '2026-12-18', vacation_date: '2026-12-18', reopening_date: '2027-01-05' });
ck('a term inside its year saves', r.ok, r);
r = call('settings:save-term', { ...t1, term_number: 2 });
ck('two periods cannot share a number', !r.ok && /already has a period numbered 2/.test(r.error), r);

// ── Years themselves ──
r = call('settings:save-academic-year', { label: '2026/2027', start_date: '2027-09-01', end_date: '2028-07-31' });
ck('two years cannot share a name', !r.ok, r);
r = call('settings:save-academic-year', { label: '2027/2028', start_date: '2027-06-01', end_date: '2028-07-31' });
ck('two years cannot overlap', !r.ok && /overlap 2026\/2027/.test(r.error), r);
const y2row = db.prepare('SELECT * FROM academic_years WHERE id = ?').get(y2);
r = call('settings:save-academic-year', { ...y2row, end_date: '2027-03-01' });
ck('shrinking a year past its terms is refused, naming them', !r.ok && r.needs_fit && /Third Term/.test(r.error), r);
r = call('settings:save-academic-year', { ...y2row, end_date: '2027-06-30', fit: true });
ck('…or the terms are spread across the new dates', r.ok && periods(y2)[2].end_date === '2027-06-30', r);

// ── Adding and removing ──
r = call('settings:add-term', y2);
ck('a fourth term can be added', r.ok && periods(y2).length === 4 && periods(y2)[3].label === 'Fourth Term', r);
const fourth = periods(y2)[3];
ck('…and it still sits inside the year', fourth.end_date <= '2027-06-30' && fourth.start_date > periods(y2)[2].end_date, [periods(y2)[2], fourth]);
r = call('settings:delete-term', fourth.id);
ck('an empty term can be removed', r.ok && periods(y2).length === 3, r);

const second = periods(y2)[1];
const sid = Number(db.prepare(`INSERT INTO students (index_number, first_name, surname, status) VALUES ('X1','Ama','Mensah','Active')`).run().lastInsertRowid);
db.prepare('INSERT INTO student_term_summary (student_id, term_id) VALUES (?, ?)').run(sid, second.id);
r = call('settings:delete-term', second.id);
ck('a term that holds work cannot be removed, and says what it holds', !r.ok && /report summaries/.test(r.error), r);
call('settings:set-current-term', periods(y2)[0].id);
r = call('settings:delete-term', periods(y2)[0].id);
ck('the current term cannot be removed', !r.ok && /current period/.test(r.error), r);

r = call('settings:set-year-system', { yearId: y2, system: 'semester', reshape: true });
ck('reshaping to two semesters is refused when the third term would go but… (third holds nothing, so allowed)', r.ok && periods(y2).length === 2, r);
ck('…the term holding work survived as the Second Semester', periods(y2)[1].id === second.id && periods(y2)[1].label === 'Second Semester');

// Removing from the middle renumbers what is left.
call('settings:set-year-system', { yearId: y1, system: 'term' });
const mid = periods(y1)[1];
call('settings:delete-term', mid.id);
ck('removing a middle term renumbers and renames the rest', periods(y1).map(p => `${p.term_number}:${p.label}`).join('|') === '1:First Term|2:Second Term', periods(y1).map(p => p.label));

// ── The overview the screen reads ──
const ov = call('settings:academic-calendar');
ck('the overview lists years newest first with their system', ov.years[0].label === '2026/2027' && ov.years[0].system === 'semester', ov.years.map(y => [y.label, y.system]));
ck('…and marks which periods already hold work', ov.years[0].periods.find(p => p.id === second.id).in_use === 1);

// ── In session or on vacation, however the dates were stored ──
db.exec('DELETE FROM student_term_summary; DELETE FROM terms; DELETE FROM academic_years;');
db.prepare("INSERT INTO academic_years (id, label, start_date, end_date, is_current) VALUES (10, '2025/2026', '2025-09-01', '2026-07-31', 0), (11, '2026/2027', '2026-09-08', '2027-07-30', 1)").run();
db.prepare(`INSERT INTO terms (academic_year_id, term_number, label, start_date, end_date, reopening_date, is_current) VALUES
  (10, 3, 'Third Term', '2026-04-23', '2026-07-23', NULL, 0),
  (11, 1, 'First Term', '2026-09-08T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '2027-01-05', 1)`).run();
let s = session.sessionStatus(db, new Date('2026-12-15T23:07:00Z'));
ck('a term stored as timestamps still reads In Session on 15 Dec', s.status === 'in_session' && s.term.label === 'First Term' && s.days_to_vacation === 3, s);
db.prepare("UPDATE terms SET start_date = '08/09/2026', end_date = '18/12/2026' WHERE academic_year_id = 11").run();
s = session.sessionStatus(db, new Date('2026-12-15T10:00:00Z'));
ck('…and as day-first dates', s.status === 'in_session', s);
s = session.sessionStatus(db, new Date('2026-12-20T10:00:00Z'));
ck('after the term, on vacation, counting down to the reopening date it gave', s.status === 'vacation' && s.days_to_reopen === 16, s);
db.prepare("UPDATE settings SET value = 'vacation' WHERE key = 'session_status_mode'").run();
s = session.sessionStatus(db, new Date('2026-12-15T10:00:00Z'));
ck('a manual override is reported as manual, beside what the dates say', s.status === 'vacation' && s.source === 'manual' && s.calendar_status === 'in_session', s);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
