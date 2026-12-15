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


# ── writing: a movement made online ────────────────────────────────────────
# The same record the office application's _movement.js keeps: the class
# register dated the day of the move (so earlier terms keep the class the
# pupil was in) and a line on the pupil's history.

def _today():
    import datetime
    return datetime.date.today().isoformat()


def _record_move(db, student_id, from_class, to_class, year_id, when):
    latest = db.one("""SELECT id, class_group_id, enrolled_date FROM student_class_history
                        WHERE student_id = %s AND academic_year_id = %s
                        ORDER BY COALESCE(enrolled_date, '') DESC, id DESC LIMIT 1""",
                    (student_id, year_id))
    if not latest:
        if from_class and int(from_class) != int(to_class):
            db.run("""INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
                      VALUES (%s, %s, %s, NULL)""", (student_id, from_class, year_id))
    else:
        if int(latest["class_group_id"]) == int(to_class):
            return
        if str(latest.get("enrolled_date") or "") >= when:
            db.run("UPDATE student_class_history SET class_group_id = %s WHERE id = %s", (to_class, latest["id"]))
            return
    db.run("""INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
              VALUES (%s, %s, %s, %s)""", (student_id, to_class, year_id, when))


def record_movement(db, actor, student_id, *, from_class=None, to_class=None,
                    from_status=None, to_status=None, reason=None):
    """Call AFTER the students row has been written. Never raises."""
    try:
        when = _today()
        year_id = _current_year_id(db)
        names = {}
        for cid in (from_class, to_class):
            if cid:
                c = db.one("SELECT name FROM class_groups WHERE id = %s", (cid,))
                names[cid] = c["name"] if c else str(cid)
        title = None
        if to_class and from_class != to_class:
            if year_id:
                _record_move(db, student_id, from_class, to_class, year_id, when)
            title = f"Moved class: {names.get(from_class, 'no class')} → {names.get(to_class)}"
        if to_status and to_status != (from_status or "Active"):
            if year_id and to_status != "Active" and from_class:
                has = db.one("SELECT 1 AS x FROM student_class_history WHERE student_id = %s AND academic_year_id = %s",
                             (student_id, year_id))
                if not has:
                    db.run("""INSERT INTO student_class_history (student_id, class_group_id, academic_year_id, enrolled_date)
                              VALUES (%s, %s, %s, NULL)""", (student_id, from_class, year_id))
            title = (f"Reinstated (was {from_status})" if to_status == "Active"
                     else "Suspended" if to_status == "Suspended"
                     else "Graduated" if to_status == "Graduated"
                     else f"Taken off the roll: {to_status}")
        if title:
            db.run("""INSERT INTO student_events (student_id, event_type, title, description, date, recorded_by)
                      VALUES (%s, 'movement', %s, %s, %s, %s)""",
                   (student_id, title, reason or None, when, (actor or {}).get("user_id")))
    except Exception:  # the pupil's own save must never fail because of the history
        pass
