// Nickland Edusoft — Cloud sync control (IPC)
// Copyright © 2026 Nickland Sales. All rights reserved.
// Configure + drive the thin-cloud sync from Settings. The desktop stays the
// source of truth; this pushes small projections up and pulls portal changes.

const client = require('../server/sync/client');
const outbox = require('../server/sync/outbox');
const { httpJson } = require('../server/gateways/http');
const { getSetting, setSetting } = require('../utils/idgen');
const licenceLib = require('../licence');
const refresh = require('../licence/refresh');
const seals = require('../licence/seals');

let timer = null;

// Unreviewed conflicts. Cheap enough to answer on every status poll, and the
// number is the whole point: a school that is never told keeps the mark it does
// not know was disputed.
function conflictCount(db) {
  try {
    return db.prepare('SELECT COUNT(*) AS n FROM sync_conflicts WHERE reviewed_at IS NULL').get().n;
  } catch (_) { return 0; }
}

// "Send now": everything waiting, not one batch of it.
//
// It used to send one batch of the phone app's summaries and stop — and never
// touched the school's own records (the journal), which is the number the
// screen shows as waiting. So pressing it could not make that number go down.
// It now sends the summaries, runs one full journal cycle, and then keeps
// handing the journal up a batch at a time until nothing is left, the cloud
// refuses, or five minutes have passed. Whatever is left goes with the next
// press or the scheduler, as before.
const SEND_BUDGET_MS = 5 * 60 * 1000;

async function sendEverything(db) {
  const started = Date.now();
  const inTime = () => Date.now() - started < SEND_BUDGET_MS;
  const engine = require('../server/sync/engine');
  const remaining = () => { try { return engine.status(db).pending_upload; } catch (_) { return null; } };
  let sent = 0;

  for (;;) {
    const r = await client.push(db);
    if (!r.ok) return { ...r, pushed: sent, remaining: remaining() };
    sent += r.pushed || 0;
    if (!r.pushed || !inTime()) break;
  }

  const cycle = await client.journal(db);
  const up = cycle && cycle.upload;
  if (!up || !up.ok) {
    return { ok: false, error: (up && up.error) || (cycle && cycle.error) || 'journal_failed',
             pushed: sent, remaining: remaining() };
  }
  sent += up.pushed || 0;
  let pending = up.pending;

  while (pending > 0 && inTime()) {
    const u = await client.uploadJournal(db);
    if (!u.ok) return { ok: false, error: u.error, pushed: sent, remaining: remaining() };
    sent += u.pushed || 0;
    // Nothing taken this round — the cloud is still working through what it
    // has. Stop rather than send the same batch again straight away.
    if (!u.pushed) break;
    pending = u.pending;
  }
  return { ok: true, pushed: sent, remaining: remaining() };
}

function startScheduler(db) {
  if (timer) return;
  const tick = async () => {
    // The licence FIRST, and regardless of whether sync is switched on.
    //
    // Sync is a school's choice — a school that does not want its data in the
    // cloud can turn it off, and that has always been allowed. The licence is
    // not a choice, and hanging it off the sync switch would have meant the
    // way to run an unpaid copy forever was a toggle in Settings. So it is
    // asked for on its own, needing only the cloud address and the school key.
    try { await refresh.ensure(db); } catch (_) {}
    // Top the chequebook up while there is a connection, and tell the cloud
    // which seals have been used. Both are best effort: a school offline for a
    // fortnight keeps issuing receipts from the stock it is carrying.
    try { await seals.replenish(db); } catch (_) {}
    try {
      if (client.blockedReason(db)) return;
      await client.syncOnce(db);
    } catch (_) {}
  };
  timer = setInterval(tick, 5 * 60 * 1000); // every 5 minutes
  if (timer.unref) timer.unref();
  // And once at boot, a moment after start-up so the window is not held up by
  // a portal that is slow to answer.
  const soon = setTimeout(tick, 4000);
  if (soon.unref) soon.unref();
}

// The licence, in the shape a screen wants it: what may be done, why, and the
// address of the page that fixes it.
function licenceState(db) {
  const state = licenceLib.state(db);
  return {
    // Whether THIS computer holds a licence lease of its own. Not the same as
    // having a School ID: an existing school fills that in on the Connection
    // card to sync, long before this machine is activated.
    activated: !!getSetting(db, licenceLib.SETTINGS.token, ''),
    // The school this computer's lease is for, as the cloud named it.
    school_id: getSetting(db, 'cloud_school_id', '') || '',
    access: state.access,
    reason: state.reason,
    verified: state.verified,
    message: state.message || '',
    renew_url: state.renew_url || '',
    expires_at: state.expires_at || '',
    plan_name: (state.licence && state.licence.plan_name) || '',
    status_label: (state.licence && state.licence.status_label) || '',
    last_checked_at: getSetting(db, licenceLib.SETTINGS.lastCheck, '') || null,
    last_error: getSetting(db, licenceLib.SETTINGS.lastError, '') || null,
  };
}

module.exports = function registerCloudSyncHandlers(ipcMain, db) {
  const security = require('./_security');

  // Always started. The scheduler's first job is the licence, which is not
  // conditional on sync being on — see the note in startScheduler.
  startScheduler(db);

  ipcMain.handle('cloud:status', () => {
    const blocked = client.blockedReason(db);
    return {
      ok: true,
      enabled: getSetting(db, 'cloud_sync_enabled', 'false') === 'true',
      configured: client.configured(db),
      base_url: getSetting(db, 'cloud_base_url', ''),
      school_id: getSetting(db, 'cloud_school_id', ''),
      pending: outbox.pendingCount(db),
      // Records that exhausted their retries. These are invisible failures the
      // operator otherwise has no way to notice.
      stuck: outbox.deadCount(db),
      blocked: blocked,
      blocked_message: blocked === 'insecure_url'
        ? 'The cloud address must start with https:// — the school key and parent credentials travel over this link.'
        : null,
      last_push_at: getSetting(db, 'cloud_last_push_at', '') || null,
      last_pull_at: getSetting(db, 'cloud_last_pull_at', '') || null,
      // The journal — the school's own records, as opposed to the projections
      // the phone app reads. Separate numbers because they answer separate
      // questions: `pending` above is "how far behind is the website", this is
      // "how much of this school is not yet in the cloud".
      journal: (() => {
        try { return require('../server/sync/engine').status(db); }
        catch (_) { return null; }
      })(),
      adoption: (() => {
        try { return require('../db/adopt').status(db); }
        catch (_) { return null; }
      })(),
      last_journal_at: getSetting(db, 'cloud_last_journal_at', '') || null,
      // Work a teacher did off-LAN that the school's own database had already
      // moved past. The desktop kept its own value; somebody should still be
      // told, or "the mark I entered is not there" becomes a support call with
      // no answer.
      conflicts: conflictCount(db),
      licence: licenceState(db),
      // What the school is carrying. Shown on the sync screen so a bursar can
      // see it running low before the day it runs out.
      seals: { receipt: seals.stock(db, 'receipt'),
               report_card: seals.stock(db, 'report_card') },
    };
  });

  // What this installation is allowed to do, and why. Its own channel because
  // the banner that shows it is drawn on every screen and must not have to
  // fetch the whole sync status to do it.
  ipcMain.handle('licence:status', () => ({ ok: true, ...licenceState(db) }));

  // "Try again now", for the person standing at the machine who has just
  // plugged the network back in and does not want to wait for the timer.
  ipcMain.handle('licence:refresh', async () => {
    const result = await refresh.ensure(db, { force: true });
    return { ok: !!result.ok, error: result.error || null, ...licenceState(db) };
  });

  // Activating this copy: the same email and password the school signed up
  // with on the website. Open to anybody at the keyboard, because on a fresh
  // install there IS nobody signed in yet — that is the state this clears.
  ipcMain.handle('licence:activate', async (_e, payload = {}) => {
    // The address typed into the activation form is the one to use. It used to
    // be ignored — activation read only the address saved on the Connection
    // card — so a computer whose card was empty could not activate at all, and
    // one whose card held an old address activated against the wrong service.
    const typed = String(payload.portalUrl || '').trim().replace(/\/+$/, '');
    if (typed) {
      if (client.insecureBase(typed)) {
        return { ok: false, error: 'insecure_url',
                 message: 'The online address must start with https://' };
      }
      setSetting(db, 'cloud_base_url', typed, 'cloud');
    }
    const result = await refresh.activate(db, payload);
    return { ...result, ...(result.ok ? licenceState(db) : {}) };
  });

  // What the desktop kept, and what it kept it instead of. Read-only: resolving
  // one means opening the mark or the remark and deciding, which is the ordinary
  // screen's job, not a second editor bolted onto the sync page.
  ipcMain.handle('cloud:conflicts', (_e, { limit = 100, includeReviewed = false } = {}) => {
    if (!security.checkPermission(db, 'settings', 'view')) return { ok: false, error: 'Access denied.' };
    try {
      const rows = db.prepare(`
        SELECT c.*, s.index_number, TRIM(s.surname || ' ' || s.first_name) AS student_name,
               sub.name AS subject_name, u.full_name AS user_name
          FROM sync_conflicts c
          LEFT JOIN students s ON s.id = c.student_id
          LEFT JOIN subjects sub ON sub.id = c.subject_id
          LEFT JOIN users u ON u.id = c.user_id
         WHERE (? = 1 OR c.reviewed_at IS NULL)
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ?
      `).all(includeReviewed ? 1 : 0, Math.max(1, Math.min(500, limit)));
      return { ok: true, conflicts: rows, open: conflictCount(db) };
    } catch (_) { return { ok: true, conflicts: [], open: 0 }; }
  });

  // Marking one seen is not the same as changing anything: the mark stays what
  // the school says it is. This only takes it off the list.
  ipcMain.handle('cloud:conflict-reviewed', (_e, { id } = {}) => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    try {
      db.prepare('UPDATE sync_conflicts SET reviewed_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
      return { ok: true, open: conflictCount(db) };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('cloud:configure', (_e, patch) => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    const map = { enabled: 'cloud_sync_enabled', baseUrl: 'cloud_base_url', apiKey: 'school_api_key', schoolId: 'cloud_school_id' };
    for (const [k, key] of Object.entries(map)) {
      // Trimmed: these are pasted, very often out of a terminal window, which
      // pads a copied line with trailing spaces. The cloud compares the key's
      // hash exactly, so one stray space is a 401 that looks like a wrong key.
      if (patch[k] !== undefined) {
        setSetting(db, key, typeof patch[k] === 'string' ? patch[k].trim() : patch[k], 'cloud');
      }
    }
    const base = getSetting(db, 'cloud_base_url', '');
    if (base && client.insecureBase(base)) {
      setSetting(db, 'cloud_sync_enabled', false, 'cloud');
      return { ok: false, error: 'The cloud address must start with https://. Sync has been switched off.' };
    }

    let backfilled = null;
    if (getSetting(db, 'cloud_sync_enabled', 'false') === 'true') {
      startScheduler(db);
      // First time this school is connected, seed the portal with the data it
      // already has. Otherwise the school's page stays empty until individual
      // records happen to change, and no parent can sign in.
      if (!getSetting(db, 'cloud_backfilled_at', '')) {
        const r = outbox.backfillAll(db);
        if (r.ok) {
          setSetting(db, 'cloud_backfilled_at', new Date().toISOString(), 'cloud');
          backfilled = r.counts;
        }
      }
    }
    return { ok: true, backfilled };
  });

  // Re-project everything on demand — after importing a class list, or if the
  // portal ever looks out of step with the desktop.
  ipcMain.handle('cloud:backfill', () => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    const r = outbox.backfillAll(db);
    if (r.ok) setSetting(db, 'cloud_backfilled_at', new Date().toISOString(), 'cloud');
    return r;
  });

  // Publishing a closed term's report cards. Deliberately a decision somebody
  // makes rather than something that happens on a timer: it is the act of
  // saying "this term is finished and these are the cards", and a school that
  // is still correcting marks should not have yesterday's version of them
  // sitting on the internet.
  ipcMain.handle('cloud:publish-report-cards', (_e, { termId = null } = {}) => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    const outboxMod = require('../server/sync/outbox');
    const res = outboxMod.enqueueClosedTermReportCards(db, { termId });
    if (res.ok) {
      try {
        db.prepare(`
          INSERT INTO audit_log (entity_type, entity_id, action, user_id, justification, severity)
          VALUES ('cloud_sync', NULL, 'report_cards_published', ?, ?, 'normal')
        `).run(security.getCurrentUserId(),
          `Published ${res.published} report card(s) for term ${res.term_id} to the cloud.`);
      } catch (_) {}
    }
    return res;
  });

  ipcMain.handle('cloud:push-now', async () => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    // An explicit push is also the operator's "try again": clear any backoff and
    // un-park records that gave up, so a fixed cause takes effect immediately.
    outbox.retryAll(db);
    return await sendEverything(db);
  });

  ipcMain.handle('cloud:pull-now', async () => {
    if (!security.checkPermission(db, 'settings', 'edit')) return { ok: false, error: 'Access denied.' };
    return await client.pull(db);
  });

  ipcMain.handle('cloud:test', async () => {
    const base = (getSetting(db, 'cloud_base_url', '') || '').replace(/\/+$/, '');
    const key = (getSetting(db, 'school_api_key', '') || '').trim();
    if (!base || !key) return { ok: false, error: 'Set the cloud URL and school key first.' };
    const res = await httpJson(`${base}/api/v1/sync/ping`, { headers: { 'x-school-key': key } });
    if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) return { ok: true, school: res.json.school || null };
    return { ok: false, error: (res.json && res.json.error) || res.error || `Could not reach the cloud (${res.status}).` };
  });
};

module.exports.startScheduler = startScheduler;
