// Nickland Edusoft — the sync engine: the journal's consumer.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Phase 2 built the journal and left it with nothing reading it. This reads it,
// in both directions, and it is the piece the brief's list of requirements is
// actually about:
//
//   uploading local creates and modifies        upload()
//   downloading cloud changes                   download()
//   deletions and tombstones                    carried as entries like any
//                                               other; see apply_entry.js
//   reliable ordering and dependency handling   wire.js refs + the inbox drain
//   resumable after interruption                the inbox and two cursors
//   idempotent processing                       sync_applied, on two keys
//   conflict detection and resolution           authority.js + sync_conflicts
//   audit trail naming device and user          already on every entry
//
// ── Why receiving and applying are two steps ────────────────────────────────
//
// The obvious loop — fetch a page, apply it, save the cursor — has a hole that
// only shows up in practice: an entry can arrive before the row it depends on,
// because one transaction's entries were split across two pages. Applying it is
// wrong, dropping it is worse, and refusing to advance the cursor past it means
// one such entry stalls the school's download indefinitely.
//
// So a pull writes entries into `sync_inbox` and advances the cursor — the
// cursor's promise is "this work is durably HERE", not "this work is applied" —
// and a separate drain applies them, repeatedly, keeping what is not yet
// applicable. An interruption at any point loses nothing: the inbox is on disk
// and the drain is idempotent.
//
// ── The echo ────────────────────────────────────────────────────────────────
//
// Applying an incoming entry writes rows, the triggers journal those writes,
// and without care the desktop pushes the cloud's own change straight back —
// forever. The entries are kept, because they are this machine's audit trail of
// what it was told, but they are marked as already pushed. One line, and the
// loop that would otherwise be impossible to see from any single file.

const journal = require('../../db/journal');
const syncContext = require('../../db/sync_context');
const wire = require('./wire');
const { applyEntry } = require('./apply_entry');

const PUSH_BATCH = 200;
const PULL_PAGE = 500;
const PULL_ROUNDS = 20;

// How many times an entry may fail to find its dependencies before it is left
// alone. Not dropped — parked, visible on the sync screen, because an entry
// that can never apply is a fault to be investigated rather than retried
// every minute for a term.
const MAX_ATTEMPTS = 25;

function cursor(db, name) {
  try {
    const row = db.prepare('SELECT position FROM sync_cursor WHERE name = ?').get(name);
    return row ? row.position : '0';
  } catch (_) { return '0'; }
}

function setCursor(db, name, position) {
  try {
    db.prepare(`
      INSERT INTO sync_cursor (name, position, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT (name) DO UPDATE SET position = excluded.position, updated_at = excluded.updated_at
    `).run(name, String(position));
    return true;
  } catch (_) { return false; }
}

// ── up ──────────────────────────────────────────────────────────────────────

/**
 * Hand this machine's pending journal entries to the cloud.
 *
 * `post(entries)` is injected rather than built here: the desktop posts over
 * HTTPS, the LAN host posts to the office PC, and the tests post into a second
 * SQLite database. All three are the same sequence of steps, and a transport
 * baked in would have meant three copies of them.
 *
 * It must answer `{ ok, accepted: [entry_uid], deferred: [entry_uid] }`.
 * Anything not in `accepted` stays pending — that is the whole of what
 * "never lose a transaction" amounts to in code.
 */
async function upload(db, post, { batch = PUSH_BATCH } = {}) {
  journal.stampFinancialKeys(db);

  const rows = journal.pending(db, batch);
  if (!rows.length) return { ok: true, pushed: 0, pending: 0 };

  let entries;
  try { entries = rows.map(r => wire.encode(db, r)); }
  catch (e) { return { ok: false, error: 'encode_failed', detail: String((e && e.message) || e) }; }

  let res;
  try { res = await post(entries); }
  catch (e) { return { ok: false, error: 'transport', detail: String((e && e.message) || e) }; }

  if (!res || !res.ok) {
    return { ok: false, error: (res && res.error) || 'push_failed', pending: journal.pendingCount(db) };
  }

  // Exactly what was accepted, by id. Not "everything up to here": a partial
  // acceptance is the normal case, and advancing past an entry the cloud did
  // not take is how a morning's work disappears.
  const accepted = Array.isArray(res.accepted) ? res.accepted : [];
  const marked = journal.markPushed(db, accepted);

  setCursor(db, 'upload', rows[rows.length - 1].seq);
  try { journal.prune(db); } catch (_) {}

  return {
    ok: true,
    pushed: marked,
    offered: entries.length,
    deferred: (res.deferred || []).length,
    rejected: entries.length - accepted.length - (res.deferred || []).length,
    pending: journal.pendingCount(db),
  };
}

// ── down ────────────────────────────────────────────────────────────────────

function receive(db, entries) {
  let stored = 0;
  const stmt = db.prepare(`
    INSERT INTO sync_inbox (entry_uid, record_uid, table_name, op, payload_json, happened_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (entry_uid) DO NOTHING
  `);
  const tx = db.transaction(() => {
    for (const e of entries) {
      if (!e || !e.entry_uid) continue;
      stored += stmt.run(e.entry_uid, e.record_uid || null, e.table || null, e.op || null,
        JSON.stringify(e), e.happened_at || null).changes;
    }
  });
  tx();
  return stored;
}

/**
 * Apply what is in the inbox, in the order it happened.
 *
 * Repeated until a pass settles nothing further, which is what resolves
 * dependency order without the sender having to get the batch right: the
 * payment that was deferred on the first pass applies on the second, once the
 * pupil ahead of it has landed.
 */
function drain(db, { side = 'desktop', passes = 5, asDevice = null } = {}) {
  const report = { applied: 0, noop: 0, conflict: 0, deferred: 0, refused: 0, parked: 0, passes: 0 };

  // Everything this writes is journalled by the triggers, as it must be — it
  // is a change to this database and belongs in its audit trail. Stamping the
  // source as `sync` is what lets those entries be marked as already pushed
  // afterwards, so the cloud's own change is not sent back to it.
  let fromSeq = 0;
  try { fromSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) s FROM sync_journal').get().s; } catch (_) {}
  syncContext.stamp(db, { source: 'sync', device: asDevice });

  // Each entry is stamped with the machine and the person it CAME FROM, not
  // with whoever is applying it. "Who marked this register, and from which
  // computer" has to survive the journey — it is the question the brief asks
  // the audit trail to answer — and it is also what stops the cloud handing a
  // desktop back its own change while still telling a second desktop about it.
  const attribute = (entry) => {
    syncContext.stamp(db, {
      source: 'sync',
      device: entry.device_id || asDevice || false,
      userId: wire.actor(db, entry),
      txnId: entry.txn_id || null,
    });
  };

  try {
    for (let pass = 0; pass < passes; pass++) {
      report.passes = pass + 1;
      const rows = db.prepare(`
        SELECT rowid, entry_uid, payload_json, attempts FROM sync_inbox
         WHERE attempts < ?
         ORDER BY happened_at IS NULL, happened_at ASC, rowid ASC
         LIMIT 2000
      `).all(MAX_ATTEMPTS);
      if (!rows.length) break;

      let settledThisPass = 0;
      for (const row of rows) {
        let entry = null;
        try { entry = JSON.parse(row.payload_json); } catch (_) { entry = null; }
        if (!entry) {
          db.prepare('DELETE FROM sync_inbox WHERE rowid = ?').run(row.rowid);
          report.refused++; settledThisPass++;
          continue;
        }

        let result;
        attribute(entry);
        try { result = applyEntry(db, entry, { side }); }
        catch (e) { result = { status: 'deferred', reason: 'error:' + String((e && e.message) || e) }; }

        if (result.status === 'deferred') {
          db.prepare('UPDATE sync_inbox SET attempts = attempts + 1, last_status = ?, last_reason = ? WHERE rowid = ?')
            .run('deferred', String(result.reason || '').slice(0, 300), row.rowid);
          continue;
        }

        // Settled, whichever way. The entry leaves the inbox; what happened to
        // it is in sync_applied, and anything refused is in sync_conflicts.
        db.prepare('DELETE FROM sync_inbox WHERE rowid = ?').run(row.rowid);
        report[result.status] = (report[result.status] || 0) + 1;
        settledThisPass++;
      }

      if (!settledThisPass) break;      // nothing moved; another pass cannot help
    }

    try {
      report.deferred = db.prepare('SELECT COUNT(*) c FROM sync_inbox WHERE attempts < ?').get(MAX_ATTEMPTS).c;
      report.parked = db.prepare('SELECT COUNT(*) c FROM sync_inbox WHERE attempts >= ?').get(MAX_ATTEMPTS).c;
    } catch (_) {}
  } finally {
    // The echo. These entries stay — they are the record of what this machine
    // was told — but they are already the cloud's own knowledge, so they are
    // not offered back to it.
    try {
      db.prepare(`UPDATE sync_journal SET pushed_at = datetime('now')
                   WHERE pushed_at IS NULL AND source = 'sync' AND seq > ?`).run(fromSeq);
    } catch (_) {}
    syncContext.clear(db);
  }

  return report;
}

/**
 * Fetch the cloud's entries and apply them.
 *
 * `get(since)` must answer `{ ok, cursor, entries }`. The cursor is saved as
 * soon as the entries are in the inbox, because at that point they are on this
 * machine's disk and asking for them again would be asking for work we already
 * hold.
 */
async function download(db, get, { side = 'desktop', rounds = PULL_ROUNDS, asDevice = null } = {}) {
  let since = cursor(db, 'download');
  let received = 0, pages = 0, more = false;

  for (; pages < rounds; pages++) {
    let res;
    try { res = await get(since); }
    catch (e) {
      if (!pages) return { ok: false, error: 'transport', detail: String((e && e.message) || e) };
      break;
    }
    if (!res || !res.ok) {
      // A page that fails after earlier pages succeeded is not a failed
      // download: what is in the inbox is in the inbox, and its cursor is
      // saved. It is drained below and the rest comes next cycle.
      if (!pages) return { ok: false, error: (res && res.error) || 'pull_failed' };
      break;
    }

    const entries = res.entries || [];
    if (entries.length) receive(db, entries);
    received += entries.length;

    const next = res.cursor;
    if (next != null && String(next) !== String(since)) {
      setCursor(db, 'download', next);
      since = next;
    } else break;                            // a cursor that did not move is the end

    if (entries.length < PULL_PAGE) break;    // a short page is the last page
    more = true;
  }

  const applied = drain(db, { side, asDevice });
  return { ok: true, received, pages: pages + 1, more: more && pages >= rounds, cursor: since, applied };
}

/** One full cycle. Up first: a school's own work matters more than the news. */
async function cycle(db, { post, get, side = 'desktop' } = {}) {
  const up = post ? await upload(db, post) : { ok: true, skipped: true };
  const down = get ? await download(db, get, { side }) : { ok: true, skipped: true };
  return { ok: !!(up.ok && down.ok), upload: up, download: down };
}

/** What the sync screen shows. */
function status(db) {
  const j = journal.status(db);
  let inbox = 0, parked = 0, conflicts = 0;
  try { inbox = db.prepare('SELECT COUNT(*) c FROM sync_inbox WHERE attempts < ?').get(MAX_ATTEMPTS).c; } catch (_) {}
  try { parked = db.prepare('SELECT COUNT(*) c FROM sync_inbox WHERE attempts >= ?').get(MAX_ATTEMPTS).c; } catch (_) {}
  try { conflicts = db.prepare('SELECT COUNT(*) c FROM sync_conflicts WHERE reviewed_at IS NULL').get().c; }
  catch (_) { try { conflicts = db.prepare('SELECT COUNT(*) c FROM sync_conflicts').get().c; } catch (_) {} }
  return {
    pending_upload: j.pending,
    oldest_pending_at: j.oldest_pending_at,
    backlog_warning: j.backlog_warning,
    waiting_to_apply: inbox,
    parked, conflicts,
    upload_cursor: cursor(db, 'upload'),
    download_cursor: cursor(db, 'download'),
  };
}

/**
 * The other end of `download`: entries this database owes a given machine.
 *
 * Whoever serves a pull — the cloud, or the office PC acting as the LAN's sync
 * coordinator — answers with its journal from `since` onwards, MINUS the
 * entries that machine sent in the first place. Filtering by the originating
 * device rather than by `source` is what makes fan-out work: a change device A
 * made is withheld from A and handed to B, which is how a second desktop in the
 * same school ever learns about the first one's morning.
 */
function serve(db, { since = '0', device = null, limit = PULL_PAGE } = {}) {
  const from = Number(since) || 0;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT seq, entry_uid, record_uid, table_name, op,
             before_json, after_json, device_id, user_id, txn_id, source,
             idempotency_key, happened_at
        FROM sync_journal
       WHERE seq > ?
         AND (? IS NULL OR device_id IS NULL OR device_id <> ?)
       ORDER BY seq ASC
       LIMIT ?
    `).all(from, device, device, Math.max(1, Math.min(PULL_PAGE, limit)));
  } catch (_) { return { ok: true, cursor: String(from), entries: [] }; }

  const entries = rows.map(r => wire.encode(db, r));
  const next = rows.length ? rows[rows.length - 1].seq : from;
  return { ok: true, cursor: String(next), entries };
}

/**
 * The other end of `upload`: take a batch and say, entry by entry, what
 * happened to it.
 *
 * `deferred` is reported separately from `accepted` on purpose. A deferred
 * entry has NOT been taken — the sender must keep it and offer it again — and
 * folding the two together would be the sender marking as delivered something
 * that was never applied.
 */
function accept(db, entries, { side = 'cloud', device = null } = {}) {
  const accepted = [], deferred = [], refused = [];
  const stored = receive(db, entries || []);
  const report = drain(db, { side, asDevice: device });

  // What is still in the inbox was not taken. Everything else was settled —
  // applied, already known, or refused with its reason written down — and in
  // each of those cases the sender is free to stop offering it.
  for (const e of entries || []) {
    if (!e || !e.entry_uid) continue;
    let waiting = null;
    try { waiting = db.prepare('SELECT attempts FROM sync_inbox WHERE entry_uid = ?').get(e.entry_uid); }
    catch (_) {}
    if (waiting) deferred.push(e.entry_uid);
    else accepted.push(e.entry_uid);
  }
  return { ok: true, accepted, deferred, refused, stored, applied: report };
}

module.exports = {
  upload, download, drain, receive, serve, accept, cycle, status,
  cursor, setCursor,
  PUSH_BATCH, PULL_PAGE, MAX_ATTEMPTS,
};
