// Nickland Edusoft — the online answers, as the screens read them.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
//   node test/online_shapes.mjs
//
// Every one of these was a screen that worked at the office and not online:
// two of them closed the app, and the rest quietly said there was nothing.

import * as shape from '../mobile/src/online_shapes.js';

let pass = 0, fail = 0;
const ck = (name, ok) => { if (ok) { pass++; console.log(`\u2713 ${name}`); } else { fail++; console.log(`\u2717 ${name}`); } };

const sheet = shape.asBroadsheet({ students: [{ student_id: 7, position: 2, subjects: { 8: { total_score: 61 } } }] });
ck('a broadsheet row is known by its pupil', sheet.students[0].id === 7);
ck('...and its marks are where the table looks for them', sheet.students[0].scores[8].total_score === 61);
ck('...and it has its place in the class', sheet.students[0].rank === 2);
ck('a row with no marks yet has an empty set, not nothing',
  Object.keys(shape.asBroadsheet({ students: [{ student_id: 1 }] }).students[0].scores).length === 0);

const card = shape.asReport({ subjects: [], attendance: { present: 23, absent: 7, marked: 32 } });
ck('a report card knows how many days the register was marked', card.attendance.total === 32 && card.attendance.present === 23);
ck('...and one with no register has no attendance to show', !shape.asReport({ subjects: [] }).attendance);
ck("...and the office's own count is left alone",
  shape.asReport({ subjects: [], attendance: { present: 1, total: 4, marked: 9 } }).attendance.total === 4);

const pay = shape.asQuickPay(
  { students: [{ id: 1, today_status: 'paid' }, { id: 2 }, { id: 3 }] },
  { students: [{ id: 2, status: 'absent' }, { id: 3, status: 'present' }] });
ck('quick pay counts the class', pay.totals.on_roll === 3 && pay.totals.paid === 1);
ck('...and knows who is not in school today', pay.totals.absent === 1 && pay.students[1].attendance_status === 'absent');
ck('...and manages without a register', shape.asQuickPay({ students: [{ id: 1 }] }, null).totals.on_roll === 1);

const route = shape.asRoute({ route: { riders: [{ student_name: 'Ama' }] } });
ck('the riders are found inside the route', route.riders.length === 1 && route.riders[0].name === 'Ama');

const periods = [
  { id: 1, label: 'Period 1', start_time: '08:00', end_time: '08:45' },
  { id: 2, label: 'Break', start_time: '08:45', end_time: '09:00', is_break: 1 },
  { id: 3, label: 'Period 2', start_time: '09:00', end_time: '09:45' },
];
const week = shape.asMyWeek({
  has_staff: true, periods,
  days: [{ value: 1, label: 'Monday' }, { value: 2, label: 'Tuesday' }],
  entries: { 1: { 3: { subject_name: 'Science', class_name: 'Basic 4' } } },
});
const monday = week.days[0].periods.filter(p => !p.is_break);
ck("a teacher's week has their lessons in it", monday.length === 1 && monday[0].subject_name === 'Science');
ck('...at the time the bell goes', monday[0].start_time === '09:00' && monday[0].period_label === 'Period 2');
ck('...and a day with none has none', week.days[1].periods.filter(p => !p.is_break).length === 0);
const office = { days: [{ value: 1, periods: [] }], today: null };
ck("the office's own answer is left as it is", shape.asMyWeek(office) === office);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
