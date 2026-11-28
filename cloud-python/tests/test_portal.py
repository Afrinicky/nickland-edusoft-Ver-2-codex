"""What the service serves, and that a Node-made hash verifies in Python.

Was the parent portal suite. The portal is gone for this release — removed
rather than switched off — so what is left is the part that was never about
parents: the web app being served at the root, client-side routes falling back
to the shell, static assets, nothing shadowing the API, path traversal refused,
and the school-key sync contract.

The scrypt check stays because `portal_auth.verify_password` is still live
code: the Superadmin console signs in through it.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

# Tests opt into the shared development signing secret; production refuses it.
os.environ.setdefault("ALLOW_DEV_SECRET", "1")
# Licences are signed in every suite, so the service boots exactly as it does in
# production rather than down a path only tests take. A FIXED key: a generated
# one would make every run sign differently and a failure impossible to repeat.
os.environ.setdefault("LICENCE_SIGNING_KEY", "drupkjj9JHpGHCss-T0QStTqdmrajb4_uNJK3z7FKqk")
os.environ.setdefault("ALLOW_MEMORY_STORE", "1")

from fastapi.testclient import TestClient
from app.main import create_app
from app.store import MemoryStore
from app import portal_auth as pauth
from app import webapp

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

passed = failed = 0


def ck(name, cond):
    global passed, failed
    cond = bool(cond)
    passed += cond
    failed += (not cond)
    print(("✓" if cond else "✗") + " " + name)


def node_hash(pw):
    """Get a scrypt hash from the REAL Node desktop parents module."""
    code = "console.log(require(process.argv[1]).hashPassword(process.argv[2]))"
    parents = os.path.join(ROOT, "electron", "server", "parents.js")
    out = subprocess.check_output(["node", "-e", code, parents, pw], text=True)
    return out.strip()


def main():
    # Cross-language scrypt: Node-produced hash verifies in Python.
    h = node_hash("pass12")
    ck("Node scrypt hash verifies in Python", pauth.verify_password("pass12", h) is True)
    ck("wrong password rejected", pauth.verify_password("nope", h) is False)

    store = MemoryStore()
    sch = store.create_school(name="Ave Maria School")
    sid = sch["school_id"]
    store.upsert_snapshot(sid, {"entity_type": "parent_auth", "entity_key": "parent:1", "uuid": "u1", "version": 1,
        "payload": {"parent_id": 1, "full_name": "Papa", "phone": "233244123456", "email": "papa@mail.com",
                    "password_hash": h, "is_active": 1, "student_keys": ["student:1"]}})
    store.upsert_snapshot(sid, {"entity_type": "student_snapshot", "entity_key": "student:1", "uuid": "u2", "version": 1,
        "payload": {"student_id": 1, "name": "ANSU MONA", "index_number": "AVE/17/00001", "class_name": "Basic 5",
                    "term": "Third Term", "fees": {"billed": 410, "paid": 150, "balance": 260},
                    "canteen": {"unpaid_days": 3, "amount_owed": 15},
                    "attendance": {"present": 40, "absent": 2, "total": 42},
                    "report": {"term": "Third Term", "subjects": [{"subject": "Mathematics", "total": 82, "grade": "Advanced"}],
                               "average": 78.5, "rank": 3, "number_on_roll": 30, "remarks": "Good work"},
                    "updated_at": "2026-07-30T00:00:00Z"}})
    store.upsert_snapshot(sid, {"entity_type": "receipt", "entity_key": "receipt:FE/26/00001", "uuid": "u3", "version": 1,
        "payload": {"receipt_number": "FE/26/00001", "student_id": 1, "amount": 150, "category": "fees", "payment_method": "Cash", "date": "2026-07-30"}})
    store.upsert_snapshot(sid, {"entity_type": "announcement", "entity_key": "announcement:1", "uuid": "a1", "version": 1,
        "payload": {"id": 1, "title": "PTA Meeting", "body": "Saturday 10am", "audience": "all", "is_active": 1, "created_at": "2026-07-29"}})
    store.upsert_snapshot(sid, {"entity_type": "announcement", "entity_key": "announcement:2", "uuid": "a2", "version": 1,
        "payload": {"id": 2, "title": "Well done", "body": "Great result", "audience": "student", "student_id": 1, "is_active": 1, "created_at": "2026-07-30"}})
    store.upsert_snapshot(sid, {"entity_type": "announcement", "entity_key": "announcement:3", "uuid": "a3", "version": 1,
        "payload": {"id": 3, "title": "Not yours", "body": "Other kid", "audience": "student", "student_id": 99, "is_active": 1, "created_at": "2026-07-30"}})

    c = TestClient(create_app(store))

    # `/legacy` was the hand-written parent page and `/portal` was the parent
    # entrance to the app. Both are gone. Neither 404s, because the app is a
    # single page and every unknown path falls through to its shell — so what
    # is asserted is that no parent surface comes back from either, and that
    # the API behind them answers nothing at all.
    ck("the legacy parent page is gone", "Student Portal" not in c.get("/legacy").text)
    ck("...and the parent entrance serves no parent surface",
       "Student Portal" not in c.get("/portal").text)
    ck("...and the parent API answers nothing",
       c.get("/api/v1/portal/children").status_code == 404)

    r = c.get("/")
    ck("root serves a page", r.status_code == 200 and "<!DOCTYPE HTML>" in r.text[:200].upper())
    if webapp.is_available():
        ck("root serves the web app when one is installed",
           "Nickland Edusoft" in r.text and "Student Portal" not in r.text)
        # Client-side routes have no file of their own — they all get the shell.
        r = c.get("/app/students")
        ck("client-side route falls back to the shell",
           r.status_code == 200 and '<div id="root">' in r.text)
        # Static assets are served, and cached by content hash.
        r = c.get("/manifest.json")
        ck("web manifest served", r.status_code == 200 and "Nickland Edusoft" in r.text)
        # Nothing above may shadow the API.
        r = c.get("/api/v1/staff/nope")
        ck("API still answers under the web app", r.status_code in (401, 404))
        # A traversal attempt must not escape the build directory.
        r = c.get("/../../package.json")
        ck("path traversal is refused", "electron-builder" not in r.text)
    else:
        # With no build installed the root serves the plain site page. It used
        # to serve the legacy parent portal; that page is gone.
        ck("root serves the site page with no build installed",
           "Student Portal" not in r.text)

    r = c.get("/api/v1/portal/schools").json()
    # Thirteen assertions about the parent portal stood here: signing in by
    # phone, the children list, receipts, announcements, the profile update
    # that queued a change for the desktop. The routes they covered were
    # removed with the portal, so the assertions went with them rather than
    # being rewritten to prove that nothing answers.
    #
    # That it answers nothing is asserted above, once, which is the whole of
    # what there is to say about a surface that is not there.

    # sync contract (school key)
    key = sch["api_key"]
    sk = {"x-school-key": key}
    ck("sync ping ok", c.get("/api/v1/sync/ping", headers=sk).json()["ok"])
    push = c.post("/api/v1/sync/push", headers=sk, json={"records": [
        {"uuid": "u9", "entity_type": "student_snapshot", "entity_key": "student:2", "version": 1, "payload": {"student_id": 2, "fees": {"balance": 99}}}]}).json()
    ck("sync push accepts record", push["ok"] and push["accepted"] == ["u9"])
    ck("bad school key -> 401", c.get("/api/v1/sync/ping", headers={"x-school-key": "nope"}).status_code == 401)

    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
