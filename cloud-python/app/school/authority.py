"""Who wins when two machines changed the same thing — the online half.

  GENERATED FILE. Do not edit by hand.
  Regenerate with:  node scripts/schema-to-postgres.mjs

Rendered from electron/db/authority.js, which is where the decision is
made and documented. This is a twin, and a twin maintained by hand is a twin
that drifts: a drift here means the two sides resolve the same clash
differently, so a bill ends up with two answers that each machine is certain
of. Hence generated.

The three verdicts:

  "cloud"     the cloud's value wins a genuine clash; the other side's value is
              recorded in sync_conflicts, never silently dropped
  "entered"   whichever side actually typed it wins, settled per field by the
              three-way rule; on a true clash the receiver keeps its own and
              records what arrived
  "append"    rows are only ever added, so there is no clash to settle. The
              idempotency key is what stops one being added twice.

Nothing here decides whether a change is ALLOWED — that is the permission
system, re-checked against the receiving database on every applied entry.
This only decides which of two allowed values stands.
"""

CLOUD_AUTHORITATIVE = frozenset({
    "academic_years",
    "bill_line_items",
    "budget_items",
    "budgets",
    "class_groups",
    "class_score_components",
    "class_subjects",
    "designation_permissions",
    "designations",
    "exam_papers",
    "exam_questions",
    "exam_sections",
    "fee_line_items",
    "fee_template_items",
    "fee_templates",
    "grading_bands",
    "inventory_items",
    "notification_templates",
    "parent_students",
    "parents",
    "password_reset_requests",
    "payment_intents",
    "projects",
    "receipt_templates",
    "school_calendar",
    "staff",
    "staff_assignments",
    "staff_documents",
    "staff_medical",
    "staff_performance",
    "staff_salaries",
    "staff_training",
    "student_bills",
    "student_books",
    "student_books_items",
    "student_class_history",
    "student_discounts",
    "student_transport",
    "students",
    "subjects",
    "terms",
    "timetable_entries",
    "timetable_periods",
    "transport_routes",
    "transport_stops",
    "user_permission_overrides",
    "users",
    "welfare_records",
})

ENTERED_WINS = frozenset({
    "assessment_columns",
    "assessment_scores",
    "canteen_day_status",
    "homework",
    "homework_submissions",
    "leave_requests",
    "lesson_notes",
    "scores",
    "staff_activities",
    "staff_attendance",
    "student_attendance",
    "student_events",
    "student_term_summary",
})

APPEND_ONLY = frozenset({
    "announcements",
    "audit_log",
    "books_payments",
    "canteen_payments",
    "expense_records",
    "income_records",
    "inventory_movements",
    "message_threads",
    "messages",
    "notification_log",
    "payments",
    "receipts",
    "transport_payments",
})

# Every table that crosses between machines, from electron/db/sync_tables.js.
# The union of the three sets above is exactly that list, by construction: the
# map is built by walking it.
SYNCED = CLOUD_AUTHORITATIVE | ENTERED_WINS | APPEND_ONLY

FINANCIAL = frozenset({
    "bill_line_items",
    "books_payments",
    "budget_items",
    "budgets",
    "canteen_payments",
    "expense_records",
    "fee_line_items",
    "income_records",
    "payment_intents",
    "payments",
    "receipts",
    "staff_salaries",
    "student_bills",
    "student_discounts",
    "transport_payments",
})


def authority_for(table):
    """Who wins for this table.

    Append-only is checked FIRST, because several of those tables are also
    financial and the two answers differ: a payment is not a field to be
    reconciled, it is a row that either exists or does not.

    An unlisted table falls to "cloud" — never to "whatever arrived last". A
    table nobody classified must not get the most permissive rule.
    """
    t = str(table or "")
    if t in APPEND_ONLY:
        return "append"
    if t in ENTERED_WINS:
        return "entered"
    return "cloud"


def summary():
    """Every classified table with its verdict, for the tests."""
    out = {}
    for t in CLOUD_AUTHORITATIVE:
        out[t] = "cloud"
    for t in ENTERED_WINS:
        out[t] = "entered"
    for t in APPEND_ONLY:
        out[t] = "append"
    return out
