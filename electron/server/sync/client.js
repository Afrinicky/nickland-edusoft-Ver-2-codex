// Nickland Edusoft — Cloud sync client (desktop side)
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Pushes outbox projections up to the portal and pulls cloud-origin changes
// (parent profile edits, etc.) down, reconciling them locally. Authenticated
// with the per-school API key. Never throws; safe to call on a timer.
//
// Cloud API contract (the Neon-backed portal implements this):
//   POST {base}/api/v1/sync/push   headers: x-school-key
//        body: { school_id, records:[{uuid,entity_type,entity_key,op,payload,version}] }
//        → { ok:true, accepted:[uuid…] }
//   GET  {base}/api/v1/sync/pull?since=<cursor>   headers: x-school-key
//        → { ok:true, cursor:<next>, changes:[{type, payload}] }

const { getSetting, setSetting } = require('../../utils/idgen');
const { httpJson } = require('../gateways/http');
const outbox = require('./outbox');
const engine = require('./engine');

function config(db) {
  return {
    enabled: getSetting(db, 'cloud_sync_enabled', 'false') === 'true',
    base: (getSetting(db, 'cloud_base_url', '') || '').replace(/\/+$/, ''),
    key: getSetting(db, 'school_api_key', ''),
    schoolId: getSetting(db, 'cloud_school_id', ''),
    cursor: getSetting(db, 'cloud_cursor', '0'),
    batch: Math.max(1, parseInt(getSetting(db, 'cloud_push_batch', '100'), 10) || 100),
  };
}

// What the cloud's /sync/pull answers with at most. Kept here as a named
// number because the drain loop's "was that the last page?" test depends on
// agreeing with the service — see cloud-python/app/store.py.
const PULL_PAGE = 500;

// How long a sync request may take before it is abandoned. A push is applied
// record by record at the other end, so it is given much longer than the
// twenty seconds a gateway call gets. Too short, and every push "fails" while
// the cloud is still working on it, and the same records go up again forever.
const SYNC_TIMEOUT_MS = 120000;

function retentionDays(db) {
  return Math.max(1, parseInt(getSetting(db, 'cloud_outbox_retention_days', '14'), 10) || 14);
}

// The cloud must be reached over TLS: the school API key and the projected
// parent password hashes both travel in these requests. Plain http is allowed
// only for loopback, which is what the test suites point at.
function insecureBase(base) {
  try {
    const u = new URL(base);
    if (u.protocol === 'https:') return false;
    return !['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  } catch (_) { return true; }
}

function configured(db) {
  const c = config(db);
  return !!(c.base && c.key);
}

// Shared guard for push/pull: returns an error string, or null when good to go.
function blockedReason(db) {
  const c = config(db);
  if (!c.enabled) return 'disabled';
  if (!configured(db)) return 'not_configured';
  if (insecureBase(c.base)) return 'insecure_url';
  return null;
}

async function push(db) {
  const blocked = blockedReason(db);
  if (blocked) return { ok: false, error: blocked };
  const c = config(db);
  const rows = outbox.listUnsynced(db, c.batch);
  if (!rows.length) return { ok: true, pushed: 0 };
  const records = rows.map(r => ({
    uuid: r.uuid, entity_type: r.entity_type, entity_key: r.entity_key,
    op: r.op, version: r.version,
    payload: r.payload_json ? safeParse(r.payload_json) : null,
  }));
  const res = await httpJson(`${c.base}/api/v1/sync/push`, {
    method: 'POST',
    headers: { 'x-school-key': c.key },
    body: { school_id: c.schoolId, records },
    timeout: SYNC_TIMEOUT_MS,
  });
  if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) {
    // Mark accepted (by uuid) synced; fall back to all in the batch on a bare ok.
    const accepted = new Set(res.json.accepted || records.map(r => r.uuid));
    const okIds = rows.filter(r => accepted.has(r.uuid)).map(r => r.id);
    outbox.markSynced(db, okIds);
    // Records the cloud silently declined (missing from `accepted`) used to be
    // left untouched, so they were re-sent on every tick forever. Count them as
    // failures so they take the normal backoff and eventually park.
    const rejectedIds = rows.filter(r => !accepted.has(r.uuid)).map(r => r.id);
    if (rejectedIds.length) outbox.markFailed(db, rejectedIds, 'not_accepted_by_cloud');
    try { setSetting(db, 'cloud_last_push_at', new Date().toISOString(), 'cloud'); } catch (_) {}
    try { outbox.pruneSynced(db, retentionDays(db)); } catch (_) {}
    return { ok: true, pushed: okIds.length, rejected: rejectedIds.length };
  }
  outbox.markFailed(db, rows.map(r => r.id), (res.json && res.json.error) || res.error || `http_${res.status}`);
  return { ok: false, error: (res.json && res.json.error) || res.error || `push_failed_${res.status}` };
}

// The cloud answers a pull with at most 500 changes. One pull per timer tick
// therefore meant a school whose computer had been off for a month — a long
// holiday, a dead power supply, a machine away being repaired — took several
// ticks to catch up, showing "still catching up" for an hour while nothing
// looked wrong. So a pull now keeps asking until the cloud comes back short.
//
// Bounded, because a loop that talks to the network until it is satisfied is a
// loop that can be kept talking: a cloud answering a full page forever would
// otherwise hold the tick open indefinitely. Twenty rounds is 10,000 changes,
// far more than a term of one school's off-LAN work, and the sync screen is
// told when there is still more to come rather than being left to look stuck.
const PULL_ROUNDS = 20;

async function pull(db) {
  const blocked = blockedReason(db);
  if (blocked) return { ok: false, error: blocked };
  const c = config(db);

  let cursor = c.cursor;
  let applied = 0, received = 0, rounds = 0, more = false;

  for (; rounds < PULL_ROUNDS; rounds++) {
    const res = await httpJson(`${c.base}/api/v1/sync/pull?since=${encodeURIComponent(cursor)}`, {
      headers: { 'x-school-key': c.key },
      timeout: SYNC_TIMEOUT_MS,
    });
    if (!(res.status >= 200 && res.status < 300 && res.json && res.json.ok)) {
      // A round that fails after earlier rounds succeeded is not a failed pull:
      // the work already applied is applied, and its cursor is saved. Report
      // what got through rather than throwing it away.
      const error = (res.json && res.json.error) || res.error || `pull_failed_${res.status}`;
      if (!rounds) return { ok: false, error };
      break;
    }

    const changes = res.json.changes || [];
    for (const ch of changes) { if (applyChange(db, ch)) applied++; }
    received += changes.length;

    const next = res.json.cursor;
    if (next != null) {
      try { setSetting(db, 'cloud_cursor', String(next), 'cloud'); } catch (_) {}
    }
    // Stop on an empty page, or on a cursor that did not move — either means
    // there is nothing further, and trusting the page size alone would spin
    // forever against a cloud that always answers with the same batch.
    if (!changes.length || next == null || String(next) === String(cursor)) break;
    cursor = next;

    // A short page is the last page. Anything else and we go round again.
    if (changes.length < PULL_PAGE) break;
    more = true;
  }

  // Whether the cloud still owes us something after the rounds ran out.
  more = more && rounds >= PULL_ROUNDS;

  try { setSetting(db, 'cloud_last_pull_at', new Date().toISOString(), 'cloud'); } catch (_) {}
  return { ok: true, applied, received, rounds: rounds + 1, more, cursor };
}

// Apply one cloud-origin change locally. Whitelisted + authority-aware: parent
// profile is cloud-authoritative; school operational data is never overwritten
// wholesale from the cloud. Staff writes made off-LAN are the exception, and a
// deliberate one — a register marked from home is the teacher's own work, not
// the cloud's opinion — so they are applied through ./apply_staff, which
// re-checks the teacher's permissions against the desktop before writing.
function applyChange(db, change) {
  try {
    if (!change || !change.type) return false;
    if (change.type === 'parent_update') {
      const p = change.payload || {};
      if (!p.parent_id) return false;
      const fields = []; const vals = [];
      for (const [k, col] of Object.entries({ full_name: 'full_name', phone: 'phone', email: 'email' })) {
        if (p[k] !== undefined) { fields.push(`${col} = ?`); vals.push(p[k]); }
      }
      if (!fields.length) return false;
      vals.push(p.parent_id);
      db.prepare(`UPDATE parents SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
      return true;
    }
    if (change.type === 'student_contact_update') {
      const p = change.payload || {};
      if (!p.student_id) return false;
      const allowed = ['father_contact', 'mother_contact', 'guardian_contact', 'father_email', 'mother_email', 'guardian_email'];
      const fields = []; const vals = [];
      for (const k of allowed) if (p[k] !== undefined) { fields.push(`${k} = ?`); vals.push(p[k]); }
      if (!fields.length) return false;
      vals.push(p.student_id);
      db.prepare(`UPDATE students SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
      return true;
    }
    // A teacher's off-LAN work — registers, scores, canteen, homework. Kept in
    // its own module: those writes re-check permissions and go through the same
    // functions the LAN API uses, which is more than a field update needs.
    const staffResult = require('./apply_staff').applyStaffChange(db, change);
    if (staffResult !== null) return staffResult;

    return false; // unknown types ignored (forward-compatible)
  } catch (_) { return false; }
}

function safeParse(s) { try { return JSON.parse(s); } catch (_) { return null; } }

// ── the journal, over the same connection ───────────────────────────────────
//
// The push/pull above are the OLD sync: projections, one row per entity,
// collapsed. They are what the phone app's off-LAN screens read and they stay
// exactly as they are. This is the real thing — the transaction journal, entry
// by entry — which is what carries a school's actual records between the
// cloud and its own computers.
//
// The transport is injected into the engine rather than built inside it,
// because the same sequence of steps runs over HTTPS to the cloud, over the
// LAN to the office PC, and into a second database in the tests. Three
// transports, one engine.
//
// The DEVICE token is preferred over the school's shared key. The device
// identity is what stops a machine being handed back its own changes and what
// lets a second computer in the school be told about the first one's morning —
// so a school whose desktops all signed in with the shared key would have the
// cloud unable to tell them apart.
function credential(db) {
  const device = getSetting(db, 'cloud_device_token', '');
  return device || getSetting(db, 'school_api_key', '');
}

function transport(db) {
  const c = config(db);
  const key = credential(db);
  return {
    post: async (entries) => {
      const res = await httpJson(`${c.base}/api/v1/sync/journal`, {
        method: 'POST', headers: { 'x-school-key': key }, body: { entries },
        timeout: SYNC_TIMEOUT_MS,
      });
      if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) return res.json;
      return { ok: false, error: (res.json && res.json.error) || res.error || `http_${res.status}` };
    },
    get: async (since) => {
      const res = await httpJson(
        `${c.base}/api/v1/sync/journal?since=${encodeURIComponent(since)}`,
        { headers: { 'x-school-key': key }, timeout: SYNC_TIMEOUT_MS });
      if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) return res.json;
      return { ok: false, error: (res.json && res.json.error) || res.error || `http_${res.status}` };
    },
  };
}

// ── Numbers a school hands to a person ──────────────────────────────────────
//
// A desktop holding no lease issues receipt numbers from its own counter, and
// so does the cloud, so both can issue 101 — and `payments.receipt_number` is
// UNIQUE, so the second one to sync cannot be recorded at all. The desktop has
// been able to consume a block since Phase 2 and had nobody to ask; this asks.
//
// Asked for on every cycle that needs one, which is rare: a block is five
// hundred receipts. Topped up BEFORE it runs out rather than after, because
// running out while offline means device-suffixed numbers on real receipts.
const LEASE_LOW_WATER = { receipt: 50, admission: 20 };

async function ensureLeases(db) {
  const leases = require('../../db/leases');
  const c = config(db);
  const key = credential(db);
  const out = {};
  for (const [kind, low] of Object.entries(LEASE_LOW_WATER)) {
    let held = null;
    try { held = leases.get(db, kind); } catch (_) { held = null; }
    const remaining = held ? (held.until_value - held.next_value + 1) : 0;
    if (held && remaining > low) continue;
    // The floor this machine must be granted ABOVE. A school that has been
    // running offline is already on receipt 1,204 while its fresh cloud
    // counter is at 1, and a block starting at 1 is a block of numbers it
    // issued last term — see leases.localHighWater.
    const floor = leases.localHighWater(db, kind);
    const res = await httpJson(`${c.base}/api/v1/sync/lease`, {
      method: 'POST', headers: { 'x-school-key': key }, body: { kind, floor },
    });
    if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) {
      out[kind] = leases.grant(db, kind, {
        from: res.json.from, to: res.json.to,
        deviceId: require('../../db/sync_context').deviceId(db),
      });
    } else {
      // Not a failure of the sync. A machine with no lease carries on exactly
      // as every installation does today, from its own counter.
      out[kind] = { ok: false, error: (res.json && res.json.error) || `http_${res.status}` };
    }
  }
  return out;
}

/** Hand the next batch of this school's journal to the cloud, and nothing
 *  else. What "Send now" repeats until the backlog is gone. */
async function uploadJournal(db) {
  const blocked = blockedReason(db);
  if (blocked) return { ok: false, error: blocked };
  if (!credential(db)) return { ok: false, error: 'not_activated' };
  try {
    return await engine.upload(db, transport(db).post);
  } catch (e) {
    return { ok: false, error: 'journal_failed', detail: String((e && e.message) || e) };
  }
}

/** One journal cycle against the cloud. Never throws; safe on a timer. */
async function journal(db) {
  const blocked = blockedReason(db);
  if (blocked) return { ok: false, error: blocked };
  if (!credential(db)) return { ok: false, error: 'not_activated' };
  try {
    // A school that was already running offline before this release has its
    // whole history in the database and NOTHING in the journal, because the
    // journal records changes and its records predate it. One pass writes
    // those contents into the journal, after which they travel like any other
    // morning's work. No-op on a desktop installed against a cloud school that
    // already holds everything. See db/adopt.js.
    let adoption = null;
    try {
      const adoptLib = require('../../db/adopt');
      if (adoptLib.needed(db)) adoption = adoptLib.adopt(db);
    } catch (_) { /* the ordinary cycle still runs */ }

    // Before the cycle, not after: a block in hand is what lets the school go
    // on taking money the moment the connection drops again.
    let leases = null;
    try { leases = await ensureLeases(db); } catch (_) { /* the counter still works */ }

    const result = await engine.cycle(db, { ...transport(db), side: 'desktop' });
    if (adoption) result.adoption = adoption;
    if (leases && Object.keys(leases).length) result.leases = leases;
    try { setSetting(db, 'cloud_last_journal_at', new Date().toISOString(), 'cloud'); } catch (_) {}
    return result;
  } catch (e) {
    return { ok: false, error: 'journal_failed', detail: String((e && e.message) || e) };
  }
}

async function syncOnce(db) {
  // The dashboard numbers and the debtor list are derived from tables that
  // change constantly (every payment, every new pupil), so hooking every write
  // site would be a scatter of easily-forgotten calls. They are two cheap
  // queries, and the outbox collapses repeats onto one row per key, so
  // rebuilding them once per sync keeps a teacher's off-LAN dashboard no more
  // than one cycle behind with a single call.
  try {
    const sp = require('./staff_projection');
    sp.enqueueSchoolMetrics(db);
    sp.enqueueDebtors(db);
    // The office summaries are the same shape of thing — two derived reads,
    // collapsed onto one outbox row each — so they are rebuilt here rather
    // than hooked onto every payment, admission and approval in the app.
    require('./office_projection').enqueueOffice(db);
  } catch (_) {}

  const p = await push(db).catch(() => ({ ok: false }));
  const q = await pull(db).catch(() => ({ ok: false }));

  // And the journal. After the projections rather than before, because a
  // school's own records matter more than the phone app's dashboards and
  // should not wait behind them if the connection is about to drop — but the
  // projections are two cheap queries and the journal can be a term's work,
  // so the short job goes first and the long one gets whatever time is left.
  const j = await journal(db).catch(() => ({ ok: false }));

  // The licence rides the connection that is already open. Every successful
  // sync is a chance to renew the lease, which is why a school that syncs
  // normally never sees a licence message at all — it is refreshed weeks
  // before it could matter, and the school never knows this exists.
  let lease = null;
  try {
    lease = await require('../../licence/refresh').ensure(db);
  } catch (_) { /* the stored lease stands; see licence/index.js */ }

  return { push: p, pull: q, journal: j, licence: lease };
}

module.exports = {
  config, configured, blockedReason, insecureBase,
  push, pull, applyChange, syncOnce,
  credential, transport, journal, uploadJournal, ensureLeases,
};
