"""Two-way synchronisation — the online half.

The mirror of ``electron/server/sync/engine.js``, ``wire.py``'s worth of
reference translation and ``apply_entry.js``'s applier, deliberately written to
read like them so a reviewer can hold the two side by side. Where the desktop
says ``db.prepare(sql).get()`` this says ``tx.one(sql, params)``; the steps and
the decisions are the same ones.

What this module is for, in one paragraph: a school's staff now work in four
places — the web, the phone, the desktop and the school's own network — and
whichever one they used, the work has to end up everywhere. The desktop
captures its writes in a journal and offers them here; this takes them, decides
what to do about each one, and offers back what the cloud knows that the desktop
does not.

Four things it will not do, each of which would be a silent data loss:

  * apply an entry whose references it cannot resolve. A payment can arrive
    before the pupil it is against, because one transaction's entries were cut
    across two pages. It waits in ``sync_inbox`` and the next cycle reaches it.
  * take a payment twice. ``sync_applied`` is keyed on the entry AND on the
    derived idempotency key, so the same act under a new entry id — which is
    what a machine restored from a backup produces — is still refused.
  * overwrite a value without recording the one it replaced. Every genuine
    clash writes a row to ``sync_conflicts``, whichever side won.
  * hand a machine back its own change. Entries are attributed to the device
    they came FROM, and a pull excludes that device's own work — which is also
    what lets a second desktop in the school be told about the first one's
    morning.
"""
import json
import os
import time

# SYNCED, FINANCIAL and the authority map all come from the generated twin of
# electron/db/sync_tables.js and electron/db/authority.js. Generated rather
# than copied: a hand-kept list drifts, and a drift here means the two sides
# resolve the same clash differently, or one side syncing a table the other
# does not.
from .authority import FINANCIAL, SYNCED, authority_for
from .modules import ACTION_FOR_OP, module_for, requires_named_actor

# Never taken from an incoming entry: `id` is the receiving database's own
# numbering and `record_uid` is set explicitly and must never be rewritten.
NEVER_COPIED = frozenset({"id", "record_uid"})

PULL_PAGE = 500
MAX_ATTEMPTS = 25

# How long one push may spend applying entries before it answers. Whatever is
# not reached stays in the inbox, is reported as deferred, and the desktop
# sends it again — exactly what happens to an entry waiting on a dependency.
# Without a limit a push did the whole inbox, one database round trip after
# another, and ran far past the desktop's patience: it gave up, kept every
# entry, and the backlog never moved.
DRAIN_SECONDS = float(os.environ.get("SYNC_DRAIN_SECONDS") or 20)

_columns_cache = {}
_fk_cache = {}


# ── what the schema looks like ──────────────────────────────────────────────
# Every school's schema is identical — they are all rendered from the same
# generated file — so these are cached by table name across schools.

def _columns(tx, table):
    if table in _columns_cache:
        return _columns_cache[table]
    rows = tx.all(
        "SELECT column_name FROM information_schema.columns "
        " WHERE table_schema = current_schema() AND table_name = %s", (table,))
    cols = {r["column_name"] for r in rows}
    if cols:
        _columns_cache[table] = cols
    return cols


def _references(tx, table):
    """[(column, parent_table)] for this table's foreign keys."""
    if table in _fk_cache:
        return _fk_cache[table]
    rows = tx.all("""
        SELECT att.attname AS col, cl2.relname AS parent
          FROM pg_constraint con
          JOIN pg_class cl ON cl.oid = con.conrelid
          JOIN pg_class cl2 ON cl2.oid = con.confrelid
          JOIN pg_namespace ns ON ns.oid = cl.relnamespace
          JOIN unnest(con.conkey) AS k(attnum) ON true
          JOIN pg_attribute att ON att.attrelid = cl.oid AND att.attnum = k.attnum
         WHERE con.contype = 'f' AND ns.nspname = current_schema()
           AND cl.relname = %s
    """, (table,))
    out = [(r["col"], r["parent"]) for r in rows]
    _fk_cache[table] = out
    return out


def _uid_of(tx, table, row_id):
    if row_id is None:
        return None
    row = tx.one(f'SELECT record_uid FROM "{table}" WHERE id = %s', (row_id,))
    return row["record_uid"] if row else None


def _id_of(tx, table, uid):
    if not uid:
        return None
    row = tx.one(f'SELECT id FROM "{table}" WHERE record_uid = %s', (uid,))
    return row["id"] if row else None


# ── the three-way rule ──────────────────────────────────────────────────────
# Lifted unchanged in behaviour from the desktop's applier, which has been in
# use on the off-LAN path since before this release.

def same_value(a, b):
    if a is None and b is None:
        return True
    if a is None or b is None:
        return False
    try:
        return abs(float(a) - float(b)) < 1e-9
    except (TypeError, ValueError):
        return str(a).strip() == str(b).strip()


_MISSING = object()


def decide(local, base, incoming):
    """'noop' (already there), 'applied' (write it) or 'conflict'.

    base is _MISSING when the entry carries no before image — an insert, or an
    older sender. There is then nothing to compare and the value is applied,
    because refusing every such entry would refuse the normal case.
    """
    if same_value(local, incoming):
        return "noop"
    if base is _MISSING:
        return "applied"
    if same_value(local, base):
        return "applied"
    return "conflict"


# Sign-in details. A person's password is the same everywhere they sign in, so
# when two places changed it, the later change is the password — whichever
# side holds it. Every other column of `users` keeps the table's authority.
CREDENTIAL_FIELDS = frozenset({"password_hash", "must_change_password"})


def credentials_changed_at(tx, record_uid):
    """When this account's password last changed here, from the journal."""
    row = tx.one("""
        SELECT max(happened_at) AS at FROM sync_journal
         WHERE table_name = 'users' AND record_uid = %s AND op IN ('insert', 'update')
           AND (after_json::jsonb ->> 'password_hash')
               IS DISTINCT FROM (before_json::jsonb ->> 'password_hash')
    """, (record_uid,))
    return (row or {}).get("at")


def refuse_by_permission(tx, entry, actor_id):
    """May the person this entry names do this, here?

    None when the entry may be applied, or a reason when it may not.

    Resolved against the RECEIVING database rather than against anything the
    entry says: the sender's idea of a teacher's permissions is a copy that can
    be stale, and an account revoked this morning may still look valid in a
    batch stamped last night.

    The rule that closes the real hole is the first one. The journal route
    widened what a credential can do — before it, a device token pushed
    collapsed projections; after it, it can write any synced table, and `users`
    and `designation_permissions` are synced tables. So an entry touching the
    tables through which access is granted must NAME somebody who may grant it.
    """
    table = entry.get("table")
    if requires_named_actor(table) and actor_id is None:
        return "unattributed_change_to_access"
    if actor_id is None:
        return None                 # see school/modules.py on why this is allowed

    user = tx.one("SELECT id, is_active FROM users WHERE id = %s", (actor_id,))
    if not user:
        return "actor_unknown_here"
    if not user.get("is_active"):
        return "actor_no_longer_active"

    from . import security
    mod = module_for(table) or "settings"       # unclassified takes the strictest
    action = ACTION_FOR_OP.get(entry.get("op"), "edit")
    try:
        perms = security.resolve_effective_permissions(tx, actor_id)
    except Exception:
        return None                 # cannot read them; the device's authority stands
    entry_perms = (perms or {}).get(mod) or {}
    # resolve_effective_permissions answers in the shape the access screen
    # uses — canView / canCreate / canEdit / canDelete — not in the verbs an
    # entry's op maps to.
    key = {"view": "canView", "create": "canCreate",
           "edit": "canEdit", "delete": "canDelete"}[action]
    if not entry_perms.get(key):
        return f"actor_may_not_{action}_{mod}"
    return None


def _record_conflict(tx, row):
    try:
        tx.run("""
            INSERT INTO sync_conflicts
              (change_type, change_uuid, entity_type, student_id, subject_id, term_id,
               field, base_value, cloud_value, local_value, user_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """, (
            row.get("change_type"), row.get("change_uuid"), row.get("entity_type"),
            row.get("student_id"), row.get("subject_id"), row.get("term_id"),
            row.get("field"),
            None if row.get("base_value") is None else str(row["base_value"]),
            None if row.get("cloud_value") is None else str(row["cloud_value"]),
            None if row.get("local_value") is None else str(row["local_value"]),
            row.get("user_id")))
    except Exception:            # pragma: no cover - bookkeeping never blocks a batch
        pass


def _seen(tx, entry):
    if tx.one("SELECT 1 FROM sync_applied WHERE entry_uid = %s", (entry.get("entry_uid"),)):
        return True
    key = entry.get("idempotency_key")
    if key and tx.one("SELECT 1 FROM sync_applied WHERE idempotency_key = %s", (key,)):
        return True
    return False


def _remember(tx, entry, outcome):
    try:
        tx.run("""
            INSERT INTO sync_applied (entry_uid, idempotency_key, table_name, record_uid, outcome)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (entry_uid) DO NOTHING
        """, (entry.get("entry_uid"), entry.get("idempotency_key"),
              entry.get("table"), entry.get("record_uid"), outcome))
    except Exception:            # pragma: no cover
        pass


# ── applying one entry ──────────────────────────────────────────────────────

def apply_entry(tx, entry, synced=None, side="cloud"):
    """Returns {"status": applied|noop|conflict|deferred|refused, ...}."""
    synced = SYNCED if synced is None else synced
    table = entry.get("table")
    uid = entry.get("record_uid")
    op = entry.get("op")
    if not table or not uid or not op:
        return {"status": "refused", "reason": "malformed_entry"}
    if table not in synced:
        return {"status": "refused", "reason": "table_not_synced"}

    cols = _columns(tx, table)
    if not cols:
        return {"status": "refused", "reason": "unknown_table"}
    if "record_uid" not in cols:
        return {"status": "refused", "reason": "identity_not_migrated"}
    if _seen(tx, entry):
        return {"status": "noop", "reason": "already_applied"}

    verdict = authority_for(table)
    # Authority is a property of the TABLE and the CLOUD, not of whoever is
    # receiving: a fees row is cloud-authoritative whichever way it travels, so
    # the cloud applying one from a desktop keeps its own value.
    incoming_wins = (verdict == "cloud" and side == "desktop")

    resolved = {}
    missing = []
    for column, ref in (entry.get("refs") or {}).items():
        if not isinstance(ref, dict) or not ref.get("table"):
            continue
        if not ref.get("uid"):
            missing.append(f"{column} (the sender could not identify it)")
            continue
        found = _id_of(tx, ref["table"], ref["uid"])
        if found is None:
            missing.append(f"{ref['table']}/{ref['uid']}")
            continue
        resolved[column] = found
    if missing:
        # Neither success nor failure. Nothing written and nothing remembered,
        # so the entry is tried again next cycle.
        return {"status": "deferred", "reason": "awaiting_" + ",".join(missing), "missing": missing}

    actor = _id_of(tx, "users", entry.get("actor_uid")) if entry.get("actor_uid") else None

    # After the references resolve and before anything is written, so a refusal
    # is recorded once rather than on every retry of a deferred entry.
    refusal = refuse_by_permission(tx, entry, actor)
    if refusal:
        _record_conflict(tx, {
            "change_type": f"sync:{op}", "change_uuid": entry.get("entry_uid"),
            "entity_type": table, "cloud_value": refusal,
            "local_value": json.dumps(entry.get("after"))[:2000] if entry.get("after") else None,
            "user_id": actor,
        })
        _remember(tx, entry, "refused")
        return {"status": "refused", "reason": refusal}

    existing = tx.one(f'SELECT * FROM "{table}" WHERE record_uid = %s', (uid,))

    if op == "delete":
        return _apply_delete(tx, entry, existing, verdict, actor)

    after = entry.get("after")
    if not isinstance(after, dict):
        return {"status": "refused", "reason": "no_row_image"}

    incoming = {k: v for k, v in after.items() if k not in NEVER_COPIED and k in cols}
    for k, v in resolved.items():
        if k in cols:
            incoming[k] = v
    if not incoming:
        return {"status": "refused", "reason": "nothing_to_write"}

    if not existing:
        return _insert(tx, entry, incoming, verdict, actor)
    return _update(tx, entry, incoming, existing, verdict, incoming_wins, actor)


def _insert(tx, entry, incoming, verdict, actor):
    table = entry["table"]
    data = {"record_uid": entry["record_uid"], **incoming}
    names = ", ".join(f'"{c}"' for c in data)
    marks = ", ".join(["%s"] * len(data))
    try:
        tx.run(f'INSERT INTO "{table}" ({names}) VALUES ({marks})', tuple(data.values()))
    except Exception as exc:
        # A unique constraint on something other than record_uid: two machines
        # minted the same receipt number, or the same register row for one pupil
        # and one day. Recorded, not retried into a loop, never a silent loss.
        _record_conflict(tx, {
            "change_type": f"sync:{entry['op']}", "change_uuid": entry.get("entry_uid"),
            "entity_type": table,
            "cloud_value": json.dumps(entry.get("after"))[:2000],
            "local_value": str(exc)[:500], "user_id": actor,
            "student_id": incoming.get("student_id"), "term_id": incoming.get("term_id"),
        })
        _remember(tx, entry, "conflict")
        return {"status": "conflict", "reason": "constraint", "detail": str(exc)[:300]}
    _remember(tx, entry, "applied")
    return {"status": "applied", "op": "insert", "authority": verdict}


def _update(tx, entry, incoming, existing, verdict, incoming_wins, actor):
    table = entry["table"]
    # Append-only: a row that is here is final. A second copy of a payment is
    # not an edit of the first one.
    if verdict == "append":
        _remember(tx, entry, "noop")
        return {"status": "noop", "reason": "append_only_row_exists", "authority": verdict}
    # Money that is not append-only — a bill, a discount — is still never
    # rewritten by an entry that believes it is creating it.
    if entry.get("op") == "insert" and table in FINANCIAL:
        _remember(tx, entry, "noop")
        return {"status": "noop", "reason": "financial_row_exists", "authority": verdict}

    before = entry.get("before") if isinstance(entry.get("before"), dict) else None
    before_refs = entry.get("before_refs") or {}
    # The before image's foreign keys, as THIS database numbers them. Compared
    # raw they are the sender's integers, and the comparison would be between
    # two databases' numbering rather than between two values — a clean change
    # of class read as a conflict, which for a cloud-authoritative row keeps
    # the old relationship and never converges.
    #
    # A reference this database has never seen is dropped rather than deferred:
    # a parent it does not have is one the local row cannot be pointing at
    # either, so there is no basis for comparison and the three-way rule should
    # treat the column as having no before image.
    base_refs = {}
    for column, ref in before_refs.items():
        if not isinstance(ref, dict) or not ref.get("table") or not ref.get("uid"):
            continue
        found = _id_of(tx, ref["table"], ref["uid"])
        if found is not None:
            base_refs[column] = found

    accounts = table == "users"
    newer = None
    sets, conflicts = {}, []
    for column, value in incoming.items():
        if column in base_refs:
            base = base_refs[column]
        elif column in before_refs:
            base = _MISSING           # the sender named a parent we do not have
        elif before and column in before:
            base = before[column]
        else:
            base = _MISSING
        # An account column the sender did not change is not a clash: a
        # sign-in elsewhere must never put back a password changed here.
        if accounts and base is not _MISSING and same_value(base, value):
            continue
        outcome = decide(existing.get(column), base, value)
        if outcome == "noop":
            continue
        if outcome == "applied":
            sets[column] = value
            continue
        conflicts.append(column)
        wins = incoming_wins
        if accounts and column in CREDENTIAL_FIELDS:
            if newer is None:
                local_at = credentials_changed_at(tx, entry["record_uid"])
                theirs = str(entry.get("happened_at") or "")
                newer = bool(theirs) and (not local_at or theirs > str(local_at))
            wins = newer
        if wins:
            sets[column] = value
        _record_conflict(tx, {
            "change_type": f"sync:{entry.get('op')}", "change_uuid": entry.get("entry_uid"),
            "entity_type": table, "field": column,
            "base_value": None if base is _MISSING else base,
            "cloud_value": existing.get(column) if wins else value,
            "local_value": value if wins else existing.get(column),
            "student_id": existing.get("student_id"),
            "subject_id": existing.get("subject_id"),
            "term_id": existing.get("term_id"),
            "user_id": actor,
        })

    if not sets:
        _remember(tx, entry, "conflict" if conflicts else "noop")
        if conflicts:
            return {"status": "conflict", "fields": conflicts, "authority": verdict}
        return {"status": "noop", "reason": "identical", "authority": verdict}

    assignments = ", ".join(f'"{c}" = %s' for c in sets)
    try:
        tx.run(f'UPDATE "{table}" SET {assignments} WHERE record_uid = %s',
               tuple(sets.values()) + (entry["record_uid"],))
    except Exception as exc:
        _remember(tx, entry, "conflict")
        return {"status": "conflict", "reason": "constraint", "detail": str(exc)[:300]}
    _remember(tx, entry, "conflict" if conflicts else "applied")
    if conflicts:
        return {"status": "conflict", "fields": conflicts, "applied": list(sets), "authority": verdict}
    return {"status": "applied", "op": "update", "fields": list(sets), "authority": verdict}


def _apply_delete(tx, entry, existing, verdict, actor):
    table = entry["table"]
    if not existing:
        _remember(tx, entry, "noop")
        return {"status": "noop", "reason": "already_absent", "authority": verdict}
    # A deletion beats an edit, because keeping a row the school deleted is
    # worse than losing an edit that is written down here. What the row held is
    # recorded in full before it goes.
    _record_conflict(tx, {
        "change_type": "sync:delete", "change_uuid": entry.get("entry_uid"),
        "entity_type": table,
        "cloud_value": "deleted",
        "local_value": json.dumps(existing, default=str)[:2000],
        "student_id": existing.get("student_id"),
        "subject_id": existing.get("subject_id"),
        "term_id": existing.get("term_id"),
        "user_id": actor,
    })
    try:
        tx.run(f'DELETE FROM "{table}" WHERE record_uid = %s', (entry["record_uid"],))
    except Exception as exc:
        _remember(tx, entry, "conflict")
        return {"status": "conflict", "reason": "still_referenced", "detail": str(exc)[:300]}
    _remember(tx, entry, "applied")
    return {"status": "applied", "op": "delete", "authority": verdict}


# ── taking a batch ──────────────────────────────────────────────────────────

def accept(db, entries, synced=None, device=None):
    """Take a push and say, entry by entry, what happened to it.

    `deferred` is reported separately from `accepted` on purpose. A deferred
    entry has NOT been taken and the sender must keep it; folding the two
    together would be the sender marking as delivered something that was never
    applied — which is the one thing the brief says must never happen.
    """
    entries = [e for e in (entries or []) if isinstance(e, dict) and e.get("entry_uid")]
    if not entries:
        return {"ok": True, "accepted": [], "deferred": [], "applied": {}}

    with db.tx() as tx:
        # executemany: psycopg sends the whole batch in one pipeline rather
        # than one round trip per entry.
        with tx.conn.cursor() as cur:
            cur.executemany("""
                INSERT INTO sync_inbox (entry_uid, record_uid, table_name, op, payload_json, happened_at)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (entry_uid) DO NOTHING
            """, [(e["entry_uid"], e.get("record_uid"), e.get("table"), e.get("op"),
                   json.dumps(e), e.get("happened_at")) for e in entries])
        if device:
            tx.run("""
                INSERT INTO sync_devices (device_id, last_push_at)
                VALUES (%s, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
                ON CONFLICT (device_id) DO UPDATE SET last_push_at = excluded.last_push_at
            """, (device,))

    report = drain(db, synced, as_device=device)

    # Whatever is still in the inbox was not taken. One query for the batch.
    waiting = {r["entry_uid"] for r in db.all(
        "SELECT entry_uid FROM sync_inbox WHERE entry_uid = ANY(%s)",
        ([e["entry_uid"] for e in entries],))}
    accepted, deferred = [], []
    for e in entries:
        (deferred if e["entry_uid"] in waiting else accepted).append(e["entry_uid"])
    return {"ok": True, "accepted": accepted, "deferred": deferred, "applied": report}


def drain(db, synced=None, as_device=None, passes=5):
    """Apply what is in the inbox, in the order it happened.

    Repeated until a pass settles nothing further, which is what resolves
    dependency order without the sender having to get the batch right: the
    payment deferred on the first pass applies on the second, once the pupil
    ahead of it has landed.
    """
    report = {"applied": 0, "noop": 0, "conflict": 0, "deferred": 0, "refused": 0,
              "parked": 0, "passes": 0}

    deadline = time.monotonic() + DRAIN_SECONDS
    out_of_time = False
    for attempt in range(passes):
        report["passes"] = attempt + 1
        # Entries never tried before come first, then those already waiting
        # on something. A waiting entry going behind the new ones is what a
        # pass does to it anyway — it is skipped and the rest go on — and
        # putting it first let a backlog of them use up the push's time, so
        # nothing new was ever reached.
        rows = db.all("""
            SELECT entry_uid, payload_json FROM sync_inbox
             WHERE attempts < %s
             ORDER BY attempts > 0, happened_at IS NULL, happened_at ASC, received_at ASC
             LIMIT 2000
        """, (MAX_ATTEMPTS,))
        if not rows:
            break

        settled = 0
        for row in rows:
            if time.monotonic() > deadline:
                out_of_time = True
                break
            try:
                entry = json.loads(row["payload_json"])
            except Exception:
                entry = None
            if not entry:
                db.run("DELETE FROM sync_inbox WHERE entry_uid = %s", (row["entry_uid"],))
                report["refused"] += 1
                settled += 1
                continue

            # One transaction per entry, so the attribution set on it applies to
            # exactly its own writes and to nothing else. SET LOCAL is per
            # transaction and cannot leak to the next request on this pooled
            # connection, which a shared context row could and would.
            counted = False
            try:
                with db.tx() as tx:
                    _attribute(tx, entry, as_device)
                    result = apply_entry(tx, entry, synced, side="cloud")
                    if result["status"] != "deferred":
                        tx.run("DELETE FROM sync_inbox WHERE entry_uid = %s", (entry["entry_uid"],))
                    else:
                        # On the connection already open, rather than a second
                        # one: a deferral is common and each connection costs
                        # round trips.
                        tx.run(_DEFER_SQL, (str(result.get("reason") or "")[:300], entry["entry_uid"]))
                        counted = True
            except Exception as exc:        # pragma: no cover - defensive
                counted = False             # rolled back with everything else
                result = {"status": "deferred", "reason": f"error:{exc}"[:280]}

            if result["status"] == "deferred":
                if not counted:
                    db.run(_DEFER_SQL, (str(result.get("reason") or "")[:300], entry["entry_uid"]))
                continue
            report[result["status"]] = report.get(result["status"], 0) + 1
            settled += 1

        if not settled or out_of_time:
            break                 # nothing moved, or out of time for this push

    report["deferred"] = db.value(
        "SELECT COUNT(*) FROM sync_inbox WHERE attempts < %s", (MAX_ATTEMPTS,), 0)
    report["parked"] = db.value(
        "SELECT COUNT(*) FROM sync_inbox WHERE attempts >= %s", (MAX_ATTEMPTS,), 0)
    return report


_DEFER_SQL = """UPDATE sync_inbox SET attempts = attempts + 1, last_status = 'deferred',
                       last_reason = %s WHERE entry_uid = %s"""


def _attribute(tx, entry, as_device):
    """Say who made this change, for the journal entries the writes will produce.

    The machine and the person it CAME FROM, not whoever is applying it: "who
    marked this register, and from which computer" has to survive the journey.
    An entry that arrived with no stated origin records none — claiming it was
    made here would put the cloud's name on somebody else's work.
    """
    device = entry.get("device_id") or as_device
    actor = _id_of(tx, "users", entry.get("actor_uid")) if entry.get("actor_uid") else None
    # One statement, not four: each is a round trip to the database.
    tx.run("SELECT set_config('edusoft.device_id', %s, true),"
           "       set_config('edusoft.user_id', %s, true),"
           "       set_config('edusoft.txn_id', %s, true),"
           "       set_config('edusoft.source', %s, true)",
           (device or "", "" if actor is None else str(actor), entry.get("txn_id") or "", "sync"))


# ── serving a pull ──────────────────────────────────────────────────────────

def serve(db, since="0", device=None, limit=PULL_PAGE):
    """The cloud's own entries from `since` onwards, minus the ones this machine
    sent in the first place.

    Filtering by originating device rather than by source is what makes fan-out
    work: a change device A made is withheld from A and handed to B, which is
    how a second desktop in the same school ever learns about the first one's
    morning.
    """
    try:
        start = int(str(since or "0"))
    except ValueError:
        start = 0
    limit = max(1, min(PULL_PAGE, int(limit or PULL_PAGE)))

    rows = db.all("""
        SELECT seq, entry_uid, record_uid, table_name, op,
               before_json, after_json, device_id, user_id, txn_id, source,
               idempotency_key, happened_at
          FROM sync_journal
         WHERE seq > %s
           -- Cast, because Postgres cannot infer the type of a bare
           -- parameter compared only against NULL, and says so.
           AND (%s::text IS NULL OR device_id IS NULL OR device_id <> %s)
         ORDER BY seq ASC
         LIMIT %s
    """, (start, device, device, limit))

    entries = [_encode(db, r) for r in rows]
    cursor = str(rows[-1]["seq"]) if rows else str(start)
    if device:
        try:
            db.run("""
                INSERT INTO sync_devices (device_id, last_pull_at, pull_cursor)
                VALUES (%s, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'), %s)
                ON CONFLICT (device_id) DO UPDATE
                   SET last_pull_at = excluded.last_pull_at, pull_cursor = excluded.pull_cursor
            """, (device, cursor))
        except Exception:        # pragma: no cover
            pass
    return {"ok": True, "cursor": cursor, "entries": entries}


def _encode(db, row):
    """One journal row, ready to send: every foreign key as the parent's uid.

    Without this the row's integers travel as they are, and `student_id: 41`
    is Akosua here and somebody else's son on the other machine. Nothing
    fails; a payment is simply filed against the wrong child.
    """
    after = _parse(row.get("after_json"))
    before = _parse(row.get("before_json"))
    image = after or before or {}
    refs = {}
    for column, parent in _references(db, row["table_name"]):
        value = image.get(column)
        if value is None:
            continue
        refs[column] = {"table": parent, "uid": _uid_of(db, parent, value)}

    # The before image's references, separately, and only where they moved.
    # The receiver needs both translated: the after image to write, the before
    # image to compare against.
    before_refs = {}
    if before and after:
        for column, parent in _references(db, row["table_name"]):
            old_value = before.get(column)
            if old_value is None or old_value == after.get(column):
                continue
            before_refs[column] = {"table": parent, "uid": _uid_of(db, parent, old_value)}

    return {
        "entry_uid": row["entry_uid"],
        "record_uid": row["record_uid"],
        "table": row["table_name"],
        "op": row["op"],
        "before": before, "after": after, "refs": refs,
        "before_refs": before_refs or None,
        "device_id": row.get("device_id"),
        "actor_uid": _uid_of(db, "users", row["user_id"]) if row.get("user_id") else None,
        "txn_id": row.get("txn_id"),
        "source": row.get("source"),
        "idempotency_key": row.get("idempotency_key"),
        "happened_at": row.get("happened_at"),
    }


def _parse(text):
    if not text:
        return None
    try:
        return json.loads(text)
    except Exception:
        return None


def status(db):
    """What a school's sync screen shows about this school in the cloud."""
    return {
        "journal_entries": db.value("SELECT COUNT(*) FROM sync_journal", (), 0),
        "waiting_to_apply": db.value(
            "SELECT COUNT(*) FROM sync_inbox WHERE attempts < %s", (MAX_ATTEMPTS,), 0),
        "parked": db.value(
            "SELECT COUNT(*) FROM sync_inbox WHERE attempts >= %s", (MAX_ATTEMPTS,), 0),
        "conflicts": db.value(
            "SELECT COUNT(*) FROM sync_conflicts WHERE reviewed_at IS NULL", (), 0),
        "devices": db.all(
            "SELECT device_id, label, kind, last_push_at, last_pull_at, pull_cursor"
            "  FROM sync_devices ORDER BY first_seen ASC"),
    }
