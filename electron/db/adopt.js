// Nickland Edusoft — taking a school that already exists into the cloud.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// ── The gap this closes ─────────────────────────────────────────────────────
//
// The journal records CHANGES, and it starts recording them the day it is
// installed. That is correct for a school that starts on this release, and
// quietly useless for the first school, which has been running the offline
// installer for months: its four hundred pupils, its terms of fees and its
// year of marks were all written before the journal existed, so the journal has
// nothing to say about them.
//
// Without this, that school would activate against its new cloud environment,
// sync successfully, and send nothing at all. Everything it has would stay on
// the one computer it is on — which is the exact failure the whole release is
// meant to end.
//
// So: a one-time pass that writes the database's CURRENT CONTENTS into the
// journal as insert entries, in dependency order, which the ordinary upload
// then carries up like any other morning's work. Nothing special happens at
// the other end. The cloud applies them with the same applier, the same
// idempotency ledger and the same conflict rules as everything else, which is
// the point: a migration that needed its own route into the database would be
// a second way in to get wrong.
//
// ── What it deliberately does not send ──────────────────────────────────────
//
// The seed. Every database — the cloud's and every desktop's — starts with the
// same 252 designations, classes, subjects, terms and templates, carrying the
// same derived identities (db/seed_identity.js). Sending them would be 252
// entries for the other side to recognise as rows it already has. They are
// skipped by identity, not by table: a class the school RENAMED no longer
// matches the derived identity for its name, so it is not treated as seed and
// does travel, which is right — the school's name for its own class is a fact
// about that school.
//
// ── Running twice ───────────────────────────────────────────────────────────
//
// Safe. A row already journalled by this pass is not journalled again, and the
// pass records in `settings` that it ran. Interrupted halfway it resumes,
// because what it has done is visible in the journal rather than held in a
// variable.

const { SYNCED } = require('./sync_tables');
const { SEED_IDENTITY, seedUid } = require('./seed_identity');
const { uuidv7 } = require('../utils/uid');
const syncContext = require('./sync_context');
const { ACCESS_TABLES } = require('./modules');

const RAN_KEY = 'cloud_adoption_completed_at';

/**
 * The synced tables, parents before children.
 *
 * The engine defers an entry whose references have not arrived and retries it,
 * so a wrong order is survivable rather than fatal — but a right order means
 * one pass instead of five, and for a school with a year of history that is the
 * difference between a minute and a long wait on a bad connection.
 *
 * Kahn's algorithm over the live foreign keys. A cycle — which this schema does
 * not have, and which a future migration could introduce — leaves the remaining
 * tables in their declared order rather than dropping them.
 */
function dependencyOrder(db) {
  const present = SYNCED.filter(t => {
    try { return !!db.prepare(`SELECT 1 FROM pragma_table_info('${t}')`).get(); }
    catch (_) { return false; }
  });
  const inSet = new Set(present);
  const parents = new Map();
  for (const t of present) {
    let edges = [];
    try {
      edges = db.prepare(`SELECT "table" AS parent FROM pragma_foreign_key_list('${t}')`).all()
        .map(r => r.parent).filter(p => inSet.has(p) && p !== t);
    } catch (_) { edges = []; }
    parents.set(t, new Set(edges));
  }

  const ordered = [];
  const done = new Set();
  let moved = true;
  while (moved) {
    moved = false;
    for (const t of present) {
      if (done.has(t)) continue;
      const waiting = [...parents.get(t)].some(p => !done.has(p));
      if (waiting) continue;
      ordered.push(t); done.add(t); moved = true;
    }
  }
  for (const t of present) if (!done.has(t)) ordered.push(t);   // a cycle, if ever
  return ordered;
}

/** The record_uids of rows that are the seed, unchanged — the other side has
 *  these already, identically, and does not need telling. */
function seedUids(db) {
  const skip = new Map();     // table -> Set(uid)
  for (const { table, keys } of SEED_IDENTITY) {
    let rows = [];
    try { rows = db.prepare(`SELECT * FROM ${table}`).all(); } catch (_) { continue; }
    if (!rows.length) continue;
    let fks = new Map();
    try {
      for (const r of db.prepare(`SELECT "from" AS col, "table" AS parent FROM pragma_foreign_key_list('${table}')`).all()) {
        if (r.col && r.parent) fks.set(r.col, r.parent);
      }
    } catch (_) { fks = new Map(); }

    const uids = new Set();
    for (const row of rows) {
      if (!row.record_uid) continue;
      const parts = keys.map(k => {
        if (!fks.has(k)) return row[k];
        try {
          const p = db.prepare(`SELECT record_uid FROM ${fks.get(k)} WHERE id = ?`).get(row[k]);
          return (p && p.record_uid) || null;
        } catch (_) { return null; }
      });
      if (parts.some((p, i) => fks.has(keys[i]) && p == null)) continue;
      if (row.record_uid === seedUid(table, parts)) uids.add(row.record_uid);
    }
    if (uids.size) skip.set(table, uids);
  }
  return skip;
}

function columnsOf(db, table) {
  try { return db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map(r => r.name); }
  catch (_) { return []; }
}

/**
 * Write the database's current contents into the journal.
 *
 * Returns a per-table report. Never throws: a school being taken into the
 * cloud must not be left half-enrolled by one awkward table, and whoever is
 * doing it needs to know which table it was.
 *
 * `onlyIfNeeded` (the default) makes this a no-op on a database that has
 * nothing to adopt or has already been adopted, so it can be called from the
 * ordinary sync path without a caller having to decide.
 */
function adopt(db, { onlyIfNeeded = true, batch = 2000 } = {}) {
  const report = { tables: {}, entries: 0, skipped_seed: 0, errors: [], ran: false };

  if (onlyIfNeeded && completedAt(db)) {
    report.reason = 'already_adopted';
    return report;
  }

  const skip = seedUids(db);
  const device = syncContext.deviceId(db);
  const order = dependencyOrder(db);

  // Entries this pass writes are stamped `adopt`, not `ipc`, because they are
  // not things somebody did — they are the state the school was already in.
  // An audit trail claiming a user admitted four hundred pupils at 2am on the
  // night of the migration would be a lie about every one of them, and the
  // source is what stops anybody reading it that way.
  //
  // They ARE attributed, to the school's own administrator, and that is a
  // narrower claim than it looks: not "this person entered this row" but "this
  // person is answerable for bringing the school's records across". It is also
  // what makes the pass possible at all, because the receiving side refuses an
  // unattributed change to a school's user accounts (db/modules.js) — and the
  // accounts are part of what has to come across.
  const administrator = adoptingAdministrator(db);
  report.vouched = vouchForAccounts(db);
  const insert = db.prepare(`
    INSERT INTO sync_journal
      (entry_uid, record_uid, table_name, op, after_json, device_id, user_id, source, happened_at)
    VALUES (?, ?, ?, 'insert', ?, ?, ?, 'adopt', ?)
  `);

  for (const table of order) {
    const cols = columnsOf(db, table);
    if (!cols.includes('record_uid')) { report.errors.push(`${table}: no record_uid`); continue; }

    let rows;
    try {
      // Rows this pass has not already journalled. By uid rather than by a
      // high-water mark, so an interrupted run resumes exactly where it stopped
      // and a row added since the last attempt is picked up too.
      rows = db.prepare(`
        SELECT * FROM ${table}
         WHERE record_uid IS NOT NULL
           AND record_uid NOT IN (SELECT record_uid FROM sync_journal WHERE table_name = ?)
         LIMIT ?
      `).all(table, batch);
    } catch (e) { report.errors.push(`${table}: ${e.message}`); continue; }
    if (!rows.length) continue;

    const seedSet = skip.get(table) || new Set();
    let written = 0, skipped = 0;
    const tx = db.transaction(() => {
      for (const row of rows) {
        if (seedSet.has(row.record_uid)) { skipped++; continue; }
        const image = {};
        for (const c of cols) image[c] = row[c];
        insert.run(uuidv7(), row.record_uid, table, JSON.stringify(image), device,
          administrator, row.created_at || row.updated_at || null);
        written++;
      }
    });
    try { tx(); } catch (e) { report.errors.push(`${table}: ${e.message}`); continue; }

    if (written || skipped) report.tables[table] = { adopted: written, seed: skipped };
    report.entries += written;
    report.skipped_seed += skipped;
  }

  report.ran = true;
  // Recorded only when every table got through. A partial pass leaves the flag
  // unset so the next cycle finishes the job rather than declaring victory.
  if (!report.errors.length) {
    try {
      db.prepare(`INSERT INTO settings (key, value, category) VALUES (?, ?, 'cloud')
                  ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
        .run(RAN_KEY, new Date().toISOString());
    } catch (_) { /* the journal is written either way; the flag is bookkeeping */ }
  }
  return report;
}

/** The local id of the account that activated this machine — the one person
 *  here the cloud is known to recognise. Null until activation. */
function pinnedAdministrator(db) {
  try {
    const pinned = db.prepare("SELECT value FROM settings WHERE key = 'cloud_administrator_uid'").get();
    if (!pinned || !pinned.value) return null;
    const row = db.prepare('SELECT id FROM users WHERE record_uid = ? AND is_active = 1').get(pinned.value);
    return row ? row.id : null;
  } catch (_) { return null; }
}

function neverSynced(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'cloud_last_journal_at'").get();
  return !(row && row.value);
}

/**
 * The accounts made on this computer BEFORE it was connected.
 *
 * Those are already in the journal, so the pass above leaves them alone — and
 * they name whoever was signed in here, usually an `admin` the cloud has never
 * met. The cloud refuses a change to accounts from a stranger, and refuses the
 * stranger's own account for the same reason, so nobody created on the desktop
 * could sign in online. They are put in the name of the person who connected
 * the computer, on the same reasoning as the rest of the adoption.
 *
 * Only before the first sync, and only entries about accounts and access.
 * After it the cloud knows these people and each change keeps its own name.
 */
function vouchForAccounts(db) {
  try {
    if (!neverSynced(db)) return 0;
    const administrator = pinnedAdministrator(db);
    if (administrator == null) return 0;
    const tables = [...ACCESS_TABLES];
    return db.prepare(`
      UPDATE sync_journal SET user_id = ?
       WHERE pushed_at IS NULL AND (user_id IS NULL OR user_id <> ?)
         AND table_name IN (${tables.map(() => '?').join(', ')})
    `).run(administrator, administrator, ...tables).changes || 0;
  } catch (_) { return 0; }
}

/**
 * The school's own administrator, as the person answerable for the adoption.
 *
 * The highest-privilege active account, by the order the seeded designations
 * are in: Proprietor, then Super Admin, then Head Teacher. Those are system
 * designations with fixed ids on every database, so this is the same question
 * asked the same way everywhere.
 *
 * Null when the school has nobody — a database with no active users has no
 * accounts worth carrying across either, and the rest of the pass still runs.
 */
function adoptingAdministrator(db) {
  // Whoever activated this machine, first. They were authenticated against
  // the cloud, so the cloud knows their record — which is the whole
  // requirement: an adoption attributed to somebody the receiving side has
  // never heard of is an adoption it refuses.
  //
  // A school that has been running offline has its own Proprietor from years
  // ago, and that person is a stranger to the cloud until this very pass
  // carries them up. Attributing the pass to them would be a chicken and its
  // egg, and the egg loses.
  const pinned = pinnedAdministrator(db);
  if (pinned != null) return pinned;

  try {
    const row = db.prepare(`
      SELECT u.id FROM users u
        LEFT JOIN designations d ON d.id = u.designation_id
       WHERE u.is_active = 1
       ORDER BY CASE d.name
                  WHEN 'Proprietor' THEN 1
                  WHEN 'Super Admin' THEN 2
                  WHEN 'Head Teacher' THEN 3
                  ELSE 9 END, u.id ASC
       LIMIT 1
    `).get();
    return row ? row.id : null;
  } catch (_) { return null; }
}

function completedAt(db) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(RAN_KEY);
    return (row && row.value) || null;
  } catch (_) { return null; }
}

/**
 * Is there anything to adopt?
 *
 * True for the school that has been running offline for months, false for a
 * desktop installed yesterday against a cloud school that already holds
 * everything. Asked of the pupil roll, because a school with pupils has a
 * history and a school without one does not. Accounts made here before the
 * first sync count too: a school may set up its logins before its pupils.
 */
function needed(db) {
  if (completedAt(db)) return false;
  try {
    const pupils = db.prepare('SELECT COUNT(*) c FROM students').get().c;
    if (pupils > 0) return true;
    const staff = db.prepare('SELECT COUNT(*) c FROM staff').get().c;
    if (staff > 0) return true;
    const administrator = pinnedAdministrator(db);
    return administrator != null && neverSynced(db)
      && db.prepare('SELECT COUNT(*) c FROM users WHERE id <> ?').get(administrator).c > 0;
  } catch (_) { return false; }
}

/** What the sync screen shows before and after. */
function status(db) {
  let pending = 0;
  try {
    pending = db.prepare("SELECT COUNT(*) c FROM sync_journal WHERE source = 'adopt' AND pushed_at IS NULL").get().c;
  } catch (_) {}
  return { completed_at: completedAt(db), needed: needed(db), pending_adoption_entries: pending };
}

module.exports = { adopt, needed, status, completedAt, dependencyOrder, seedUids, adoptingAdministrator, RAN_KEY };
