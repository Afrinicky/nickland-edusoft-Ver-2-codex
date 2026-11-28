"""Which part of the school each table belongs to — the online half.

  GENERATED FILE. Do not edit by hand.
  Regenerate with:  node scripts/schema-to-postgres.mjs

Rendered from electron/db/modules.js, which is where the map is made and the
reasoning for it is written down. Generated rather than copied, because the two
sides have to refuse the same entries: a drift here means one of them applying
a change to a school's user accounts that the other refused.

Permissions are per module, the ten a school's access matrix is built from, and
the sync engine receives rows, which are per table. This is the map between.
"""

TABLE_MODULE = {
    "academic_years": "academics",
    "announcements": "notifications",
    "assessment_columns": "academics",
    "assessment_scores": "academics",
    "audit_log": "settings",
    "bill_line_items": "fees",
    "books_payments": "fees",
    "budget_items": "finance",
    "budgets": "finance",
    "canteen_day_status": "canteen",
    "canteen_payments": "canteen",
    "class_groups": "academics",
    "class_score_components": "academics",
    "class_subjects": "academics",
    "designation_permissions": "settings",
    "designations": "settings",
    "exam_papers": "academics",
    "exam_questions": "academics",
    "exam_sections": "academics",
    "expense_records": "finance",
    "fee_line_items": "fees",
    "fee_template_items": "fees",
    "fee_templates": "fees",
    "grading_bands": "academics",
    "homework": "academics",
    "homework_submissions": "academics",
    "income_records": "finance",
    "inventory_items": "finance",
    "inventory_movements": "finance",
    "leave_requests": "staff",
    "lesson_notes": "academics",
    "message_threads": "notifications",
    "messages": "notifications",
    "notification_log": "notifications",
    "notification_templates": "notifications",
    "parent_students": "students",
    "parents": "students",
    "password_reset_requests": "settings",
    "payment_intents": "fees",
    "payments": "fees",
    "projects": "finance",
    "receipt_templates": "fees",
    "receipts": "fees",
    "school_calendar": "academics",
    "scores": "academics",
    "staff": "staff",
    "staff_activities": "staff",
    "staff_assignments": "staff",
    "staff_attendance": "staff",
    "staff_documents": "staff",
    "staff_medical": "staff",
    "staff_performance": "staff",
    "staff_salaries": "payroll",
    "staff_training": "staff",
    "student_attendance": "academics",
    "student_bills": "fees",
    "student_books": "fees",
    "student_books_items": "fees",
    "student_class_history": "students",
    "student_discounts": "fees",
    "student_events": "students",
    "student_term_summary": "academics",
    "student_transport": "students",
    "students": "students",
    "subjects": "academics",
    "terms": "academics",
    "timetable_entries": "academics",
    "timetable_periods": "academics",
    "transport_payments": "fees",
    "transport_routes": "fees",
    "transport_stops": "fees",
    "user_permission_overrides": "settings",
    "users": "settings",
    "welfare_records": "finance",
}

# The tables through which ACCESS ITSELF is granted. An entry touching one of
# these must name a person who may grant it; a machine's own credential is not
# authority to change what credentials are worth.
ACCESS_TABLES = frozenset({
    "designation_permissions",
    "designations",
    "password_reset_requests",
    "user_permission_overrides",
    "users",
})

ACTION_FOR_OP = {"insert": "create", "update": "edit", "delete": "delete"}


def module_for(table):
    """The module a table belongs to, or None if nobody classified it."""
    return TABLE_MODULE.get(str(table or ""))


def requires_named_actor(table):
    return str(table or "") in ACCESS_TABLES
