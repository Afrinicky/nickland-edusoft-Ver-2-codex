"""Blocks of the numbers a school hands to a person.

The other half of ``electron/db/leases.js``, which has been able to CONSUME a
block since Phase 2 and until now had nobody to ask for one. A desktop holding
no lease falls back to its own counter, and so does the cloud — so both could
issue receipt 101, and ``payments.receipt_number`` is UNIQUE. The second one to
sync simply cannot be recorded, and a payment that cannot be recorded is money
the school has taken and cannot account for. Renumbering afterwards is not
available either: 101 is printed on a receipt in a parent's hand.

The allocator is the school's OWN counter — the same ``receipt_counter`` and
``next_roll_number`` settings the cloud issues its own numbers from. A grant
advances that counter past the block it hands out, so the cloud can never
issue a number inside a block it gave away, and it needs no second table to
keep in step with the first. One counter, blocks carved off it.

    cloud counter at 4001
    desktop asks for 500   ->  granted 4001..4500, counter now 4501
    the bursar's laptop    ->  granted 4501..5000, counter now 5001
    the cloud's own next   ->  5001

Nobody can reach anybody else's numbers, nothing has to be coordinated while a
machine is offline, and the numbers still read sequentially to the person
holding one.
"""

# The two kinds, and which setting each is carved from.
COUNTERS = {
    "receipt": "receipt_counter",
    "admission": "next_roll_number",
}

# How many numbers a block holds by default.
#
# Large enough that a school taking fees all term does not run out between
# syncs — a busy primary school issues a few hundred receipts a term — and
# small enough that the gap left behind by a machine that is retired, or
# reinstalled, is not thousands of numbers wide. A gap in a receipt sequence is
# something an auditor asks about.
DEFAULT_BLOCK = {"receipt": 500, "admission": 100}

MAX_BLOCK = 5000


def grant(db, kind, size=None, device=None, floor=None):
    """Carve a block off the school's counter and return it.

    Atomic: the counter row is locked for the duration, so two desktops asking
    at the same moment get different blocks rather than the same one. That is
    not theoretical — a school switching on two computers on the same morning
    is exactly when this is first called.

    `floor` is the lowest number the asking machine may be given, and it is
    what makes this safe for a school that already exists. Such a school is on
    receipt 1,204 while the cloud environment provisioned for it an hour ago
    has a counter at 1; a block starting at 1 would hand it numbers it issued
    last term, and `receipt_number` is UNIQUE, so the next payment could not be
    recorded at all. The counter is advanced to the floor before the block is
    cut, which also brings the CLOUD'S own numbering past the school's history
    — otherwise the same collision would simply happen on the web instead.
    """
    kind = str(kind or "")
    if kind not in COUNTERS:
        return {"ok": False, "error": f"There is no such thing as a {kind!r} lease."}

    try:
        size = int(size) if size else DEFAULT_BLOCK[kind]
    except (TypeError, ValueError):
        size = DEFAULT_BLOCK[kind]
    size = max(1, min(MAX_BLOCK, size))

    setting = COUNTERS[kind]
    with db.tx() as tx:
        row = tx.one("SELECT value FROM settings WHERE key = %s FOR UPDATE", (setting,))
        try:
            start = int(row["value"]) if row and row["value"] else 1
        except (TypeError, ValueError):
            start = 1
        if start < 1:
            start = 1
        try:
            asked = int(floor) if floor is not None else 0
        except (TypeError, ValueError):
            asked = 0
        if asked > start:
            start = asked
        end = start + size - 1
        tx.run("""INSERT INTO settings (key, value, category) VALUES (%s, %s, 'system')
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
               (setting, str(end + 1)))
        # Recorded against the machine, so a school can be shown which computer
        # holds which numbers when an auditor asks where 4320 went.
        if device:
            tx.run("""INSERT INTO sync_devices (device_id) VALUES (%s)
                      ON CONFLICT (device_id) DO NOTHING""", (device,))
    return {"ok": True, "kind": kind, "from": start, "to": end, "size": size}


def status(db):
    """Where each counter stands, for the console and the sync screen."""
    out = {}
    for kind, setting in COUNTERS.items():
        value = db.get_setting(setting, "1")
        try:
            out[kind] = int(value)
        except (TypeError, ValueError):
            out[kind] = 1
    return out
