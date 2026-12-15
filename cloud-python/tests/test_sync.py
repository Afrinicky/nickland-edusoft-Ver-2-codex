"""Two-way synchronisation, against a real Postgres school.

    DATABASE_URL=... python3 tests/test_sync.py

The online half of what test/sync_engine.js proves offline. That suite stands up
two SQLite databases and runs the engine between them; this one provisions a
real school schema and does to it what a desktop does — pushes a morning's
journal entries, pulls the cloud's own, and checks each property that failing
would be silent about:

    identity     the seed has the SAME derived ids here as on the desktop
    capture      a write made in the cloud is journalled, in a person's name
    references   a payment lands against the right pupil, not pupil 41
    dependencies an entry arriving before what it depends on waits
    idempotency  the same batch twice does not take the money twice
    authority    a fee bill keeps the cloud's figure; a register does not
    fan-out      a machine is not handed its own change, and a second one is
    routes       the HTTP surface a desktop actually calls

The identity check is the one worth reading twice. Both databases seed
themselves, independently, and if they disagree about which row "Pre-Nursery"
is then every pupil references a class the other side has never heard of and
nothing syncs at all. So the expected value is recomputed here from the
algorithm — not read back from the database — and compared.
"""
import hashlib
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("ALLOW_DEV_SECRET", "1")
os.environ.setdefault("LICENCE_SIGNING_KEY", "drupkjj9JHpGHCss-T0QStTqdmrajb4_uNJK3z7FKqk")
os.environ.setdefault("PLATFORM_ADMIN_KEY", "a-platform-key-long-enough-to-count")
os.environ.setdefault("EDUSOFT_QUIET_BOOT", "1")

PASS = FAIL = 0


def ck(name, condition, extra=None):
    global PASS, FAIL
    if condition:
        PASS += 1
        print("✓ " + name)
    else:
        FAIL += 1
        print("✗ " + name)
        if extra is not None:
            print("    " + repr(extra))


# The desktop's derived seed identity, recomputed rather than trusted.
# electron/db/seed_identity.js — any divergence here and the two halves of the
# platform disagree about which row is which.
def seed_uid(table, parts):
    material = "|".join([str(table)] + ["\u0000" if p is None else str(p) for p in parts])
    h = hashlib.sha256(material.encode("utf-8")).hexdigest()
    variant = hex((int(h[16], 16) & 0x3) | 0x8)[2:]
    return "-".join([h[0:8], h[8:12], "8" + h[13:16], variant + h[17:20], h[20:32]])


def entry(table, op, record_uid, after=None, before=None, refs=None, **extra):
    """One wire entry, shaped exactly as electron/server/sync/wire.js encodes."""
    e = {
        "entry_uid": uuid.uuid4().hex,
        "record_uid": record_uid,
        "table": table,
        "op": op,
        "after": after, "before": before, "refs": refs or {},
        "device_id": extra.get("device", "office-pc"),
        "actor_uid": extra.get("actor_uid"),
        "txn_id": extra.get("txn_id"),
        "source": "ipc",
        "idempotency_key": extra.get("idempotency_key"),
        "happened_at": extra.get("happened_at", "2026-01-14 08:30:00"),
    }
    return e


def main():
    if not os.environ.get("DATABASE_URL"):
        print("DATABASE_URL is not set — this suite needs a real database.")
        if os.environ.get("EDUSOFT_REQUIRE_PG") == "1":
            print("\n0 passed, 1 failed")
            return 1
        return 0

    from app.school import db as sdb
    from app.school import sync as sync_lib
    from app.school import authority

    tag = uuid.uuid4().hex[:8]
    school_id = f"synced-{tag}"
    sdb.provision(school_id)
    db = sdb.SchoolDb(school_id)
    DESK = f"office-pc-{tag}"

    # ── identity ──────────────────────────────────────────────────────────
    print("\n── the seed has one identity, on every machine ──")
    row = db.one("SELECT name, record_uid FROM class_groups ORDER BY level_order LIMIT 1")
    ck("a seeded class carries the identity the desktop computes for it",
       row and row["record_uid"] == seed_uid("class_groups", [row["name"]]),
       row)
    desig = db.one("SELECT name, record_uid FROM designations WHERE name = 'Proprietor'")
    ck("...and so does a designation",
       desig and desig["record_uid"] == seed_uid("designations", ["Proprietor"]))
    subject = db.one("SELECT name, record_uid FROM subjects ORDER BY id LIMIT 1")
    ck("...and a subject", subject and subject["record_uid"] == seed_uid("subjects", [subject["name"]]))
    ck("every seeded class has an identity at all",
       db.value("SELECT COUNT(*) FROM class_groups WHERE record_uid IS NULL") == 0)
    ck("the seed is not journalled — a new machine's first pull is not 252 no-ops",
       db.value("SELECT COUNT(*) FROM sync_journal") == 0,
       db.value("SELECT COUNT(*) FROM sync_journal"))

    # ── capture ───────────────────────────────────────────────────────────
    print("\n── a write made in the cloud is journalled ──")
    db.actor_id = None
    user_id = db.insert("users", {
        "username": f"head{tag}", "password_hash": "x", "full_name": "Grace Adjei",
        "designation_id": 1, "is_active": 1})
    db.actor_id = user_id
    class_id = db.insert("class_groups", {
        "name": f"Special {tag}", "short_code": "SP", "level_category": "primary",
        "level_order": 98})
    captured = db.one("SELECT * FROM sync_journal WHERE table_name = 'class_groups' ORDER BY seq DESC LIMIT 1")
    ck("the insert produced one entry", captured and captured["op"] == "insert")
    ck("...naming the person who made it", captured and captured["user_id"] == user_id,
       captured and captured["user_id"])
    ck("...and saying it was made in the cloud", captured and captured["source"] == "cloud")
    ck("...with the row itself, so it can be replayed",
       captured and json.loads(captured["after_json"]).get("name") == f"Special {tag}")
    ck("...and the row's identity, allocated by the cloud",
       captured and captured["record_uid"] and len(captured["record_uid"]) == 36)

    db.run("UPDATE class_groups SET capacity = 30 WHERE id = %s", (class_id,))
    upd = db.one("SELECT * FROM sync_journal WHERE table_name = 'class_groups' AND op = 'update' ORDER BY seq DESC LIMIT 1")
    ck("an update is journalled with BOTH images, so a clash can be judged",
       upd and json.loads(upd["before_json"]).get("capacity") is None
       and json.loads(upd["after_json"]).get("capacity") == 30)

    db.run("DELETE FROM class_groups WHERE id = %s", (class_id,))
    dele = db.one("SELECT * FROM sync_journal WHERE table_name = 'class_groups' AND op = 'delete' ORDER BY seq DESC LIMIT 1")
    ck("a deletion is journalled with what the row held — a tombstone that can be explained",
       dele and json.loads(dele["before_json"]).get("name") == f"Special {tag}")

    # ── a morning pushed up from a desktop ────────────────────────────────
    print("\n── a desktop pushes its morning ──")
    class_uid = row["record_uid"]
    pupil_uid = str(uuid.uuid4())
    pupil = entry("students", "insert", pupil_uid, device=DESK, after={
        "id": 41, "surname": "Mensah", "first_name": "Akosua",
        "index_number": f"ADM-{tag}", "current_class_id": 1, "status": "active",
    }, refs={"current_class_id": {"table": "class_groups", "uid": class_uid}})

    res = sync_lib.accept(db, [pupil], device=DESK)
    ck("the pupil is accepted", res["ok"] and pupil["entry_uid"] in res["accepted"], res)
    her = db.one("SELECT id, first_name, current_class_id FROM students WHERE record_uid = %s", (pupil_uid,))
    ck("...and is here", her and her["first_name"] == "Akosua")
    ck("...in the class the desktop meant, found by uid rather than by integer 1",
       her and her["current_class_id"] == db.value(
           "SELECT id FROM class_groups WHERE record_uid = %s", (class_uid,)))
    ck("...and NOT with the desktop's own id 41, which belongs to somebody else here",
       her and her["id"] != 41 or db.value("SELECT COUNT(*) FROM students") == 1)

    payment_uid = str(uuid.uuid4())
    payment = entry("payments", "insert", payment_uid, device=DESK, after={
        "id": 318, "student_id": 41, "term_id": 2, "amount": 450,
        "payment_date": "2026-01-14", "payment_method": "Cash",
        "receipt_number": f"RCT-{tag}",
    }, refs={
        "student_id": {"table": "students", "uid": pupil_uid},
        "term_id": {"table": "terms", "uid": db.value(
            "SELECT record_uid FROM terms ORDER BY id LIMIT 1")},
    }, idempotency_key=f"idem-{tag}-1")

    res = sync_lib.accept(db, [payment], device=DESK)
    paid = db.one("SELECT p.amount, s.first_name FROM payments p"
                  " JOIN students s ON s.id = p.student_id WHERE p.record_uid = %s", (payment_uid,))
    ck("a payment taken offline arrives", paid is not None, res)
    ck("...filed against Akosua, as the CLOUD numbers her",
       paid and float(paid["amount"]) == 450 and paid["first_name"] == "Akosua", paid)

    # ── dependency order ──────────────────────────────────────────────────
    print("\n── an entry that arrives before what it depends on ──")
    late_pupil_uid = str(uuid.uuid4())
    early_payment_uid = str(uuid.uuid4())
    early = entry("payments", "insert", early_payment_uid, device=DESK, after={
        "student_id": 42, "term_id": 2, "amount": 200,
        "payment_date": "2026-01-15", "payment_method": "Cash",
        "receipt_number": f"RCT-{tag}-2",
    }, refs={
        "student_id": {"table": "students", "uid": late_pupil_uid},
        "term_id": {"table": "terms", "uid": db.value("SELECT record_uid FROM terms ORDER BY id LIMIT 1")},
    }, idempotency_key=f"idem-{tag}-2")

    first = sync_lib.accept(db, [early], device=DESK)
    ck("the payment is not applied, and not thrown away",
       early["entry_uid"] in first["deferred"] and early["entry_uid"] not in first["accepted"],
       first)
    ck("...so there is no payment against nobody",
       db.value("SELECT COUNT(*) FROM payments WHERE record_uid = %s", (early_payment_uid,)) == 0)

    late = entry("students", "insert", late_pupil_uid, device=DESK, after={
        "surname": "Boateng", "first_name": "Kwame",
        "index_number": f"ADM-{tag}-2", "current_class_id": 1, "status": "active",
    }, refs={"current_class_id": {"table": "class_groups", "uid": class_uid}})
    second = sync_lib.accept(db, [late], device=DESK)
    ck("the pupil arrives", late["entry_uid"] in second["accepted"])
    landed = db.one("SELECT p.amount, s.first_name FROM payments p"
                    " JOIN students s ON s.id = p.student_id WHERE p.record_uid = %s",
                    (early_payment_uid,))
    ck("...and the payment that was waiting applies itself, to the right boy",
       landed and float(landed["amount"]) == 200 and landed["first_name"] == "Kwame", landed)
    ck("...and the inbox is empty again",
       db.value("SELECT COUNT(*) FROM sync_inbox") == 0)

    # ── idempotency ───────────────────────────────────────────────────────
    print("\n── the same batch twice ──")
    before_count = db.value("SELECT COUNT(*) FROM payments")
    before_sum = float(db.value("SELECT COALESCE(SUM(amount), 0) FROM payments") or 0)
    again = sync_lib.accept(db, [payment, early], device=DESK)
    ck("the cloud takes them without complaint", again["ok"] and len(again["accepted"]) == 2)
    ck("...and the school has not been paid twice",
       db.value("SELECT COUNT(*) FROM payments") == before_count
       and float(db.value("SELECT COALESCE(SUM(amount), 0) FROM payments")) == before_sum,
       (before_count, before_sum, db.value("SELECT COUNT(*) FROM payments")))

    # The sharper case: the same payment re-journalled under a NEW entry id and
    # a new record id, which is what a machine restored from a backup produces.
    # The entry id cannot catch that; the derived idempotency key can.
    reborn = entry("payments", "insert", str(uuid.uuid4()), device=DESK, after={
        "student_id": 41, "term_id": 2, "amount": 450,
        "payment_date": "2026-01-14", "payment_method": "Cash",
        "receipt_number": f"RCT-{tag}-restored",
    }, refs={
        "student_id": {"table": "students", "uid": pupil_uid},
        "term_id": {"table": "terms", "uid": db.value("SELECT record_uid FROM terms ORDER BY id LIMIT 1")},
    }, idempotency_key=f"idem-{tag}-1")
    sync_lib.accept(db, [reborn], device=DESK)
    ck("...nor by the same payment arriving under a new entry id",
       db.value("SELECT COUNT(*) FROM payments") == before_count,
       db.value("SELECT COUNT(*) FROM payments"))

    # ── authority ─────────────────────────────────────────────────────────
    print("\n── two machines changed the same thing ──")
    ck("a fee bill is cloud-authoritative", authority.authority_for("student_bills") == "cloud")
    ck("a register is settled where it was entered",
       authority.authority_for("student_attendance") == "entered")
    ck("a payment is a row, never a field to reconcile",
       authority.authority_for("payments") == "append")
    ck("an unclassified table falls to the cloud, not to whatever arrived last",
       authority.authority_for("something_nobody_wrote_down") == "cloud")

    bill_uid = str(uuid.uuid4())
    db.actor_id = user_id
    db.run("""INSERT INTO student_bills (student_id, term_id, total_billed, total_paid, balance, status, record_uid)
              VALUES (%s, 2, 1500, 0, 1500, 'unpaid', %s)""", (her["id"], bill_uid))
    clash = entry("student_bills", "update", bill_uid, device=DESK,
                  before={"total_billed": 1000}, after={"total_billed": 1200},
                  refs={"student_id": {"table": "students", "uid": pupil_uid}})
    sync_lib.accept(db, [clash], device=DESK)
    ck("the bill keeps the cloud's figure, because a bill has one ledger",
       float(db.value("SELECT total_billed FROM student_bills WHERE record_uid = %s", (bill_uid,))) == 1500,
       db.value("SELECT total_billed FROM student_bills WHERE record_uid = %s", (bill_uid,)))
    recorded = db.one("""SELECT * FROM sync_conflicts
                          WHERE entity_type = 'student_bills' AND field = 'total_billed'""")
    ck("...and the figure that lost is written down, not lost",
       recorded and "1200" in str(recorded["local_value"]) + str(recorded["cloud_value"]),
       recorded)

    mark_uid = str(uuid.uuid4())
    db.run("""INSERT INTO student_attendance (student_id, date, status, term_id, record_uid)
              VALUES (%s, '2026-01-20', 'absent', 2, %s)""", (her["id"], mark_uid))
    marked = entry("student_attendance", "update", mark_uid, device=DESK,
                   before={"status": "present"}, after={"status": "late"},
                   refs={"student_id": {"table": "students", "uid": pupil_uid}})
    sync_lib.accept(db, [marked], device=DESK)
    ck("a register entry is not overwritten by one made elsewhere — the receiver keeps its own",
       db.value("SELECT status FROM student_attendance WHERE record_uid = %s", (mark_uid,)) == "absent")
    ck("...and what arrived is on the conflict list",
       db.value("""SELECT COUNT(*) FROM sync_conflicts
                    WHERE entity_type = 'student_attendance' AND field = 'status'""") >= 1)

    # ── tombstones ────────────────────────────────────────────────────────
    print("\n── a deletion crosses ──")
    ann_uid = str(uuid.uuid4())
    db.run("""INSERT INTO announcements (title, body, audience, created_by, record_uid)
              VALUES ('Sports day', 'Friday', 'all', %s, %s)""", (user_id, ann_uid))
    gone = entry("announcements", "delete", ann_uid, device=DESK,
                 before={"title": "Sports day", "body": "Friday"})
    sync_lib.accept(db, [gone], device=DESK)
    ck("the row is removed",
       db.value("SELECT COUNT(*) FROM announcements WHERE record_uid = %s", (ann_uid,)) == 0)
    ck("...with what it held recorded, so a deletion is answerable for",
       db.value("""SELECT COUNT(*) FROM sync_conflicts
                    WHERE change_type = 'sync:delete' AND entity_type = 'announcements'""") >= 1)

    # ── fan-out ───────────────────────────────────────────────────────────
    print("\n── who is told what ──")
    page = sync_lib.serve(db, since="0", device=DESK)
    ck("the desktop is not handed its own work back",
       all(e["device_id"] != DESK for e in page["entries"]),
       [e["device_id"] for e in page["entries"]][:5])
    ck("...but is told what the cloud did", any(e["source"] == "cloud" for e in page["entries"]))
    ck("...with every reference named by uid, so it can be applied on the other side",
       all(isinstance(e["refs"], dict) for e in page["entries"]))

    other = sync_lib.serve(db, since="0", device="a-second-office-pc")
    ck("a second machine in the school IS told about the first one's morning",
       any(e["device_id"] == DESK for e in other["entries"]),
       f"{len(other['entries'])} entries")
    ck("...and the cursor moves, so a pull can resume",
       int(other["cursor"]) > 0, other["cursor"])
    nothing = sync_lib.serve(db, since=other["cursor"], device="a-second-office-pc")
    ck("...and a pull from the end of the journal is empty rather than an error",
       nothing["ok"] and nothing["entries"] == [])

    recorded_device = db.one("SELECT * FROM sync_devices WHERE device_id = %s", (DESK,))
    ck("the school can be told which of its machines is behind, without asking it",
       recorded_device and recorded_device["last_push_at"] and recorded_device["last_pull_at"],
       recorded_device)

    # ── refusals ──────────────────────────────────────────────────────────
    print("\n── what it will not do ──")
    stolen = entry("api_tokens", "insert", str(uuid.uuid4()), device=DESK,
                   after={"token_hash": "mine", "subject_type": "staff"})
    sync_lib.accept(db, [stolen], device=DESK)
    ck("a device credential cannot be synced, whatever asks",
       db.value("SELECT COUNT(*) FROM api_tokens WHERE token_hash = 'mine'") == 0)
    nonsense = entry('students"; DROP TABLE students; --', "insert", str(uuid.uuid4()),
                     device=DESK, after={"surname": "nobody"})
    sync_lib.accept(db, [nonsense], device=DESK)
    ck("a table name that is not a table is refused, not interpolated",
       db.value("SELECT COUNT(*) FROM students") >= 2)

    # ── the routes a desktop actually calls ───────────────────────────────
    print("\n── over HTTP, as the desktop reaches it ──")
    from fastapi.testclient import TestClient
    from app.main import create_app

    app = create_app()
    client = TestClient(app)
    # The school is registered in the platform registry under the SAME id its
    # schema was provisioned with, so the key the desktop signs in with reaches
    # the database this suite has been filling.
    store = app.state.store
    created = store.create_school(name="Synced School", school_id=school_id)
    headers = {"x-school-key": created["api_key"]}

    r = client.get("/api/v1/sync/journal?since=0", headers=headers)
    body = r.json()
    ck("a desktop can pull the journal", r.status_code == 200 and body.get("ok"), body)
    ck("...and gets entries with their references", isinstance(body.get("entries"), list)
       and len(body["entries"]) > 0)

    pushed_uid = str(uuid.uuid4())
    push = entry("announcements", "insert", pushed_uid, device="over-http", after={
        "title": "Over HTTP", "body": "pushed", "audience": "all",
    })
    r = client.post("/api/v1/sync/journal", headers=headers, json={"entries": [push]})
    body = r.json()
    ck("...and can push its own", r.status_code == 200 and push["entry_uid"] in (body.get("accepted") or []),
       body)
    ck("...which lands in the school's database",
       db.value("SELECT COUNT(*) FROM announcements WHERE record_uid = %s", (pushed_uid,)) == 1)

    r = client.post("/api/v1/sync/journal", headers=headers, json={"entries": "not a list"})
    ck("a malformed push is refused rather than half-applied", r.status_code == 400)

    r = client.get("/api/v1/sync/journal?since=0")
    ck("and none of it without a key", r.status_code in (401, 403, 422))

    r = client.get("/api/v1/sync/journal/status", headers=headers)
    body = r.json()
    ck("the sync screen can ask the cloud how things stand",
       r.status_code == 200 and body.get("ok") and body.get("journal_entries", 0) > 0, body)
    ck("...including what is parked and what is in conflict",
       "parked" in body and body.get("conflicts", 0) >= 1, body)

    # ── numbers a school hands to a person ────────────────────────────────
    print("\n── blocks of receipt numbers ──")
    from app.school import leases as lease_lib

    start = lease_lib.status(db)["receipt"]
    first = lease_lib.grant(db, "receipt", 500, device=DESK)
    ck("a machine is granted a block of receipt numbers",
       first["ok"] and first["from"] == start and first["to"] == start + 499, first)

    second = lease_lib.grant(db, "receipt", 500, device="a-second-office-pc")
    ck("...and a second machine gets a different block, not the same one",
       second["from"] == first["to"] + 1, (first, second))

    # The point of carving blocks off the school's own counter: the cloud
    # cannot then issue a number it has already given away.
    ck("...and the cloud's own next number is past both blocks",
       lease_lib.status(db)["receipt"] == second["to"] + 1,
       lease_lib.status(db)["receipt"])

    admission = lease_lib.grant(db, "admission", device=DESK)
    ck("admission numbers are leased the same way", admission["ok"] and admission["size"] == 100)
    ck("...and nothing else is", lease_lib.grant(db, "pupil_names")["ok"] is False)
    huge = lease_lib.grant(db, "receipt", 999999)
    ck("...and a block has a ceiling, so one machine cannot take the century",
       huge["size"] == 5000, huge["size"])

    r = client.post("/api/v1/sync/lease", headers=headers, json={"kind": "receipt", "size": 10})
    body = r.json()
    ck("a desktop can ask for one over HTTP",
       r.status_code == 200 and body.get("ok") and body.get("size") == 10, body)
    r = client.post("/api/v1/sync/lease", headers=headers, json={"kind": "nonsense"})
    ck("...and asking for something that is not a kind of number is refused",
       r.status_code == 400)
    r = client.post("/api/v1/sync/lease", json={"kind": "receipt"})
    ck("...and none of it without a key", r.status_code in (401, 403, 422))

    # ── an entry is not authority on its own ──────────────────────────────
    print("\n── what a machine credential may not do ──")
    from app.school import modules as mod_lib

    unmapped = [t for t in authority.SYNCED if not mod_lib.module_for(t)]
    ck("every table that crosses is mapped to a module somebody can be denied",
       not unmapped, unmapped[:5])

    forged = entry("users", "insert", str(uuid.uuid4()), device=DESK, after={
        "username": f"backdoor{tag}", "password_hash": "x", "full_name": "Nobody",
        "designation_id": 1, "is_active": 1,
    })
    sync_lib.accept(db, [forged], device=DESK)
    ck("an unattributed account cannot be created by a machine credential alone",
       db.value("SELECT COUNT(*) FROM users WHERE username = %s",
                (f"backdoor{tag}",)) == 0)
    ck("...and the attempt is recorded rather than silently dropped",
       db.value("SELECT COUNT(*) FROM sync_conflicts WHERE entity_type = 'users'"
                " AND cloud_value LIKE 'unattributed%%'") >= 1)

    teacher_id = db.insert("users", {
        "username": f"teach{tag}", "password_hash": "x", "full_name": "A Teacher",
        "designation_id": 4, "is_active": 1})
    teacher_uid = db.value("SELECT record_uid FROM users WHERE id = %s", (teacher_id,))
    claimed = entry("users", "insert", str(uuid.uuid4()), device=DESK,
                    actor_uid=teacher_uid, after={
                        "username": f"backdoor2{tag}", "password_hash": "x",
                        "full_name": "Nobody", "designation_id": 1, "is_active": 1})
    sync_lib.accept(db, [claimed], device=DESK)
    ck("...nor by naming a class teacher, who may not grant access",
       db.value("SELECT COUNT(*) FROM users WHERE username = %s",
                (f"backdoor2{tag}",)) == 0)

    head_uid = db.value("SELECT record_uid FROM users WHERE id = %s", (user_id,))
    allowed = entry("users", "insert", str(uuid.uuid4()), device=DESK,
                    actor_uid=head_uid, after={
                        "username": f"bursar{tag}", "password_hash": "x",
                        "full_name": "A Bursar", "designation_id": 6, "is_active": 1})
    sync_lib.accept(db, [allowed], device=DESK)
    ck("...while the administrator who may, does",
       db.value("SELECT COUNT(*) FROM users WHERE username = %s", (f"bursar{tag}",)) == 1)

    # The permission is read HERE, so revoking the account stops it at once,
    # whatever an entry stamped earlier claims.
    db.run("UPDATE users SET is_active = 0 WHERE id = %s", (user_id,))
    after_revoke = entry("users", "insert", str(uuid.uuid4()), device=DESK,
                         actor_uid=head_uid, after={
                             "username": f"bursar2{tag}", "password_hash": "x",
                             "full_name": "Another", "designation_id": 6, "is_active": 1})
    sync_lib.accept(db, [after_revoke], device=DESK)
    ck("...and stops the moment that account is revoked here",
       db.value("SELECT COUNT(*) FROM users WHERE username = %s", (f"bursar2{tag}",)) == 0)
    db.run("UPDATE users SET is_active = 1 WHERE id = %s", (user_id,))

    ck("a pupil record still crosses without a named actor, so adoption works",
       mod_lib.requires_named_actor("students") is False
       and mod_lib.requires_named_actor("designation_permissions") is True)

    # ── a lease cannot start underneath a school's own receipts ───────────
    print("\n── the floor a lease must start above ──")
    floored = lease_lib.grant(db, "receipt", 100, device=DESK, floor=9000)
    ck("a machine already on receipt 9,000 is granted from there, not from 1",
       floored["from"] == 9000, floored)
    ck("...and the cloud's own numbering is carried past the school's history too",
       lease_lib.status(db)["receipt"] == floored["to"] + 1)
    behind = lease_lib.grant(db, "receipt", 10, device=DESK, floor=5)
    ck("...while a floor below the counter is ignored rather than going backwards",
       behind["from"] > 9000, behind)

    # ── a reference that moved ────────────────────────────────────────────
    print("\n── a pupil changing class is not a conflict ──")
    classes = db.all("SELECT id, record_uid FROM class_groups ORDER BY level_order LIMIT 2")
    moved = entry("students", "update", pupil_uid, device=DESK,
                  before={"current_class_id": 999, "first_name": "Akosua"},
                  after={"current_class_id": 998, "first_name": "Akosua"},
                  refs={"current_class_id": {"table": "class_groups", "uid": classes[1]["record_uid"]}})
    moved["before_refs"] = {"current_class_id": {"table": "class_groups",
                                                 "uid": classes[0]["record_uid"]}}
    sync_lib.accept(db, [moved], device=DESK)
    now_in = db.value("SELECT c.record_uid FROM students s"
                      "  JOIN class_groups c ON c.id = s.current_class_id"
                      " WHERE s.record_uid = %s", (pupil_uid,))
    ck("the move is applied rather than refused as a clash between two numberings",
       now_in == classes[1]["record_uid"], now_in)

    # ── a password is the latest one, wherever it was changed ─────────────
    print("\n── a password is the latest one, wherever it was changed ──")
    acct_id = db.insert("users", {"username": f"acct{tag}", "password_hash": "h0",
                                  "full_name": "Ama Owusu", "designation_id": 1, "is_active": 1})
    acct_uid = db.value("SELECT record_uid FROM users WHERE id = %s", (acct_id,))

    def hash_now():
        return db.value("SELECT password_hash FROM users WHERE id = %s", (acct_id,))

    changed = entry("users", "update", acct_uid, device=DESK, actor_uid=head_uid,
                    before={"password_hash": "h0", "full_name": "Ama Owusu"},
                    after={"password_hash": "h1", "full_name": "Ama Owusu"},
                    happened_at="2099-01-01 00:00:00")
    sync_lib.accept(db, [changed], device=DESK)
    ck("a password changed on a computer is taken online", hash_now() == "h1", hash_now())

    db.run("UPDATE users SET password_hash = 'h2' WHERE id = %s", (acct_id,))
    signed_in = entry("users", "update", acct_uid, device=DESK, actor_uid=head_uid,
                      before={"password_hash": "h1", "last_login": None},
                      after={"password_hash": "h1", "last_login": "2099-01-02 08:00:00"},
                      happened_at="2099-01-02 08:00:00")
    sync_lib.accept(db, [signed_in], device=DESK)
    ck("a sign-in elsewhere never puts back a password changed here", hash_now() == "h2", hash_now())
    ck("...while what that sign-in did change is taken",
       db.value("SELECT last_login FROM users WHERE id = %s", (acct_id,)) == "2099-01-02 08:00:00")

    older = entry("users", "update", acct_uid, device=DESK, actor_uid=head_uid,
                  before={"password_hash": "h1"}, after={"password_hash": "h3"},
                  happened_at="2000-01-01 00:00:00")
    sync_lib.accept(db, [older], device=DESK)
    ck("of two password changes, an earlier one does not replace a later one",
       hash_now() == "h2", hash_now())

    newer = entry("users", "update", acct_uid, device=DESK, actor_uid=head_uid,
                  before={"password_hash": "h1"}, after={"password_hash": "h4"},
                  happened_at="2099-02-01 00:00:00")
    sync_lib.accept(db, [newer], device=DESK)
    ck("...and a later one does, from whichever side it came", hash_now() == "h4", hash_now())

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
