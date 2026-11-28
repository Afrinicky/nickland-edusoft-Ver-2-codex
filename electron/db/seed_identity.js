// Nickland Edusoft — the rows every school starts with have the same identity
// on every machine.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// ── The bug this exists to prevent ──────────────────────────────────────────
//
// A school now has two databases that were seeded independently. The cloud ran
// `cloud-python/schema/seed.sql`; the desktop ran `seedDefaults` in
// database.js. Both produced the same 252 rows — ten designations, fourteen
// classes, seventeen subjects, three terms — and both allocated each of them a
// freshly generated record_uid.
//
// Which means "Primary 1" has one identity in the cloud and a different one on
// the desktop. Everything follows from that, and none of it is subtle:
//
//   * A pupil admitted on the desktop references class uid X. The cloud has
//     never heard of uid X, so the entry waits for a class that will never
//     arrive and the pupil never syncs. The sync screen says "waiting".
//   * Worse, if the engine had been willing to apply it anyway, the desktop
//     would push its own fourteen classes up as new rows, and the school would
//     open its class list to find Primary 1 twice, Primary 2 twice, and every
//     subject duplicated.
//
// ── The fix: derive the identity instead of generating it ────────────────────
//
// Exactly the reasoning the journal already uses for idempotency keys. A random
// id is useless for anything two machines have to agree about; a DERIVED id
// agrees by construction. "Primary 1" is Primary 1 in every school database
// there will ever be, so its uid is computed from what it IS:
//
//     uid = hash('class_groups' | 'Primary 1')
//
// Both machines compute the same uid without ever having spoken, the references
// resolve, and the seed rows arriving from the other side are recognised as the
// rows already present — a no-op rather than a duplicate.
//
// ── Why UUIDv8 and not v7 ───────────────────────────────────────────────────
//
// v7 encodes a timestamp, and these have no meaningful creation time: the whole
// point is that two machines produce the same value at different moments. v8 is
// the version RFC 9562 reserves for application-defined layouts, which is
// precisely what this is. Shape, uniqueness and the variant bits are identical,
// so nothing downstream can tell the difference — and `isUuid` accepts it.
//
// ── Dependency order matters ────────────────────────────────────────────────
//
// A term's natural key includes its academic year, and a year is identified by
// its own derived uid — so years must be settled before terms. The list below
// is in that order and is walked in that order. A key column that is a foreign
// key is replaced by the PARENT'S UID rather than the parent's integer, because
// the integer is the thing we are trying to stop depending on.

const crypto = require('crypto');

/**
 * The seeded tables, in dependency order, with the columns that identify a row
 * to a human. Each is a natural key: the thing you would say to tell somebody
 * which row you meant.
 */
const SEED_IDENTITY = [
  { table: 'academic_years', keys: ['label'] },
  { table: 'terms', keys: ['academic_year_id', 'term_number'] },
  { table: 'class_groups', keys: ['name'] },
  { table: 'subjects', keys: ['name'] },
  { table: 'class_subjects', keys: ['class_group_id', 'subject_id'] },
  { table: 'designations', keys: ['name'] },
  { table: 'designation_permissions', keys: ['designation_id', 'module'] },
  { table: 'grading_bands', keys: ['remark'] },
  { table: 'notification_templates', keys: ['name', 'channel'] },
];

/**
 * A UUIDv8 derived from a table and a natural key.
 *
 * Stable for all time: change this function and every school's seed rows get
 * new identities, which on a school that has already synced means its classes
 * and subjects duplicate. It is not a detail that can be tidied later.
 */
function seedUid(table, parts) {
  const material = [String(table), ...parts.map(p => (p == null ? '\u0000' : String(p)))].join('|');
  const h = crypto.createHash('sha256').update(material).digest('hex');
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    '8' + h.slice(13, 16),                                   // version 8
    (((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)) + h.slice(17, 20),  // variant 10
    h.slice(20, 32),
  ].join('-');
}

const fkCache = new WeakMap();

function foreignKeys(db, table) {
  let perDb = fkCache.get(db);
  if (!perDb) { perDb = new Map(); fkCache.set(db, perDb); }
  if (perDb.has(table)) return perDb.get(table);
  let map = new Map();
  try {
    for (const r of db.prepare(`SELECT "from" AS col, "table" AS parent FROM pragma_foreign_key_list('${table}')`).all()) {
      if (r.col && r.parent) map.set(r.col, r.parent);
    }
  } catch (_) { map = new Map(); }
  perDb.set(table, map);
  return map;
}

function parentUid(db, parent, id) {
  if (id == null) return null;
  try {
    const row = db.prepare(`SELECT record_uid FROM ${parent} WHERE id = ?`).get(id);
    return (row && row.record_uid) || null;
  } catch (_) { return null; }
}

/**
 * Give every seeded row its derived identity.
 *
 * Idempotent: the same row computes the same uid every time, so running this
 * on a database that has already had it done changes nothing.
 *
 * `onlyUnassigned` exists for the one case where rewriting would be wrong — a
 * database whose rows have already been synced somewhere under their current
 * ids. Default false, because the common case is the opposite: a desktop that
 * has never synced and must be made to agree with the cloud before it does.
 *
 * Collisions are skipped rather than forced. If the derived uid is already on
 * a DIFFERENT row — a school that renamed a class to the name of another — the
 * row keeps what it has and is reported, because two rows with one identity is
 * a worse state than one row with an underived identity.
 */
function applySeedIdentity(db, { onlyUnassigned = false } = {}) {
  const report = { assigned: 0, unchanged: 0, skipped: [], tables: 0 };

  // Identity is not recomputed on a database that has already synced.
  //
  // A uid may be derived from a row's natural key, but once the row has been
  // somewhere the key is no longer allowed to decide it: a school that renames
  // "Basic 1" to "Primary One" must not thereby be given a different class.
  // So the derivation is a one-time reconciliation — it brings a desktop into
  // agreement with the cloud BEFORE the two have ever spoken — and after that
  // the uid a row holds is the uid it keeps.
  if (hasEverSynced(db)) {
    report.skipped.push('this database has synced before; identity is settled');
    return report;
  }

  for (const { table, keys } of SEED_IDENTITY) {
    let rows;
    try { rows = db.prepare(`SELECT * FROM ${table}`).all(); }
    catch (_) { continue; }
    if (!rows.length) continue;
    const cols = new Set(db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map(r => r.name));
    if (!cols.has('record_uid') || !keys.every(k => cols.has(k))) {
      report.skipped.push(`${table}: no record_uid or key column missing`);
      continue;
    }
    report.tables++;

    const fks = foreignKeys(db, table);
    const update = db.prepare(`UPDATE ${table} SET record_uid = ? WHERE id = ?`);

    for (const row of rows) {
      if (onlyUnassigned && row.record_uid) { report.unchanged++; continue; }
      const parts = keys.map(k => (fks.has(k) ? parentUid(db, fks.get(k), row[k]) : row[k]));
      // A key that cannot be resolved cannot produce a stable id. Leave it be:
      // a half-derived uid is indistinguishable from a derived one and would
      // silently fail to match the other side.
      if (parts.some((p, i) => fks.has(keys[i]) && p == null)) {
        report.skipped.push(`${table} #${row.id}: ${keys[parts.findIndex((p, i) => fks.has(keys[i]) && p == null)]} unresolved`);
        continue;
      }
      const uid = seedUid(table, parts);
      if (row.record_uid === uid) { report.unchanged++; continue; }
      try {
        const clash = db.prepare(`SELECT id FROM ${table} WHERE record_uid = ? AND id <> ?`).get(uid, row.id);
        if (clash) { report.skipped.push(`${table} #${row.id}: identity already held by #${clash.id}`); continue; }
        update.run(uid, row.id);
        report.assigned++;
      } catch (e) {
        report.skipped.push(`${table} #${row.id}: ${e.message}`);
      }
    }
  }
  return report;
}

/**
 * The seed is not news.
 *
 * Every database starts with these rows, so a fresh desktop has 252 journal
 * entries about them before anybody has done anything — and offering them to a
 * cloud that already has the identical rows is 252 round trips to achieve
 * nothing. They stay in the journal, because the journal is this machine's
 * record of its own history; they are marked as already delivered.
 *
 * Safe precisely BECAUSE the identities are derived: the cloud's copy of each
 * row is the same row, not a different one that happens to look similar.
 */
/**
 * Has this database ever successfully exchanged journal entries with the cloud?
 *
 * The question both passes below turn on. Before the first exchange a uid is
 * still negotiable and the seed is still "what every database starts with";
 * after it, a uid is a name something else is using and the journal is a record
 * somebody is relying on.
 */
function hasEverSynced(db) {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'cloud_last_journal_at'").get();
    if (row && row.value) return true;
  } catch (_) { /* a database too old to have the setting has not synced */ }
  try {
    const pushed = db.prepare('SELECT COUNT(*) c FROM sync_journal WHERE pushed_at IS NOT NULL').get();
    // Entries the seed-settling pass itself marked are not evidence of a sync,
    // so this asks specifically about entries somebody acknowledged.
    if (pushed && pushed.c > 0) {
      const real = db.prepare(`SELECT COUNT(*) c FROM sync_journal
                                WHERE pushed_at IS NOT NULL AND source NOT IN ('seed', 'adopt')`).get();
      return !!(real && real.c > 0);
    }
  } catch (_) {}
  return false;
}

function settleSeedJournal(db) {
  if (hasEverSynced(db)) return 0;
  // Which rows are seed rows is not a guess and not a timestamp: a row is a
  // seed row exactly when its identity is the DERIVED one. So the test is
  // "does this uid equal what applySeedIdentity would compute", which cannot
  // mistake a subject a school added itself — that one has a generated uid and
  // must sync — for one that came out of the seed.
  let settled = 0;
  for (const { table, keys } of SEED_IDENTITY) {
    let uids = [];
    try {
      uids = db.prepare(`SELECT record_uid FROM ${table} WHERE record_uid IS NOT NULL`)
        .all().map(r => r.record_uid);
    } catch (_) { continue; }
    if (!uids.length) continue;
    const derived = new Set();
    let rows = [];
    try { rows = db.prepare(`SELECT * FROM ${table}`).all(); } catch (_) { continue; }
    const fks = foreignKeys(db, table);
    for (const row of rows) {
      const parts = keys.map(k => (fks.has(k) ? parentUid(db, fks.get(k), row[k]) : row[k]));
      if (parts.some((p, i) => fks.has(keys[i]) && p == null)) continue;
      if (row.record_uid === seedUid(table, parts)) derived.add(row.record_uid);
    }
    if (!derived.size) continue;
    const list = [...derived];
    try {
      const r = db.prepare(`
        UPDATE sync_journal SET pushed_at = datetime('now')
         WHERE pushed_at IS NULL AND table_name = ?
           AND record_uid IN (${list.map(() => '?').join(', ')})
      `).run(table, ...list);
      settled += r.changes || 0;
    } catch (_) { /* a journal that cannot be settled is only noisy, not wrong */ }
  }
  return settled;
}

module.exports = { SEED_IDENTITY, seedUid, applySeedIdentity, settleSeedJournal, hasEverSynced };
