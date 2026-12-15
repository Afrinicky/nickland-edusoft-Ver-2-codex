"""One school's database, online.

The offline system keeps a school in a SQLite file on one PC. The online system
keeps the SAME school — same 81 tables, same columns, same constraints — in its
own Postgres SCHEMA, rendered from the offline definition by
``scripts/schema-to-postgres.mjs``.

Why a schema per school rather than a ``school_id`` column on every table:

  * The offline schema has no ``school_id`` and does not need one. Reusing it
    verbatim is what keeps the two systems the same product; adding a column to
    eighty-one tables would have been a rewrite, and a rewrite drifts.
  * A query cannot reach across two schools by forgetting a WHERE clause,
    because two schools are never in the same table. The isolation is
    structural rather than remembered — which is the only kind that holds at
    four in the morning six months from now.
  * A school can be exported, restored or deleted as a unit: one schema.

Every connection this module hands out has its ``search_path`` pinned to one
school's schema and to nothing else — not even ``public`` — so a query that
names a table it should not know about fails rather than finding one.
"""
import os
import re
import threading

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

# A plain SQL identifier: a letter or underscore, then letters, digits or
# underscores. Deliberately narrower than Postgres allows — every column in
# this schema looks like this, and a name that does not is a name nobody
# meant to write.
_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

_SCHEMA_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "schema")
_SAFE_ID = re.compile(r"[^a-z0-9_]")

_pool = None
_pool_lock = threading.Lock()


def schema_name(school_id):
    """The Postgres schema holding one school.

    Sanitised rather than quoted-and-trusted: a schema name is interpolated
    into DDL that cannot take a parameter, so the only safe input is one that
    cannot contain anything but letters, digits and underscores.
    """
    cleaned = _SAFE_ID.sub("_", str(school_id or "").strip().lower())
    if not cleaned:
        raise ValueError("A school id is required.")
    return f"school_{cleaned[:48]}"


def pool():
    """The shared connection pool, opened on first use.

    ``min_size=0`` so a scaled-to-zero Neon database never blocks boot, matching
    what the thin-cloud store already does.
    """
    global _pool
    if _pool is not None:
        return _pool
    with _pool_lock:
        if _pool is None:
            dsn = os.environ.get("DATABASE_URL")
            if not dsn:
                raise RuntimeError(
                    "DATABASE_URL is not set. The online system keeps every school's "
                    "database in Postgres; without it there is nothing to serve."
                )
            from ..store import neon_direct
            dsn = neon_direct(dsn)
            _pool = ConnectionPool(dsn, min_size=0, max_size=12, open=True,
                                   kwargs={"autocommit": True, "row_factory": dict_row})
    return _pool


def _read(name):
    with open(os.path.join(_SCHEMA_DIR, name), encoding="utf-8") as fh:
        return fh.read()


class SchoolDb:
    """A handle on one school's database.

    Deliberately small: ``one``, ``all``, ``run`` and a transaction. The ported
    modules read like the offline ones they came from — the offline system uses
    ``db.prepare(sql).get()`` / ``.all()`` / ``.run()`` and these are the same
    three things — so a reviewer can hold the two side by side.
    """

    def __init__(self, school_id):
        self.school_id = school_id
        self.schema = schema_name(school_id)
        # Who the journalling triggers should credit for the writes made
        # through this handle. Set by school_api.require() once the actor is
        # known; left unset for background work, which then records no user —
        # the honest answer for a migration or a billing run, and better than
        # an entry claiming it was somebody.
        self.actor_id = None
        self.device_id = None
        self.source = "cloud"

    # ── connections ─────────────────────────────────────────────────────────
    def _conn(self):
        """A connection pinned to this school and nothing else.

        `search_path` is set to the school's schema alone. Omitting `public` is
        deliberate: an unqualified table name that is not this school's fails
        loudly instead of silently resolving somewhere shared.
        """
        cm = pool().connection()
        conn = cm.__enter__()
        try:
            # The schema, and who is writing, for the journal. Session
            # settings rather than a shared row, because a dozen requests share
            # this pool: a one-row context table would mean a register entered
            # in Accra being journalled under the name of whoever was saving a
            # payment in Kumasi at that moment. Every acquisition rewrites all
            # of them, so a connection cannot carry the last request's identity
            # into the next.
            #
            # One statement, not two: every query pays this, and against a
            # database across the network each statement is a round trip.
            # set_config('search_path', ...) is exactly SET search_path.
            conn.execute(
                "SELECT set_config('search_path', %s, false),"
                "       set_config('edusoft.user_id', %s, false),"
                "       set_config('edusoft.device_id', %s, false),"
                "       set_config('edusoft.source', %s, false)",
                (f'"{self.schema}"',
                 "" if self.actor_id is None else str(self.actor_id),
                 self.device_id or "", self.source or ""))
        except Exception:
            cm.__exit__(None, None, None)
            raise
        return cm, conn

    def all(self, sql, params=()):
        cm, conn = self._conn()
        try:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.fetchall()
        finally:
            cm.__exit__(None, None, None)

    def one(self, sql, params=()):
        rows = self.all(sql, params)
        return rows[0] if rows else None

    def value(self, sql, params=(), default=None):
        """The first column of the first row — for the COUNT and SUM reads the
        offline modules are full of."""
        row = self.one(sql, params)
        if not row:
            return default
        first = next(iter(row.values()))
        return default if first is None else first

    def run(self, sql, params=()):
        """A write. Returns the row when the statement RETURNs one, else the
        number of rows affected."""
        cm, conn = self._conn()
        try:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                if cur.description:
                    row = cur.fetchone()
                    return row
                return cur.rowcount
        finally:
            cm.__exit__(None, None, None)

    # ── Identifiers that reach SQL ──────────────────────────────────────────
    # Column and table names cannot be passed as parameters, so anything that
    # interpolates one has to be certain of it. Every caller in this codebase
    # builds its key list from a literal — and "every caller does the right
    # thing" is an invariant nobody can check and one careless `patch = data`
    # away from an injection.
    #
    # So it is checked here instead. A name that is not a plain identifier is
    # refused before it reaches the database, whatever the caller believed.
    @staticmethod
    def ident(name):
        text = str(name or "")
        if not text or len(text) > 63 or not _IDENT.match(text):
            raise ValueError(f"{text!r} is not a column name.")
        return f'"{text}"'

    @classmethod
    def assignments(cls, keys):
        """`"a" = %s, "b" = %s` — the SET clause of an UPDATE, checked."""
        keys = list(keys)
        if not keys:
            raise ValueError("Nothing to set.")
        return ", ".join(f"{cls.ident(k)} = %s" for k in keys)

    def insert(self, table, data, returning="id"):
        """One row, and the id it was given.

        The offline modules write ``INSERT ... VALUES`` by hand and read
        ``lastInsertRowid``; this is the same thing said once instead of ninety
        times, and it keeps column names out of f-strings that take values.
        """
        cols = list(data.keys())
        placeholders = ", ".join(["%s"] * len(cols))
        names = ", ".join(self.ident(c) for c in cols)
        sql = f'INSERT INTO {self.ident(table)} ({names}) VALUES ({placeholders})'
        if returning:
            sql += f' RETURNING "{returning}"'
        row = self.run(sql, tuple(data.values()))
        return row[returning] if (returning and isinstance(row, dict)) else None

    class _Tx:
        def __init__(self, db):
            self.db = db
            self._cm = None
            self.conn = None

        def __enter__(self):
            self._cm, self.conn = self.db._conn()
            self.conn.autocommit = False
            return self

        def all(self, sql, params=()):
            with self.conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.fetchall()

        def one(self, sql, params=()):
            rows = self.all(sql, params)
            return rows[0] if rows else None

        def run(self, sql, params=()):
            with self.conn.cursor() as cur:
                cur.execute(sql, params)
                if cur.description:
                    return cur.fetchone()
                return cur.rowcount

        def insert(self, table, data, returning="id"):
            cols = list(data.keys())
            placeholders = ", ".join(["%s"] * len(cols))
            names = ", ".join(f'"{c}"' for c in cols)
            sql = f'INSERT INTO "{table}" ({names}) VALUES ({placeholders})'
            if returning:
                sql += f' RETURNING "{returning}"'
            row = self.run(sql, tuple(data.values()))
            return row[returning] if (returning and isinstance(row, dict)) else None

        def __exit__(self, exc_type, exc, tb):
            try:
                if exc_type is None:
                    self.conn.commit()
                else:
                    self.conn.rollback()
            finally:
                try:
                    self.conn.autocommit = True
                finally:
                    self._cm.__exit__(exc_type, exc, tb)
            return False

    def tx(self):
        """A transaction, for the writes that are one act in two tables.

        Money needs this and needs it exactly: a payment that recorded itself
        but failed to reduce the bill is worse than one that did not record.
        """
        return SchoolDb._Tx(self)

    # ── settings ────────────────────────────────────────────────────────────
    # The offline system reaches for these constantly (utils/idgen.js), so they
    # are here rather than in a module something has to remember to import.
    def get_setting(self, key, fallback=""):
        row = self.one("SELECT value FROM settings WHERE key = %s", (key,))
        return fallback if row is None or row["value"] is None else row["value"]

    def set_setting(self, key, value, category="system"):
        self.run(
            """INSERT INTO settings (key, value, category) VALUES (%s, %s, %s)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
            (key, "" if value is None else str(value), category))
        return True

    def exists(self):
        with pool().connection() as conn:
            row = conn.execute(
                "SELECT 1 FROM information_schema.schemata WHERE schema_name = %s",
                (self.schema,)).fetchone()
            return bool(row)


def provision(school_id, seed=True):
    """Create a school's database.

    The schema and the seed are both generated from the offline system, so a
    school provisioned here opens on exactly the designations, classes,
    subjects, grading bands and settings a school provisioned on a desktop
    does. Re-running is harmless: every statement is ``IF NOT EXISTS`` or
    ``ON CONFLICT DO NOTHING``.
    """
    name = schema_name(school_id)
    with pool().connection() as conn:
        conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{name}"')
        conn.execute(f'SET search_path TO "{name}"')
        conn.execute(_read("school.sql"))
        if seed:
            # Loaded with the journal suppressed. The seed is the same 252 rows
            # in every school's database and on every desktop, carrying the
            # same derived identities, so there is nothing for either side to
            # be told — and 252 journal entries about them would be the first
            # page of every new machine's first pull. See edusoft_journal().
            conn.execute("SELECT set_config('edusoft.source', 'seed', false)")
            try:
                conn.execute(_read("seed.sql"))
            finally:
                conn.execute("SELECT set_config('edusoft.source', '', false)")
        # The school's own id, written inside its own database.
        #
        # `schema_name` is deliberately lossy — it has to be, because a schema
        # name may hold only letters, digits and underscores, and a school id is
        # a readable slug that may hold hyphens. So the name cannot be turned
        # back into the id: `ave-maria` and `ave_maria` both become
        # `school_ave_maria`. It went unnoticed while ids were random hex, which
        # contains neither.
        #
        # Rather than sanitise less and quote more, the id is simply recorded.
        # `provisioned()` reads it back instead of guessing at it.
        conn.execute(
            """INSERT INTO settings (key, value, category)
                    VALUES ('cloud_school_id', %s, 'cloud')
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
            (str(school_id),))
    return name


def provisioned():
    """Every school this service holds, with the name each calls itself.

    The connect screen needs it: a parent has to pick their school before they
    can sign in, and asking them to type an identifier nobody gave them is not
    a thing to ship. It lists ids and names and nothing else — the same shape
    the thin cloud has always answered with.
    """
    out = []
    with pool().connection() as conn:
        rows = conn.execute(
            """SELECT schema_name FROM information_schema.schemata
                WHERE schema_name LIKE 'school\\_%' ESCAPE '\\'
                ORDER BY schema_name""").fetchall()
        for row in rows:
            name = row["schema_name"]
            # The last resort, and only that: the schema name with its prefix
            # removed is the id ONLY when the id contained nothing `schema_name`
            # would have rewritten. A school provisioned before ids were
            # recorded has no better answer available.
            derived = name[len("school_"):]
            try:
                conn.execute(f'SET search_path TO "{name}"')
                rows2 = conn.execute(
                    "SELECT key, value FROM settings WHERE key IN ('school_name', 'cloud_school_id')"
                ).fetchall()
                kv = {r["key"]: r["value"] for r in rows2}
                school_id = kv.get("cloud_school_id") or derived
                out.append({"school_id": school_id,
                            "name": kv.get("school_name") or school_id})
            except Exception:
                # A schema that is not a school, or one half-provisioned. Skip
                # it rather than failing the whole list.
                continue
    return out


def drop(school_id):
    """Remove a school entirely. Used by tests and by an operator retiring a
    tenant; there is no route that reaches it."""
    name = schema_name(school_id)
    with pool().connection() as conn:
        conn.execute(f'DROP SCHEMA IF EXISTS "{name}" CASCADE')
    return name
