// Nickland Edusoft — applying one journal entry to a database.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The journal's consumer. `apply_staff.js` does this for the thirteen kinds of
// change a teacher makes off the school network, through the same functions the
// LAN API calls; this does it for ANY row in any of the 74 synced tables, which
// is what two-way synchronisation needs and what that module was never meant to
// be.
//
// The three-way rule, the conflict record and the applied ledger are the same
// mechanisms that module proved in use — generalised, not reinvented. The one
// thing added is per-table authority (db/authority.js), because "the desktop
// always wins" was the right answer when the desktop was the only system of
// record and is the wrong answer now.
//
// ── What a caller gets back ─────────────────────────────────────────────────
//
//   applied    written
//   noop       already there, or already applied once before
//   conflict   partly or wholly refused; what was refused is in sync_conflicts
//   deferred   a row it depends on has not arrived. NOT an error — the entry
//              stays pending and the next cycle tries again
//   refused    cannot be applied at all, with a reason: an unsynced table, an
//              entry about a table this database does not have
//
// Deferred is the one worth understanding. A payment can arrive before the
// pupil it is against, because the two were journalled in one transaction and
// the batch was cut between them. The wrong answers are to write it with a
// dangling reference, or to drop it. The right answer is to wait, and to say
// so, which is why this never throws that case away.

const { isFinancial, isSynced } = require('../../db/sync_tables');
const { authorityFor } = require('../../db/authority');
const { moduleFor, requiresNamedActor, ACTION_FOR_OP } = require('../../db/modules');
const wire = require('./wire');

// ── the three-way rule (from apply_staff.js, unchanged in behaviour) ────────

function sameValue(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  const na = Number(a), nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) < 1e-9;
  return String(a).trim() === String(b).trim();
}

/**
 * What to do with one field.
 *
 *   local === incoming   already applied. A redelivered batch is a no-op.
 *   local === base       nothing moved underneath the change. Apply it.
 *   otherwise            both sides changed it. Authority decides, and the
 *                        loser's value is recorded rather than lost.
 *
 * `base` undefined means the entry carries no before image — an insert, or an
 * older sender. There is then nothing to compare and the value is applied,
 * because refusing every such entry would refuse the normal case.
 */
function decide(local, base, incoming) {
  if (sameValue(local, incoming)) return 'noop';
  if (base === undefined) return 'applied';
  if (sameValue(local, base)) return 'applied';
  return 'conflict';
}

// Sign-in details. A person's password is the same everywhere they sign in, so
// when two places changed it, the later change is the password — whichever
// side holds it. Every other column of `users` keeps the table's authority.
const CREDENTIAL_FIELDS = new Set(['password_hash', 'must_change_password']);

/** When this account's password last changed here, from the journal. */
function credentialsChangedAt(db, recordUid) {
  try {
    const row = db.prepare(`
      SELECT max(happened_at) AS at FROM sync_journal
       WHERE table_name = 'users' AND record_uid = ? AND op IN ('insert', 'update')
         AND json_extract(after_json, '$.password_hash')
             IS NOT json_extract(before_json, '$.password_hash')
    `).get(recordUid);
    return row ? row.at : null;
  } catch (_) { return null; }
}

// Columns that are never taken from an incoming entry. `id` is this database's
// own numbering; `record_uid` is set explicitly and must never be rewritten.
const NEVER_COPIED = new Set(['id', 'record_uid']);

const columnCache = new WeakMap();

function columnsOf(db, table) {
  let perDb = columnCache.get(db);
  if (!perDb) { perDb = new Map(); columnCache.set(db, perDb); }
  if (perDb.has(table)) return perDb.get(table);
  let cols = null;
  try {
    const rows = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
    cols = rows.length ? new Set(rows.map(r => r.name)) : null;
  } catch (_) { cols = null; }
  perDb.set(table, cols);
  return cols;
}

// ── the applied ledger ──────────────────────────────────────────────────────
//
// Two keys, deliberately. `entry_uid` answers "have I seen this entry", which
// covers a batch redelivered after the acknowledgement was lost.
// `idempotency_key` answers "have I seen this PAYMENT", which covers the same
// act arriving under a new entry id — a machine restored from a backup
// re-journals work it had already pushed, and the entry ids are new.

function seen(db, entry) {
  try {
    if (db.prepare('SELECT 1 FROM sync_applied WHERE entry_uid = ?').get(entry.entry_uid)) return true;
    if (entry.idempotency_key
      && db.prepare('SELECT 1 FROM sync_applied WHERE idempotency_key = ?').get(entry.idempotency_key)) return true;
  } catch (_) { /* no ledger yet: the record_uid checks below still hold */ }
  return false;
}

function remember(db, entry, outcome) {
  try {
    db.prepare(`
      INSERT INTO sync_applied (entry_uid, idempotency_key, table_name, record_uid, outcome)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (entry_uid) DO NOTHING
    `).run(entry.entry_uid, entry.idempotency_key || null, entry.table, entry.record_uid, outcome);
  } catch (_) { /* a ledger write that fails must not undo the row that was written */ }
}

function recordConflict(db, row) {
  try {
    db.prepare(`
      INSERT INTO sync_conflicts
        (change_type, change_uuid, entity_type, student_id, subject_id, term_id,
         field, base_value, cloud_value, local_value, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.change_type, row.change_uuid || null, row.entity_type,
      row.student_id || null, row.subject_id || null, row.term_id || null,
      row.field || null,
      row.base_value == null ? null : String(row.base_value),
      row.cloud_value == null ? null : String(row.cloud_value),
      row.local_value == null ? null : String(row.local_value),
      row.user_id || null);
  } catch (_) { /* never let bookkeeping stop the rest of the batch */ }
}

/**
 * May the person this entry names do this, here?
 *
 * Returns null when the entry may be applied, or a reason when it may not.
 *
 * Resolved against the RECEIVING database, not against anything the entry
 * says: the sender's idea of a teacher's permissions is a copy that can be
 * stale, and an account revoked this morning may still look valid in a batch
 * stamped last night. That is `apply_staff.js`'s first rule, and this is the
 * generalised version of it.
 */
function refuseByPermission(db, entry, actorId) {
  const table = entry.table;

  // Accounts and permissions: a machine's own credential is not authority to
  // change what credentials are worth. A named person has to be answerable.
  if (requiresNamedActor(table) && actorId == null) {
    return 'unattributed_change_to_access';
  }
  if (actorId == null) return null;          // see db/modules.js on why this is allowed

  let user = null;
  try {
    user = db.prepare('SELECT id, is_active FROM users WHERE id = ?').get(actorId);
  } catch (_) { user = null; }
  if (!user) return 'actor_unknown_here';
  if (!user.is_active) return 'actor_no_longer_active';

  const mod = moduleFor(table) || 'settings';   // an unclassified table takes the strictest
  const action = ACTION_FOR_OP[entry.op] || 'edit';
  let perms = null;
  try { perms = require('../../ipc/auth').resolveEffectivePermissions(db, actorId); }
  catch (_) { perms = null; }
  if (!perms) return null;                   // cannot read them; the device's authority stands

  const p = perms[mod];
  const key = { view: 'canView', create: 'canCreate', edit: 'canEdit', delete: 'canDelete' }[action];
  if (!p || !p[key]) return `actor_may_not_${action}_${mod}`;
  return null;
}

function localRow(db, table, recordUid) {
  try { return db.prepare(`SELECT * FROM ${table} WHERE record_uid = ?`).get(recordUid) || null; }
  catch (_) { return null; }
}

/**
 * Apply one entry.
 *
 * `side` says which machine this is — 'desktop' or 'cloud' — because authority
 * is a property of the TABLE and the CLOUD, not of whoever happens to be
 * receiving. A fees row is cloud-authoritative whichever direction it travels:
 * the desktop applying it takes the cloud's value, and the cloud applying one
 * from a desktop keeps its own and records what arrived.
 */
function applyEntry(db, entry, { side = 'desktop', actorId = null } = {}) {
  if (!entry || !entry.table || !entry.record_uid || !entry.op) {
    return { status: 'refused', reason: 'malformed_entry' };
  }
  if (!isSynced(entry.table)) return { status: 'refused', reason: 'table_not_synced' };

  const cols = columnsOf(db, entry.table);
  if (!cols) return { status: 'refused', reason: 'unknown_table' };
  if (!cols.has('record_uid')) return { status: 'refused', reason: 'identity_not_migrated' };

  if (seen(db, entry)) return { status: 'noop', reason: 'already_applied' };

  const authority = authorityFor(entry.table);
  const incomingWins = authority === 'cloud' ? side === 'desktop' : false;
  const user = actorId != null ? actorId : wire.actor(db, entry);

  const resolved = wire.resolve(db, entry);
  if (!resolved.ok) {
    // The one case that is neither success nor failure. Nothing is written and
    // nothing is remembered, so the entry is tried again next cycle.
    return { status: 'deferred', reason: 'awaiting_' + resolved.missing.join(','), missing: resolved.missing };
  }

  // Checked after the references resolve and before anything is written, so a
  // refusal is recorded once rather than on every retry of a deferred entry.
  const refusal = refuseByPermission(db, entry, user);
  if (refusal) {
    recordConflict(db, {
      change_type: `sync:${entry.op}`, change_uuid: entry.entry_uid,
      entity_type: entry.table, field: null,
      cloud_value: String(refusal),
      local_value: entry.after ? JSON.stringify(entry.after).slice(0, 2000) : null,
      user_id: user,
    });
    remember(db, entry, 'refused');
    return { status: 'refused', reason: refusal };
  }

  const existing = localRow(db, entry.table, entry.record_uid);

  if (entry.op === 'delete') return applyDelete(db, entry, { existing, authority, incomingWins, user });
  if (!entry.after) return { status: 'refused', reason: 'no_row_image' };

  // The row as this database must store it: the sender's image, minus its own
  // numbering, with every foreign key translated, and minus any column this
  // database does not have — a desktop a version behind receives entries that
  // mention columns it has never heard of, and dropping them is better than
  // refusing the row.
  const incoming = {};
  for (const [k, v] of Object.entries(entry.after)) {
    if (NEVER_COPIED.has(k) || !cols.has(k)) continue;
    incoming[k] = v;
  }
  for (const [k, v] of Object.entries(resolved.columns)) if (cols.has(k)) incoming[k] = v;
  if (!Object.keys(incoming).length) return { status: 'refused', reason: 'nothing_to_write' };

  if (!existing) return insertRow(db, entry, incoming, { authority, user });
  return updateRow(db, entry, incoming, { existing, authority, incomingWins, user });
}

function insertRow(db, entry, incoming, { authority, user }) {
  // Money, on the way in, for the second time under a different entry id. The
  // ledger above catches the keyed case; this catches the unkeyed one, because
  // a payment row whose uid is already here is already here.
  const names = ['record_uid', ...Object.keys(incoming)];
  const values = [entry.record_uid, ...Object.values(incoming)];
  try {
    db.prepare(`INSERT INTO ${entry.table} (${names.map(n => `"${n}"`).join(', ')})
                VALUES (${names.map(() => '?').join(', ')})`).run(...values);
  } catch (e) {
    const message = String((e && e.message) || e);
    // A unique constraint on something other than record_uid: two machines
    // minted the same receipt number, or the same register row for one pupil
    // and one day. Recorded, not retried into a loop, and never a silent loss.
    recordConflict(db, {
      change_type: `sync:${entry.op}`, change_uuid: entry.entry_uid,
      entity_type: entry.table, field: null,
      cloud_value: JSON.stringify(entry.after).slice(0, 2000),
      local_value: message.slice(0, 500), user_id: user,
      student_id: incoming.student_id || null, term_id: incoming.term_id || null,
    });
    remember(db, entry, 'conflict');
    return { status: 'conflict', reason: 'constraint', detail: message };
  }
  remember(db, entry, 'applied');
  return { status: 'applied', op: 'insert', authority };
}

function updateRow(db, entry, incoming, { existing, authority, incomingWins, user }) {
  // Append-only: a row that is here is final. The whole point of the
  // classification is that these are never reconciled — a second copy of a
  // payment is not an edit of the first one.
  if (authority === 'append') {
    remember(db, entry, 'noop');
    return { status: 'noop', reason: 'append_only_row_exists', authority };
  }
  // Money that is not append-only — a bill, a discount — is still never
  // rewritten by an entry that believes it is creating it.
  if (entry.op === 'insert' && isFinancial(entry.table)) {
    remember(db, entry, 'noop');
    return { status: 'noop', reason: 'financial_row_exists', authority };
  }

  const base = entry.before || undefined;
  // The before image's foreign keys, as THIS database numbers them. Compared
  // raw they are the sender's integers, and the comparison would be between
  // two databases' numbering rather than between two values. See
  // wire.resolveBefore for why a reference it cannot find is simply dropped.
  const baseRefs = wire.resolveBefore(db, entry);
  const sets = {}; const conflicts = [];
  const accounts = entry.table === 'users';
  let newer = null;

  for (const [column, value] of Object.entries(incoming)) {
    const baseValue = Object.prototype.hasOwnProperty.call(baseRefs, column)
      ? baseRefs[column]
      : (base && Object.prototype.hasOwnProperty.call(base, column) && !(entry.before_refs || {})[column]
        ? base[column] : undefined);
    // An account column the sender did not change is not a clash: a sign-in
    // elsewhere must never put back a password changed here.
    if (accounts && baseValue !== undefined && sameValue(baseValue, value)) continue;
    const verdict = decide(existing[column], baseValue, value);
    if (verdict === 'noop') continue;
    if (verdict === 'applied') { sets[column] = value; continue; }

    // A genuine clash. Whoever does not win has their value written down.
    conflicts.push(column);
    let wins = incomingWins;
    if (accounts && CREDENTIAL_FIELDS.has(column)) {
      if (newer === null) {
        const localAt = credentialsChangedAt(db, entry.record_uid);
        const theirs = String(entry.happened_at || '');
        newer = !!theirs && (!localAt || theirs > String(localAt));
      }
      wins = newer;
    }
    if (wins) sets[column] = value;
    recordConflict(db, {
      change_type: `sync:${entry.op}`, change_uuid: entry.entry_uid,
      entity_type: entry.table, field: column,
      base_value: baseValue === undefined ? null : baseValue,
      cloud_value: wins ? existing[column] : value,
      local_value: wins ? value : existing[column],
      student_id: existing.student_id || null,
      subject_id: existing.subject_id || null,
      term_id: existing.term_id || null,
      user_id: user,
    });
  }

  if (!Object.keys(sets).length) {
    remember(db, entry, conflicts.length ? 'conflict' : 'noop');
    return conflicts.length
      ? { status: 'conflict', fields: conflicts, authority }
      : { status: 'noop', reason: 'identical', authority };
  }

  const names = Object.keys(sets);
  try {
    db.prepare(`UPDATE ${entry.table} SET ${names.map(n => `"${n}" = ?`).join(', ')}
                 WHERE record_uid = ?`).run(...names.map(n => sets[n]), entry.record_uid);
  } catch (e) {
    remember(db, entry, 'conflict');
    return { status: 'conflict', reason: 'constraint', detail: String((e && e.message) || e) };
  }
  remember(db, entry, conflicts.length ? 'conflict' : 'applied');
  return conflicts.length
    ? { status: 'conflict', fields: conflicts, applied: names, authority }
    : { status: 'applied', op: 'update', fields: names, authority };
}

function applyDelete(db, entry, { existing, authority, user }) {
  if (!existing) {
    // Nothing to delete. Remembered all the same, so a redelivery of the same
    // tombstone does not keep being considered.
    remember(db, entry, 'noop');
    return { status: 'noop', reason: 'already_absent', authority };
  }
  // A deletion beats an edit, because the alternative — keeping a row the
  // school deleted — is worse than losing an edit that is written down here.
  // What the row held locally is recorded in full before it goes, which is the
  // brief's "never silently overwrite important records".
  recordConflict(db, {
    change_type: 'sync:delete', change_uuid: entry.entry_uid,
    entity_type: entry.table, field: null,
    base_value: null,
    cloud_value: 'deleted',
    local_value: JSON.stringify(existing).slice(0, 2000),
    student_id: existing.student_id || null,
    subject_id: existing.subject_id || null,
    term_id: existing.term_id || null,
    user_id: user,
  });
  try {
    db.prepare(`DELETE FROM ${entry.table} WHERE record_uid = ?`).run(entry.record_uid);
  } catch (e) {
    // A child row still points at it. Deferred rather than refused: the child's
    // own tombstone is probably in the same batch, a little further on.
    remember(db, entry, 'conflict');
    return { status: 'conflict', reason: 'still_referenced', detail: String((e && e.message) || e) };
  }
  remember(db, entry, 'applied');
  return { status: 'applied', op: 'delete', authority };
}

module.exports = { applyEntry, decide, sameValue, recordConflict, seen, columnsOf, refuseByPermission };
