"""Which pupils were in a class in a given term's academic year — a
translation of ``electron/ipc/_enrolment.js`` (read side only).

``students.current_class_id`` has no year. A past term's class list comes from
the class register (``student_class_history``: one row per pupil per academic
year), which the office application writes when it promotes. The current year
is ``current_class_id`` exactly as before; a future year is its register row
if there is one, else the current class.
"""


def _current_year_id(db):
    t = db.one("SELECT academic_year_id FROM terms WHERE is_current = 1 ORDER BY id DESC LIMIT 1")
    if t and t.get("academic_year_id"):
        return int(t["academic_year_id"])
    y = db.one("SELECT id FROM academic_years WHERE is_current = 1 ORDER BY id DESC LIMIT 1")
    return int(y["id"]) if y else None


def _ordered_years(db):
    rows = db.all("SELECT id, label, start_date FROM academic_years")
    all_dated = bool(rows) and all(r.get("start_date") for r in rows)
    key = (lambda r: (str(r["start_date"]), int(r["id"]))) if all_dated \
        else (lambda r: (str(r.get("label") or ""), int(r["id"])))
    return sorted(rows, key=key)


def year_tense(db, year_id):
    cur = _current_year_id(db)
    if not year_id or not cur or int(year_id) == int(cur):
        return "current"
    ids = [int(r["id"]) for r in _ordered_years(db)]
    if int(year_id) not in ids or cur not in ids:
        return "current"
    return "past" if ids.index(int(year_id)) < ids.index(cur) else "future"


def roster_where(db, term, alias="s"):
    """(sql, params_for(class_id)) for "on the roll of <class> in <term>"."""
    a = alias
    year_id = term.get("academic_year_id") if term else None
    tense = year_tense(db, year_id) if year_id else "current"
    if tense == "current":
        return (f"{a}.current_class_id = %s AND {a}.status = 'Active'",
                lambda class_id: (class_id,))
    row = (f"(SELECT h.class_group_id FROM student_class_history h"
           f" WHERE h.student_id = {a}.id AND h.academic_year_id = %s ORDER BY h.id DESC LIMIT 1)")
    if tense == "future":
        return (f"COALESCE({row}, {a}.current_class_id) = %s AND {a}.status = 'Active'",
                lambda class_id: (year_id, class_id))
    return (f"COALESCE({row}, CASE WHEN NOT EXISTS (SELECT 1 FROM student_class_history h2"
            f" WHERE h2.student_id = {a}.id) THEN {a}.current_class_id ELSE NULL END) = %s"
            f" AND ({a}.status = 'Active' OR EXISTS (SELECT 1 FROM student_class_history h3"
            f" WHERE h3.student_id = {a}.id AND h3.academic_year_id = %s))",
            lambda class_id: (year_id, class_id, year_id))


def class_for_term(db, student, term):
    """The class a pupil was in during ``term``'s academic year (None if not on roll)."""
    year_id = term.get("academic_year_id") if term else None
    tense = year_tense(db, year_id) if year_id else "current"
    if tense == "current":
        return student.get("current_class_id")
    r = db.one("""SELECT class_group_id FROM student_class_history
                   WHERE student_id = %s AND academic_year_id = %s ORDER BY id DESC LIMIT 1""",
               (student["id"], year_id))
    if r and r.get("class_group_id"):
        return int(r["class_group_id"])
    if tense == "future":
        return student.get("current_class_id")
    anyrow = db.one("SELECT 1 AS x FROM student_class_history WHERE student_id = %s LIMIT 1", (student["id"],))
    return None if anyrow else student.get("current_class_id")
