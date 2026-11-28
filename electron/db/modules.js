// Nickland Edusoft — which part of the school each table belongs to.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Permissions in this product are per MODULE — the ten a school's access
// matrix is built from — and the sync engine receives rows, which are per
// TABLE. This is the map between them, and it exists because of a gap between
// what the applier's own documentation claimed and what it did.
//
// ── The gap ─────────────────────────────────────────────────────────────────
//
// `apply_staff.js` states its first rule plainly: re-check the permission,
// because the cloud's copy of a teacher's permissions is a projection that can
// be stale and the receiving database holds the truth. `apply_entry.js` said
// the same thing in its own header — "that is the permission system, re-checked
// against the receiving database on every applied entry" — and did not do it.
//
// That mattered more than an inaccurate comment, because the journal routes
// widened what a credential can do. Before them, a device token could push
// collapsed projections. After them it can write any synced table, and `users`
// and `designation_permissions` are synced tables: a stolen device token could
// have added itself an account with a Proprietor's access.
//
// ── What is enforced, and what is honestly not ──────────────────────────────
//
// Two rules, and the second is the one that closes the hole:
//
//  1. An entry that NAMES an actor must have that actor permitted. The acting
//     user is resolved against the RECEIVING database and their permissions
//     read there, so an account revoked this morning cannot act on an entry
//     stamped last night.
//
//  2. An entry touching accounts or permissions must name one. These are the
//     tables through which access itself is granted, so "the machine says so"
//     is not sufficient authority for them — a named person has to be
//     answerable, and that person must hold settings:edit on the receiving
//     side.
//
// Everything else may arrive unattributed, because plenty of it legitimately
// is: a migration, a restored backup, the one-time adoption of a school that
// existed before any of this. The credential that carried it is already
// administrator-equivalent — a device token is issued only on presenting the
// administrator's own password — so this is a check on what an entry CLAIMS,
// not a claim to defend a school against somebody holding its administrator's
// credentials. Nothing at this layer can do that.

// The ten modules a school's access matrix is built from, and which tables
// belong to each. Grouped the way the access screen groups them, so somebody
// checking whether a table is covered can find it next to its neighbours.
const TABLE_MODULE = {
  // ── Pupils ──
  students: 'students', student_class_history: 'students',
  student_events: 'students', student_transport: 'students',
  parents: 'students', parent_students: 'students',

  // ── Academic work, and the shape of the school year ──
  academic_years: 'academics', terms: 'academics', school_calendar: 'academics',
  class_groups: 'academics', subjects: 'academics', class_subjects: 'academics',
  grading_bands: 'academics', class_score_components: 'academics',
  scores: 'academics', assessment_columns: 'academics', assessment_scores: 'academics',
  student_term_summary: 'academics', student_attendance: 'academics',
  homework: 'academics', homework_submissions: 'academics', lesson_notes: 'academics',
  exam_papers: 'academics', exam_sections: 'academics', exam_questions: 'academics',
  timetable_periods: 'academics', timetable_entries: 'academics',

  // ── Money a parent owes or has paid ──
  fee_templates: 'fees', fee_template_items: 'fees', fee_line_items: 'fees',
  student_bills: 'fees', bill_line_items: 'fees', student_discounts: 'fees',
  payments: 'fees', receipts: 'fees', receipt_templates: 'fees',
  payment_intents: 'fees',
  books_payments: 'fees', student_books: 'fees', student_books_items: 'fees',
  transport_routes: 'fees', transport_stops: 'fees', transport_payments: 'fees',

  canteen_payments: 'canteen', canteen_day_status: 'canteen',

  // ── The people who work here ──
  staff: 'staff', staff_assignments: 'staff', staff_documents: 'staff',
  staff_medical: 'staff', staff_performance: 'staff', staff_training: 'staff',
  staff_attendance: 'staff', staff_activities: 'staff', leave_requests: 'staff',

  staff_salaries: 'payroll',

  // ── The school's own money ──
  income_records: 'finance', expense_records: 'finance',
  budgets: 'finance', budget_items: 'finance',
  inventory_items: 'finance', inventory_movements: 'finance',
  projects: 'finance', welfare_records: 'finance',

  // ── Talking to people ──
  announcements: 'notifications', messages: 'notifications',
  message_threads: 'notifications', notification_templates: 'notifications',
  notification_log: 'notifications',

  // ── The school's own administration ──
  users: 'settings', designations: 'settings', designation_permissions: 'settings',
  user_permission_overrides: 'settings', password_reset_requests: 'settings',
  audit_log: 'settings',
};

// The tables through which ACCESS ITSELF is granted. An entry touching one of
// these must name a person who may grant it; a machine's own credential is not
// enough, because the whole point of the table is to decide what credentials
// are worth.
//
// `audit_log` is deliberately NOT here: it is written by everything, including
// background work that has no user, and refusing an unattributed audit entry
// would lose the trail rather than protect it.
const ACCESS_TABLES = new Set([
  'users', 'designations', 'designation_permissions',
  'user_permission_overrides', 'password_reset_requests',
]);

const ACTION_FOR_OP = { insert: 'create', update: 'edit', delete: 'delete' };

/** The module a table belongs to, or null if nobody classified it. */
function moduleFor(table) {
  return TABLE_MODULE[String(table || '')] || null;
}

function requiresNamedActor(table) {
  return ACCESS_TABLES.has(String(table || ''));
}

/** Tables that cross between machines and are not on the map. Not an error in
 *  itself — the check falls back to `settings`, the most restrictive module —
 *  but something a test reports so the map stays deliberate. */
function unmapped(synced) {
  return (synced || []).filter(t => !TABLE_MODULE[t]);
}

module.exports = {
  TABLE_MODULE, ACCESS_TABLES, ACTION_FOR_OP,
  moduleFor, requiresNamedActor, unmapped,
};
