// Nickland Edusoft — who wins when two machines changed the same thing.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Until now the answer was one sentence and it was in a document: the desktop
// is the source of truth, so on a clash the desktop wins and the cloud's value
// is written to `sync_conflicts` where somebody can see it
// (ARCHITECTURE-OFFLINE.md §3).
//
// Cloud-first inverts the default, and inverting it uniformly would be wrong in
// both directions at once:
//
//   * Money cannot have two answers. A balance is a balance; a receipt number
//     is on a piece of paper in a parent's hand. One ledger, and the cloud
//     holds it.
//   * A register marked in a classroom at 8am, offline, is not a stale copy of
//     anything. It is the only record of who was there. A rule that let the
//     cloud overwrite it because the cloud is "primary" would lose the morning.
//
// So authority is per module, declared here, in one table, for the reason
// _policy.js gives about permissions: "which rule applies to this" should be a
// line you can look up rather than a handler you have to go and read.
//
// ── What the three verdicts mean ────────────────────────────────────────────
//
//   'cloud'     the cloud's value wins a genuine clash; the local value is
//               recorded in sync_conflicts, never silently dropped
//   'entered'   whichever side actually typed it wins, settled per FIELD by
//               the three-way rule the existing applier already uses
//               (local === incoming → no-op; local === base → apply;
//               otherwise → the authoritative side keeps its value)
//   'append'    there is no such thing as a clash: rows are only ever added.
//               Both sides' rows survive, and the idempotency key is what
//               stops one being added twice.
//
// Nothing here decides whether a change is ALLOWED — that is the permission
// system, re-checked against the receiving database on every applied entry.
// This only decides which of two allowed values stands.

const { SYNCED, FINANCIAL } = require('./sync_tables');

// Money, and the records that compute from it. The cloud is the ledger.
//
// Note this is deliberately wider than FINANCIAL: a bill's line items and a
// pupil's discounts are not payments, but a bill assembled from two machines'
// disagreeing line items is a bill nobody can explain to a parent.
const CLOUD_AUTHORITATIVE = new Set([
  ...FINANCIAL,
  'fee_templates', 'fee_template_items',
  'receipt_templates',
  // Administrative records with a single owner: the office keeps them, and the
  // office is the cloud now.
  'students', 'student_class_history', 'student_transport',
  'staff', 'staff_assignments', 'staff_documents', 'staff_medical',
  'staff_performance', 'staff_training',
  'users', 'designations', 'designation_permissions', 'user_permission_overrides',
  'academic_years', 'terms', 'school_calendar',
  'class_groups', 'subjects', 'class_subjects', 'grading_bands',
  'class_score_components',
  'timetable_periods', 'timetable_entries',
  'exam_papers', 'exam_sections', 'exam_questions',
  'notification_templates',
  'transport_routes', 'transport_stops',
  'inventory_items',
  'parents', 'parent_students',
  'projects', 'welfare_records',
  'password_reset_requests',
]);

// A teacher's own work. Settled per field, where it was entered.
//
// These are the thirteen kinds of change the existing off-LAN path already
// carries, plus the tables behind them — which is not a coincidence: they are
// exactly the records a person creates away from the office, and the reason
// that path needed a three-way rule in the first place.
const ENTERED_WINS = new Set([
  'student_attendance',
  'scores', 'assessment_columns', 'assessment_scores',
  'student_term_summary',
  'homework', 'homework_submissions', 'lesson_notes',
  'leave_requests', 'staff_attendance', 'staff_activities',
  'canteen_day_status',
  'student_events',
]);

// Rows that are only ever added. A log, a ledger entry, a message.
const APPEND_ONLY = new Set([
  'audit_log',
  'messages', 'message_threads',
  'announcements',
  'notification_log',
  'inventory_movements',
  'payments', 'receipts',
  'income_records', 'expense_records',
  'canteen_payments', 'books_payments', 'transport_payments',
]);

/**
 * Who wins for this table.
 *
 * Append-only is checked FIRST, because several of those tables are also
 * financial and the two answers differ: a payment is not a field to be
 * reconciled, it is a row that either exists or does not. Treating it as a
 * field clash is how you end up overwriting one payment with another.
 *
 * An unlisted synced table falls to 'cloud' — never to "whatever arrived
 * last". A table nobody classified must not get the most permissive rule.
 */
function authorityFor(table) {
  const t = String(table || '');
  if (APPEND_ONLY.has(t)) return 'append';
  if (ENTERED_WINS.has(t)) return 'entered';
  if (CLOUD_AUTHORITATIVE.has(t)) return 'cloud';
  return 'cloud';
}

/** Every synced table, with its verdict — for the sync screen and the tests. */
function map() {
  const out = {};
  for (const t of SYNCED) out[t] = authorityFor(t);
  return out;
}

/** Tables that were never explicitly classified and are therefore defaulting.
 *  Not an error — a default that is safe is allowed to be a default — but it
 *  is something a test can report so the list stays deliberate. */
function unclassified() {
  return SYNCED.filter(t =>
    !APPEND_ONLY.has(t) && !ENTERED_WINS.has(t) && !CLOUD_AUTHORITATIVE.has(t));
}

module.exports = {
  authorityFor, map, unclassified,
  CLOUD_AUTHORITATIVE, ENTERED_WINS, APPEND_ONLY,
};
