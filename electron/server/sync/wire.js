// Nickland Edusoft — putting a journal entry on the wire, and taking it off.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// ── The problem this solves, which is not obvious ───────────────────────────
//
// A journal entry is a faithful copy of a row, and a row is full of integers
// that mean nothing anywhere else:
//
//     payments  { id: 318, student_id: 41, term_id: 3, amount: 450 }
//
// `student_id: 41` is pupil Akosua on the office PC. On the cloud, 41 is
// somebody else's son. Shipping that row as it stands does not fail — which is
// what makes it dangerous — it files a payment of 450 cedis against the wrong
// child, and the school finds out when a parent complains.
//
// `record_uid` fixed identity for the row ITSELF. This fixes identity for the
// rows it POINTS AT. Every foreign key is translated to the parent's uid on the
// way out and back to the receiver's own integer on the way in:
//
//     refs: { student_id: { table: 'students', uid: '0193c7…' } }
//
// ── Why this is safe to do generically ──────────────────────────────────────
//
// Checked against the real schema rather than assumed, and asserted by
// test/sync_engine.js so it stays true: of the 126 foreign keys among the 74
// synced tables, every one points at the `id` column of another SYNCED table.
// There is no edge out of the synced set and no edge to a non-primary column.
// So uid translation covers the whole graph, with no table needing a special
// case — and if somebody later adds a foreign key that breaks that property,
// the test says so rather than the sync quietly shipping a raw integer.
//
// ── Dependency ordering falls out of this ───────────────────────────────────
//
// A reference whose uid the receiver has never seen is the signal that an
// entry has arrived before the row it depends on: the payment before the
// pupil. That entry is DEFERRED, not applied and not dropped, and the next
// cycle tries again once the pupil has landed. The brief asks for "reliable
// transaction ordering and dependency management"; this is where it is
// enforced, rather than by hoping the sender sorted the batch correctly.

const { SYNCED } = require('../../db/sync_tables');

const SYNCED_SET = new Set(SYNCED);

// pragma_foreign_key_list is not free and the answer cannot change while the
// process is running, so it is read once per (database, table).
const fkCache = new WeakMap();

/** The foreign keys of one table: [{ column, table }]. */
function references(db, table) {
  let perDb = fkCache.get(db);
  if (!perDb) { perDb = new Map(); fkCache.set(db, perDb); }
  if (perDb.has(table)) return perDb.get(table);

  let out = [];
  try {
    out = db.prepare(`SELECT "from" AS col, "table" AS parent FROM pragma_foreign_key_list('${table}')`)
      .all()
      .filter(r => r.col && r.parent && SYNCED_SET.has(r.parent))
      .map(r => ({ column: r.col, table: r.parent }));
  } catch (_) { out = []; }
  perDb.set(table, out);
  return out;
}

function uidOf(db, table, id) {
  if (id == null) return null;
  try {
    const row = db.prepare(`SELECT record_uid FROM ${table} WHERE id = ?`).get(id);
    return (row && row.record_uid) || null;
  } catch (_) { return null; }
}

function idOf(db, table, uid) {
  if (!uid) return null;
  try {
    const row = db.prepare(`SELECT id FROM ${table} WHERE record_uid = ?`).get(uid);
    return row ? row.id : null;
  } catch (_) { return null; }
}

function parse(json) {
  if (!json) return null;
  try { return JSON.parse(json); } catch (_) { return null; }
}

/**
 * One journal row, ready to send.
 *
 * `refs` carries a uid for every foreign key that has a value. A reference
 * whose parent row cannot be found keeps a uid of null, which the receiver
 * treats as "the sender could not say" — not as "there is no parent" — and so
 * refuses rather than guessing.
 *
 * `actor_uid` is the same translation for `user_id`: the audit trail has to
 * name a person across machines, and the integer does not.
 */
function encode(db, row) {
  const after = parse(row.after_json);
  const before = parse(row.before_json);
  const image = after || before || {};
  const refs = {};
  for (const { column, table } of references(db, row.table_name)) {
    if (image[column] === undefined || image[column] === null) continue;
    refs[column] = { table, uid: uidOf(db, table, image[column]) };
  }

  // The BEFORE image's references, separately, and only when they differ.
  //
  // An update that moves a pupil from one class to another carries two
  // different parent ids, and the receiver needs both translated: the after
  // image to write, and the before image to compare against. Without this the
  // comparison puts the receiver's own id next to the SENDER'S id for the old
  // class, sees two different numbers, and calls a clean change a conflict —
  // which for a cloud-authoritative row means the old relationship is kept and
  // the move never happens.
  const beforeRefs = {};
  if (before && after) {
    for (const { column, table } of references(db, row.table_name)) {
      if (before[column] === undefined || before[column] === null) continue;
      if (before[column] === after[column]) continue;          // nothing moved
      beforeRefs[column] = { table, uid: uidOf(db, table, before[column]) };
    }
  }

  return {
    entry_uid: row.entry_uid,
    record_uid: row.record_uid,
    table: row.table_name,
    op: row.op,
    before, after, refs,
    before_refs: Object.keys(beforeRefs).length ? beforeRefs : undefined,
    device_id: row.device_id || null,
    actor_uid: row.user_id == null ? null : uidOf(db, 'users', row.user_id),
    txn_id: row.txn_id || null,
    source: row.source || null,
    idempotency_key: row.idempotency_key || null,
    happened_at: row.happened_at || null,
  };
}

/**
 * Translate an incoming entry's references into this database's own integers.
 *
 * Returns `{ ok: true, columns }`, or `{ ok: false, missing }` naming the
 * references that are not here yet — which is what makes the entry deferrable
 * rather than a failure.
 */
function resolve(db, entry) {
  const columns = {};
  const missing = [];
  for (const [column, ref] of Object.entries(entry.refs || {})) {
    if (!ref || !ref.table) continue;
    if (!ref.uid) { missing.push(`${column} (the sender could not identify it)`); continue; }
    const id = idOf(db, ref.table, ref.uid);
    if (id == null) { missing.push(`${ref.table}/${ref.uid}`); continue; }
    columns[column] = id;
  }
  if (missing.length) return { ok: false, missing };
  return { ok: true, columns };
}

/**
 * The before image's references, as this database numbers them.
 *
 * Unlike `resolve`, a reference that cannot be found here is NOT a reason to
 * defer. The before image is only ever used to judge whether something moved
 * underneath an incoming change; a parent this database has never seen is one
 * the local row cannot be pointing at either, so the honest answer is "no
 * basis for comparison" — the column is left out and the three-way rule treats
 * it as an entry with no before image, which applies the change rather than
 * inventing a conflict out of two numbers that were never comparable.
 */
function resolveBefore(db, entry) {
  const columns = {};
  for (const [column, ref] of Object.entries(entry.before_refs || {})) {
    if (!ref || !ref.table || !ref.uid) continue;
    const id = idOf(db, ref.table, ref.uid);
    if (id != null) columns[column] = id;
  }
  return columns;
}

/** The acting user, as this database numbers them, or null. */
function actor(db, entry) {
  return entry.actor_uid ? idOf(db, 'users', entry.actor_uid) : null;
}

module.exports = { encode, resolve, resolveBefore, actor, references, uidOf, idOf };
