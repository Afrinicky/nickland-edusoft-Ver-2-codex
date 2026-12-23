// Nickland Edusoft — two-way synchronisation, proved against two databases.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Phase 2 built a journal with nothing reading it. This exercises the thing
// that reads it, and it does so the only way worth doing: by standing up TWO
// real databases — one playing the cloud, one playing a school's PC — wiring
// the engine's transport between them, and then doing to them the things that
// actually happen to a school.
//
// Each section below is one line of the brief:
//
//   identity          every foreign key among the synced tables is translatable
//   upload            a morning's offline work reaches the cloud
//   references        a payment lands against the RIGHT pupil, not pupil 41
//   dependencies      an entry that arrives early waits instead of breaking
//   idempotency       the same batch twice does not take the money twice
//   interruption      a sync cut in half resumes without loss
//   simultaneous      two machines editing one field, per-module authority
//   tombstones        a deletion crosses, and what was deleted is recoverable
//   echo              the cloud's own change is not posted back to it forever
//   offline           a school with no connection keeps working and loses none
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`These tests need Node >= 22.5 for node:sqlite (running ${process.versions.node}).`);
  process.exit(1);
}

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { SCHEMA, runMigrations, seedDefaults, settleSeedIdentity } = require(path.join(ROOT, 'electron/db/database.js'));
const { SYNCED, isFinancial } = require(path.join(ROOT, 'electron/db/sync_tables.js'));
const { applySyncSchema } = require(path.join(ROOT, 'electron/db/sync_schema.js'));
const authority = require(path.join(ROOT, 'electron/db/authority.js'));
const syncContext = require(path.join(ROOT, 'electron/db/sync_context.js'));
const journal = require(path.join(ROOT, 'electron/db/journal.js'));
const engine = require(path.join(ROOT, 'electron/server/sync/engine.js'));
const wire = require(path.join(ROOT, 'electron/server/sync/wire.js'));

let pass = 0, fail = 0;
const ck = (n, c, extra) => {
  c ? pass++ : fail++;
  console.log((c ? '✓ ' : '✗ ') + n + (extra !== undefined ? '  ' + extra : ''));
};

function makeDb(kind) {
  const db = new DatabaseSync(':memory:');
  db.transaction = (fn) => (...a) => {
    db.exec('BEGIN');
    try { const r = fn(...a); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  db.exec(SCHEMA);
  runMigrations(db);
  seedDefaults(db);
  // The same three steps initDatabase takes, in the same order, including the
  // one that gives the seeded rows the identity they have on every other
  // machine. A test that skipped it would be testing a database no school has.
  settleSeedIdentity(db, { firstRun: true });
  applySyncSchema(db);
  syncContext.deviceId(db, { kind, label: kind });
  return db;
}

// The transport. Two function calls where the real thing has HTTPS, and
// deliberately nothing more: the engine's steps are the same whether the other
// end is Cloudflare or the office PC on the LAN.
function link(cloud, desktopDevice) {
  return {
    post: async (entries) => engine.accept(cloud, entries, { side: 'cloud', device: desktopDevice }),
    get: async (since) => engine.serve(cloud, { since, device: desktopDevice }),
  };
}

(async function main() {

const desktop = makeDb('desktop');
const cloud = makeDb('cloud');
const DESK_DEVICE = syncContext.deviceId(desktop);
const CLOUD_DEVICE = syncContext.deviceId(cloud);
const transport = link(cloud, DESK_DEVICE);

// ── identity: the property the whole design rests on ────────────────────────
console.log('\n── every reference is translatable ──');
{
  const synced = new Set(SYNCED);
  const offSet = [], notId = [];
  let edges = 0;
  for (const t of SYNCED) {
    let fks = [];
    try { fks = desktop.prepare(`SELECT * FROM pragma_foreign_key_list('${t}')`).all(); } catch (_) { continue; }
    for (const f of fks) {
      edges++;
      if (!synced.has(f.table)) offSet.push(`${t}.${f.from} -> ${f.table}`);
      if (f.to && f.to !== 'id') notId.push(`${t}.${f.from} -> ${f.table}.${f.to}`);
    }
  }
  // If either of these ever fails, wire.js is shipping a raw integer across
  // machines and a record is about to be filed against the wrong person. That
  // is why it is asserted rather than assumed.
  ck(`all ${edges} references among the synced tables stay inside the synced set`,
    offSet.length === 0, offSet.slice(0, 3).join('; '));
  ck('...and every one points at a primary key, so a uid can stand in for it',
    notId.length === 0, notId.slice(0, 3).join('; '));

  ck('every synced table has a declared conflict authority',
    Object.keys(authority.map()).length === SYNCED.length);
  const verdicts = new Set(Object.values(authority.map()));
  ck('...and only the three the engine knows how to act on',
    [...verdicts].every(v => ['cloud', 'entered', 'append'].includes(v)), [...verdicts].join(','));
  ck('money is never settled field by field — a payment is a row, not an edit',
    [...authority.APPEND_ONLY].includes('payments')
    && authority.authorityFor('payments') === 'append');
  ck('a register marked offline is the teacher\'s own work, not the cloud\'s opinion',
    authority.authorityFor('student_attendance') === 'entered');
  ck('a fee bill has one answer, and the cloud holds it',
    authority.authorityFor('student_bills') === 'cloud');
  ck('an unclassified synced table falls to the cloud, never to "last writer wins"',
    authority.authorityFor('a_table_nobody_wrote_down') === 'cloud');
}

// ── a morning's work, uploaded ──────────────────────────────────────────────
console.log('\n── a morning offline, then a connection ──');
let akosuaUid, paymentUid;
{
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, gender, status)
                   VALUES ('Mensah', 'Akosua', 'ADM-2026-001', 1, 'Female', 'active')`).run();
  const akosua = desktop.prepare("SELECT id, record_uid FROM students WHERE index_number = 'ADM-2026-001'").get();
  akosuaUid = akosua.record_uid;
  ck('a pupil admitted offline is given a record_uid by the machine that made her',
    !!akosuaUid);

  desktop.prepare(`INSERT INTO payments (student_id, amount, payment_date, payment_method, receipt_number, term_id)
                   VALUES (?, 450, '2026-01-14', 'Cash', 'RCT-4001', 1)`).run(akosua.id);
  paymentUid = desktop.prepare("SELECT record_uid FROM payments WHERE receipt_number = 'RCT-4001'").get().record_uid;

  const pending = journal.pendingCount(desktop);
  ck('both writes are in the journal, waiting', pending >= 2, `${pending} entries`);

  const entry = wire.encode(desktop, journal.pending(desktop).find(e => e.table_name === 'payments'));
  ck('the payment goes on the wire naming the pupil by uid, not by integer 1',
    entry.refs.student_id && entry.refs.student_id.uid === akosuaUid,
    JSON.stringify(entry.refs.student_id));

  const up = await engine.upload(desktop, transport.post);
  ck('the connection comes back and the morning uploads', up.ok && up.pushed >= 2,
    `pushed ${up.pushed} of ${up.offered}`);
  ck('...and nothing is left owing', journal.pendingCount(desktop) === 0);
}

// ── the reference actually resolved ─────────────────────────────────────────
console.log('\n── the payment landed against the right child ──');
{
  // The cloud's pupil numbering is its own: it has a seeded database of its
  // own and Akosua is not integer 1 there. This is the failure the uid
  // translation exists to prevent, so it is asserted on the VALUE, not on the
  // row having arrived.
  const herThere = cloud.prepare('SELECT id, first_name, surname FROM students WHERE record_uid = ?').get(akosuaUid);
  ck('the pupil arrived', herThere && herThere.first_name === 'Akosua' && herThere.surname === 'Mensah');

  const pay = cloud.prepare('SELECT * FROM payments WHERE record_uid = ?').get(paymentUid);
  ck('the payment arrived', !!pay && Number(pay.amount) === 450);
  ck('...filed against Akosua as the CLOUD numbers her',
    pay && herThere && pay.student_id === herThere.id,
    pay ? `payment.student_id=${pay.student_id}, her cloud id=${herThere && herThere.id}` : '');
}

// ── dependency order ────────────────────────────────────────────────────────
console.log('\n── an entry that arrives before what it depends on ──');
{
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, status)
                   VALUES ('Boateng', 'Kwame', 'ADM-2026-002', 1, 'active')`).run();
  const kwame = desktop.prepare("SELECT id, record_uid FROM students WHERE index_number = 'ADM-2026-002'").get();
  desktop.prepare(`INSERT INTO payments (student_id, amount, payment_date, payment_method, receipt_number, term_id)
                   VALUES (?, 200, '2026-01-15', 'Cash', 'RCT-4002', 1)`).run(kwame.id);

  const batch = journal.pending(desktop).map(r => wire.encode(desktop, r));
  const pupil = batch.find(e => e.table === 'students');
  const payment = batch.find(e => e.table === 'payments');

  // Deliver them backwards — which is what a batch cut in the wrong place
  // does. Applying the payment here would file 200 cedis against nobody.
  const first = engine.accept(cloud, [payment], { side: 'cloud', device: DESK_DEVICE });
  ck('the payment is NOT applied, and NOT thrown away',
    first.deferred.includes(payment.entry_uid) && !first.accepted.includes(payment.entry_uid));
  ck('...and the cloud has no orphaned payment',
    !cloud.prepare('SELECT 1 FROM payments WHERE record_uid = ?').get(payment.record_uid));

  const second = engine.accept(cloud, [pupil], { side: 'cloud', device: DESK_DEVICE });
  ck('the pupil arrives and is applied', second.accepted.includes(pupil.entry_uid));
  // The deferred payment is still in the inbox, and that same drain reaches it.
  const landed = cloud.prepare('SELECT p.amount, s.first_name FROM payments p JOIN students s ON s.id = p.student_id WHERE p.record_uid = ?')
    .get(payment.record_uid);
  ck('...and the payment that was waiting applies itself, to the right boy',
    landed && Number(landed.amount) === 200 && landed.first_name === 'Kwame',
    JSON.stringify(landed));

  await engine.upload(desktop, transport.post);
}

// ── idempotency ─────────────────────────────────────────────────────────────
console.log('\n── the same batch twice ──');
{
  const before = cloud.prepare("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM payments").get();

  // Exactly what a dropped acknowledgement causes: the desktop never heard
  // "accepted", so it offers the whole morning again.
  const replay = [
    wire.encode(desktop, desktop.prepare('SELECT * FROM sync_journal WHERE record_uid = ? AND table_name = ?')
      .get(paymentUid, 'payments')),
  ];
  const again = engine.accept(cloud, replay, { side: 'cloud', device: DESK_DEVICE });
  const after = cloud.prepare("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM payments").get();

  ck('the cloud takes the entry without complaint', again.ok && again.accepted.length === 1);
  ck('...and the school has not been paid twice',
    after.c === before.c && Number(after.s) === Number(before.s),
    `${before.c} payments / ${before.s} before, ${after.c} / ${after.s} after`);

  const ledger = cloud.prepare('SELECT outcome FROM sync_applied WHERE record_uid = ?').get(paymentUid);
  ck('...because it remembered applying it the first time', !!ledger);

  // The sharper version: the SAME payment re-journalled under a NEW entry id,
  // which is what a machine restored from a backup does. The entry id cannot
  // catch that; the derived idempotency key can.
  const original = desktop.prepare('SELECT * FROM sync_journal WHERE record_uid = ? AND table_name = ?')
    .get(paymentUid, 'payments');
  ck('a financial entry carries a derived idempotency key', !!original.idempotency_key,
    String(original.idempotency_key).slice(0, 12));
  const reborn = wire.encode(desktop, { ...original, entry_uid: 'a-brand-new-entry-id', record_uid: akosuaUid + '-x' });
  reborn.record_uid = paymentUid + '-restored';
  const third = engine.accept(cloud, [reborn], { side: 'cloud', device: DESK_DEVICE });
  const final = cloud.prepare("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM payments").get();
  ck('...so the same payment under a new entry id is still not taken twice',
    final.c === before.c && Number(final.s) === Number(before.s),
    `${final.c} payments / ${final.s}`);
  ck('...and the duplicate is recorded as seen, not silently dropped',
    third.accepted.length === 1);
}

// ── simultaneous edits ──────────────────────────────────────────────────────
console.log('\n── two machines editing the same thing ──');
{
  // A fee bill: cloud-authoritative, because a bill cannot have two answers.
  syncContext.stamp(cloud, { userId: 1, source: 'ipc' });
  const herThere = cloud.prepare('SELECT id FROM students WHERE record_uid = ?').get(akosuaUid);
  cloud.prepare(`INSERT INTO student_bills (student_id, term_id, total_billed, total_paid, balance, status)
                 VALUES (?, 1, 1000, 0, 1000, 'unpaid')`).run(herThere.id);
  const billUid = cloud.prepare('SELECT record_uid FROM student_bills WHERE student_id = ? AND term_id = 1')
    .get(herThere.id).record_uid;

  let down = await engine.download(desktop, transport.get, { side: 'desktop' });
  ck('the bill the office raised online reaches the desktop', down.ok
    && !!desktop.prepare('SELECT 1 FROM student_bills WHERE record_uid = ?').get(billUid),
    `received ${down.received}`);

  // Now both sides change the same field, neither having seen the other.
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare('UPDATE student_bills SET total_billed = 1200 WHERE record_uid = ?').run(billUid);
  syncContext.stamp(cloud, { userId: 1, source: 'ipc' });
  cloud.prepare('UPDATE student_bills SET total_billed = 1500 WHERE record_uid = ?').run(billUid);

  const up = await engine.upload(desktop, transport.post);
  ck('the desktop offers its edit and the cloud takes the entry', up.ok && up.pushed >= 1);
  ck('...but the bill keeps the cloud\'s figure, because a bill has one ledger',
    Number(cloud.prepare('SELECT total_billed FROM student_bills WHERE record_uid = ?').get(billUid).total_billed) === 1500);
  const conflict = cloud.prepare(`SELECT * FROM sync_conflicts WHERE entity_type = 'student_bills' AND field = 'total_billed'`).get();
  ck('...and the figure that lost is written down, not lost',
    conflict && Number(conflict.cloud_value || conflict.local_value) === 1200,
    conflict ? `local=${conflict.local_value} cloud=${conflict.cloud_value}` : 'no conflict recorded');

  // The desktop then hears the cloud's answer and takes it, because for this
  // table the cloud is authoritative in BOTH directions.
  down = await engine.download(desktop, transport.get, { side: 'desktop' });
  ck('the desktop is then corrected to the cloud\'s figure',
    Number(desktop.prepare('SELECT total_billed FROM student_bills WHERE record_uid = ?').get(billUid).total_billed) === 1500,
    `applied ${JSON.stringify(down.applied && down.applied.applied)}`);
  ck('...and its own figure is on its own conflict list too',
    !!desktop.prepare(`SELECT 1 FROM sync_conflicts WHERE entity_type = 'student_bills'`).get());
}

console.log('\n── the other authority: a teacher\'s own work ──');
{
  // A register. Marked in a classroom, offline. The cloud's opinion does not
  // overwrite it — the receiver keeps what was entered where it was entered,
  // and the other value is recorded.
  const her = desktop.prepare('SELECT id FROM students WHERE record_uid = ?').get(akosuaUid);
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare(`INSERT INTO student_attendance (student_id, date, status, term_id)
                   VALUES (?, '2026-01-20', 'present', 1)`).run(her.id);
  const markUid = desktop.prepare("SELECT record_uid FROM student_attendance WHERE date = '2026-01-20'").get().record_uid;
  await engine.upload(desktop, transport.post);
  await engine.download(desktop, transport.get, { side: 'desktop' });

  syncContext.stamp(cloud, { userId: 1, source: 'ipc' });
  cloud.prepare("UPDATE student_attendance SET status = 'absent' WHERE record_uid = ?").run(markUid);
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare("UPDATE student_attendance SET status = 'late' WHERE record_uid = ?").run(markUid);

  await engine.download(desktop, transport.get, { side: 'desktop' });
  const mine = desktop.prepare('SELECT status FROM student_attendance WHERE record_uid = ?').get(markUid);
  ck('the mark made here is not overwritten by the one made elsewhere',
    mine.status === 'late', mine.status);
  ck('...and what arrived is on the conflict list for somebody to look at',
    !!desktop.prepare(`SELECT 1 FROM sync_conflicts WHERE entity_type = 'student_attendance' AND field = 'status'`).get());
}

// ── tombstones ──────────────────────────────────────────────────────────────
console.log('\n── a deletion crosses, and is recoverable ──');
{
  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare(`INSERT INTO announcements (title, body, audience, created_by)
                   VALUES ('Sports day', 'Friday', 'all', 1)`).run();
  const annUid = desktop.prepare("SELECT record_uid FROM announcements WHERE title = 'Sports day'").get().record_uid;
  await engine.upload(desktop, transport.post);
  ck('an announcement reaches the cloud',
    !!cloud.prepare('SELECT 1 FROM announcements WHERE record_uid = ?').get(annUid));

  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare('DELETE FROM announcements WHERE record_uid = ?').run(annUid);
  await engine.upload(desktop, transport.post);
  ck('...and the deletion crosses too',
    !cloud.prepare('SELECT 1 FROM announcements WHERE record_uid = ?').get(annUid));
  const trace = cloud.prepare(`SELECT local_value FROM sync_conflicts WHERE change_type = 'sync:delete' AND entity_type = 'announcements'`).get();
  ck('...with what it held recorded, so a deletion is answerable for',
    trace && String(trace.local_value).includes('Sports day'));
}

// ── the echo ────────────────────────────────────────────────────────────────
console.log('\n── the cloud\'s own change is not sent back to it ──');
{
  const owing = journal.pendingCount(desktop);
  ck('after applying everything the cloud sent, the desktop owes it nothing',
    owing === 0, `${owing} entries pending`);

  // But those entries ARE in the journal, because they are this machine's
  // record of what it was told. Audit trail and upload queue are not the same
  // thing, and conflating them is what makes the echo invisible.
  const kept = desktop.prepare("SELECT COUNT(*) c FROM sync_journal WHERE source = 'sync'").get().c;
  ck('...although it kept them, attributed to the machine they came from',
    kept > 0, `${kept} entries`);
  const attributed = desktop.prepare(
    "SELECT device_id FROM sync_journal WHERE source = 'sync' AND table_name = 'student_bills' LIMIT 1").get();
  ck('...which is the machine the change came from, not this one',
    attributed && attributed.device_id === CLOUD_DEVICE, attributed && attributed.device_id);
  // An entry that arrived with no stated origin is recorded as having none.
  // Claiming it was made here would put this machine's name on somebody
  // else's work, which is worse than admitting the record does not say.
  const unattributed = desktop.prepare(
    "SELECT COUNT(*) c FROM sync_journal WHERE source = 'sync' AND device_id IS NULL").get();
  ck('...and one that arrived without an origin is not credited to this machine',
    unattributed.c > 0, `${unattributed.c} entries`);

  // And the reason to attribute rather than filter: a SECOND desktop in the
  // same school must be told about the first one's morning. Paged, the way
  // download() pages, because one school's history is more than one page.
  const collect = (device) => {
    const all = []; let since = '0';
    for (let i = 0; i < 20; i++) {
      const page = engine.serve(cloud, { since, device });
      all.push(...page.entries);
      if (!page.entries.length || page.cursor === since) break;
      since = page.cursor;
    }
    return all;
  };
  const second = collect('some-other-office-pc');
  ck('a second machine in the school is told about the first one\'s work',
    second.some(e => e.table === 'payments'), `${second.length} entries`);
  const back = collect(DESK_DEVICE);
  ck('...while the machine that made it is not told its own news',
    !back.some(e => e.device_id === DESK_DEVICE), `${back.length} entries`);
}

// ── interruption ────────────────────────────────────────────────────────────
console.log('\n── a sync cut in half ──');
{
  syncContext.stamp(cloud, { userId: 1, source: 'ipc' });
  for (let i = 0; i < 5; i++) {
    cloud.prepare(`INSERT INTO announcements (title, body, audience, created_by)
                   VALUES (?, 'notice', 'all', 1)`).run(`Notice ${i}`);
  }

  // The connection dies after the entries are received but before they are
  // applied. This is the moment the design is built around: the cursor has
  // moved, so they will not be sent again, which means they had better still
  // be here.
  const page = engine.serve(cloud, { since: engine.cursor(desktop, 'download'), device: DESK_DEVICE });
  engine.receive(desktop, page.entries);
  engine.setCursor(desktop, 'download', page.cursor);

  const waiting = desktop.prepare('SELECT COUNT(*) c FROM sync_inbox').get().c;
  ck('entries received but not yet applied are on disk, not in memory',
    waiting >= 5, `${waiting} waiting`);

  // Now the school's PC is switched off and on again. Nothing is re-fetched.
  const report = engine.drain(desktop, { side: 'desktop' });
  ck('on restart they apply from the inbox, with nothing re-fetched',
    report.applied >= 5, JSON.stringify(report));
  ck('...and all five notices are here',
    desktop.prepare("SELECT COUNT(*) c FROM announcements WHERE body = 'notice'").get().c === 5);
  ck('...and the inbox is empty again',
    desktop.prepare('SELECT COUNT(*) c FROM sync_inbox').get().c === 0);

  // A second drain of the same inbox content must change nothing — the proof
  // that the drain itself is replayable, not just the transport.
  engine.receive(desktop, page.entries);
  engine.drain(desktop, { side: 'desktop' });
  ck('replaying the whole inbox does not duplicate a single row',
    desktop.prepare("SELECT COUNT(*) c FROM announcements WHERE body = 'notice'").get().c === 5);
}

// ── offline, then online ────────────────────────────────────────────────────
console.log('\n── a school with no internet at all ──');
{
  // The transport simply fails. Every requirement about offline operation comes
  // down to this: the work happens, the journal keeps it, and nothing is lost.
  const dead = {
    post: async () => { throw new Error('ENOTFOUND cloud.edusoft.gh'); },
    get: async () => { throw new Error('ENOTFOUND cloud.edusoft.gh'); },
  };

  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  for (let i = 0; i < 12; i++) {
    desktop.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, status)
                     VALUES ('Offline', ?, ?, 1, 'active')`).run(`Pupil ${i}`, `ADM-OFF-${i}`);
  }
  const result = await engine.cycle(desktop, { post: dead.post, get: dead.get });
  ck('a sync with no connection fails without throwing', result.ok === false);
  ck('...the twelve admissions are still in the database',
    desktop.prepare("SELECT COUNT(*) c FROM students WHERE index_number LIKE 'ADM-OFF-%'").get().c === 12);
  ck('...and all twelve are still owed to the cloud',
    journal.pendingCount(desktop) >= 12, `${journal.pendingCount(desktop)} pending`);

  const s = engine.status(desktop);
  ck('the sync screen can say how far behind the school is', s.pending_upload >= 12);

  // The connection comes back.
  const back = await engine.cycle(desktop, transport);
  ck('when the connection returns everything goes up', back.upload.ok
    && journal.pendingCount(desktop) === 0, `pushed ${back.upload.pushed}`);
  ck('...and the cloud has all twelve',
    cloud.prepare("SELECT COUNT(*) c FROM students WHERE index_number LIKE 'ADM-OFF-%'").get().c === 12);
}

// ── what cannot be asked of the engine ──────────────────────────────────────
console.log('\n── things it must refuse ──');
{
  const refused = engine.accept(cloud, [{
    entry_uid: 'x1', record_uid: 'r1', table: 'api_tokens', op: 'insert',
    after: { token_hash: 'stolen', device_name: 'mine', subject_type: 'staff' }, refs: {},
  }], { side: 'cloud', device: DESK_DEVICE });
  ck('a device credential cannot be synced, whatever asks',
    !cloud.prepare("SELECT 1 FROM api_tokens WHERE device_name = 'mine'").get());
  ck('...and the refusal is reported rather than the entry being retried forever',
    refused.accepted.includes('x1') || refused.refused.includes('x1'));

  const nonsense = engine.accept(cloud, [{
    entry_uid: 'x2', record_uid: 'r2', table: 'students; DROP TABLE students', op: 'insert',
    after: { full_name: 'nobody' }, refs: {},
  }], { side: 'cloud', device: DESK_DEVICE });
  ck('a table name that is not a table is refused, not interpolated',
    !!cloud.prepare("SELECT 1 FROM students LIMIT 1").get() && nonsense.ok);

  const financial = SYNCED.filter(isFinancial);
  ck('every money table is classified as append-only or cloud-authoritative',
    financial.every(t => ['append', 'cloud'].includes(authority.authorityFor(t))),
    `${financial.length} tables`);
}

// ── a school that was already running before any of this existed ───────────
console.log('\n── adopting a school that has been offline for months ──');
{
  // The case the first real school is in, and the one the journal alone cannot
  // answer: its records were written before the journal existed, so the journal
  // has nothing to say about them.
  const old = makeDb('desktop');          // a school's PC, pre-cloud
  const adoptLib = require(path.join(ROOT, 'electron/db/adopt.js'));

  // A year of work, done with nobody watching: no device, no user, no journal
  // worth anything. Dropping the triggers is how a pre-release database
  // actually looks — the rows are there and the journal is not.
  const { dropSyncTriggers } = require(path.join(ROOT, 'electron/db/sync_schema.js'));
  dropSyncTriggers(old);
  const { uuidv7 } = require(path.join(ROOT, 'electron/utils/uid.js'));
  for (let i = 0; i < 40; i++) {
    old.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, status, record_uid)
                 VALUES ('Owusu', ?, ?, 1, 'active', ?)`)
      .run(`Pupil ${i}`, `OLD-${i}`, uuidv7());
  }
  const first = old.prepare("SELECT id, record_uid FROM students WHERE index_number = 'OLD-0'").get();
  for (let i = 0; i < 10; i++) {
    old.prepare(`INSERT INTO payments (student_id, amount, payment_date, payment_method, receipt_number, term_id, record_uid)
                 VALUES (?, 100, '2025-10-02', 'Cash', ?, 1, ?)`)
      .run(first.id, `OLD-RCT-${i}`, uuidv7());
  }
  // Put the triggers back, as the upgrade does.
  applySyncSchema(old);
  old.prepare("DELETE FROM settings WHERE key = 'cloud_last_journal_at'").run();

  ck('the school has a year of records and a journal with nothing in it',
    old.prepare('SELECT COUNT(*) c FROM students').get().c === 40
    && journal.pendingCount(old) === 0, `${journal.pendingCount(old)} pending`);
  ck('...so something has to notice there is anything to send', adoptLib.needed(old) === true);

  const report = adoptLib.adopt(old);
  ck('adoption writes the school\'s contents into the journal',
    report.entries >= 50, `${report.entries} entries across ${Object.keys(report.tables).length} tables`);
  ck('...without complaining about any table', report.errors.length === 0, report.errors.slice(0, 3).join('; '));
  // The seed is not adopted. Two mechanisms reach that answer and either is
  // fine: a row already in the journal is not journalled twice, and a row whose
  // identity IS the derived seed identity is skipped outright. What matters is
  // the outcome, so that is what is asserted — and the identity rule is checked
  // directly below, because on a database where the seed was never journalled
  // it is the only thing standing between the cloud and fourteen extra classes.
  const adoptedSeedTables = old.prepare(`
    SELECT COUNT(*) c FROM sync_journal
     WHERE source = 'adopt' AND table_name IN ('class_groups', 'designations', 'subjects', 'terms')
  `).get().c;
  ck('...and does not adopt the seed, because both sides already have it',
    adoptedSeedTables === 0, `${adoptedSeedTables} seed rows adopted`);
  const recognised = adoptLib.seedUids(old);
  ck('...which it can tell by identity alone, not by table',
    (recognised.get('class_groups') || new Set()).size === 14
    && (recognised.get('designations') || new Set()).size === 10,
    `${(recognised.get('class_groups') || new Set()).size} classes recognised as seed`);
  // And the sharper half of that rule: a class the school RENAMED is its own
  // fact about its own school, no longer the seed, and must travel.
  old.prepare("UPDATE class_groups SET name = 'Primary One' WHERE name = 'Basic 1'").run();
  ck('...while a class the school renamed is no longer the seed and does travel',
    !(adoptLib.seedUids(old).get('class_groups') || new Set()).has(
      old.prepare("SELECT record_uid FROM class_groups WHERE name = 'Primary One'").get().record_uid));
  ck('...putting pupils before the payments that reference them',
    adoptLib.dependencyOrder(old).indexOf('students') < adoptLib.dependencyOrder(old).indexOf('payments'));

  // Running it twice must not double the school.
  const second = adoptLib.adopt(old, { onlyIfNeeded: false });
  ck('running it again adopts nothing further', second.entries === 0, `${second.entries} entries`);

  // And now the ordinary upload carries it, to a cloud that has never heard of
  // this school. No special route, no bulk import — the same engine.
  const freshCloud = makeDb('cloud');
  const oldDevice = syncContext.deviceId(old);
  const link2 = {
    post: async (entries) => engine.accept(freshCloud, entries, { side: 'cloud', device: oldDevice }),
    get: async (since) => engine.serve(freshCloud, { since, device: oldDevice }),
  };
  let guard = 0;
  while (journal.pendingCount(old) > 0 && guard++ < 20) {
    const up = await engine.upload(old, link2.post, { batch: 500 });
    if (!up.ok || !up.pushed) break;
  }
  ck('the whole school reaches a cloud that had never heard of it',
    freshCloud.prepare("SELECT COUNT(*) c FROM students WHERE index_number LIKE 'OLD-%'").get().c === 40,
    `${freshCloud.prepare("SELECT COUNT(*) c FROM students WHERE index_number LIKE 'OLD-%'").get().c} of 40 pupils`);
  ck('...with its payments attached to the right pupils',
    freshCloud.prepare(`SELECT COUNT(*) c FROM payments p JOIN students s ON s.id = p.student_id
                         WHERE s.index_number = 'OLD-0'`).get().c === 10);
  ck('...and its classes not duplicated, because the seed has one identity',
    freshCloud.prepare('SELECT COUNT(*) c FROM class_groups').get().c === 14,
    `${freshCloud.prepare('SELECT COUNT(*) c FROM class_groups').get().c} classes`);
  ck('...and nothing left owing', journal.pendingCount(old) === 0);
  ck('...and the adoption is recorded, so it does not happen again',
    !!adoptLib.completedAt(old) && adoptLib.needed(old) === false);
}

// ── what a stolen machine credential may not do ────────────────────────────
console.log('\n── an entry is not authority on its own ──');
{
  const modules = require(path.join(ROOT, 'electron/db/modules.js'));
  ck('every table that crosses is mapped to a module somebody can be denied',
    modules.unmapped(SYNCED).length === 0, modules.unmapped(SYNCED).join(', '));

  // The journal route widened what a device credential can do: before it, a
  // device token pushed collapsed projections; after it, it can write any
  // synced table — and `users` is a synced table. So an entry that would grant
  // somebody access has to name a person who may grant it.
  const forged = {
    entry_uid: 'forged-1', record_uid: 'forged-user-uid', table: 'users', op: 'insert',
    after: { username: 'backdoor', password_hash: 'x', full_name: 'Nobody',
             designation_id: 1, is_active: 1 },
    refs: {}, device_id: DESK_DEVICE, actor_uid: null,
  };
  engine.accept(cloud, [forged], { side: 'cloud', device: DESK_DEVICE });
  ck('an unattributed account cannot be created by a machine credential alone',
    !cloud.prepare("SELECT 1 FROM users WHERE username = 'backdoor'").get());
  ck('...and the attempt is on the record rather than silently dropped',
    !!cloud.prepare(`SELECT 1 FROM sync_conflicts WHERE entity_type = 'users'
                      AND cloud_value LIKE 'unattributed%'`).get());

  // Naming somebody is not enough either: it has to be somebody who may.
  syncContext.stamp(cloud, { userId: 1, source: 'ipc' });
  cloud.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
                 VALUES ('teacher1', 'x', 'A Teacher', 4, 1)`).run();
  const teacher = cloud.prepare("SELECT id, record_uid FROM users WHERE username = 'teacher1'").get();
  const claimed = {
    entry_uid: 'forged-2', record_uid: 'forged-user-2', table: 'users', op: 'insert',
    after: { username: 'backdoor2', password_hash: 'x', full_name: 'Nobody',
             designation_id: 1, is_active: 1 },
    refs: {}, device_id: DESK_DEVICE, actor_uid: teacher.record_uid,
  };
  engine.accept(cloud, [claimed], { side: 'cloud', device: DESK_DEVICE });
  ck('...nor by naming a class teacher, who may not grant access',
    !cloud.prepare("SELECT 1 FROM users WHERE username = 'backdoor2'").get());

  // And the permission is read HERE, so an account revoked on this side cannot
  // act on an entry stamped before it was.
  //
  // The administrator is created rather than looked for: a seeded database has
  // designations and no people, so looking would have found nobody and the
  // positive half of this — that somebody who MAY still can — would have been
  // skipped without saying so.
  cloud.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
                 VALUES ('head1', 'x', 'The Head', 1, 1)`).run();
  const head = cloud.prepare("SELECT id, record_uid FROM users WHERE username = 'head1'").get();
  ck('the school has an administrator to act', !!head);
  {
    const legitimate = {
      entry_uid: 'legit-1', record_uid: 'new-user-uid', table: 'users', op: 'insert',
      after: { username: 'bursar', password_hash: 'x', full_name: 'A Bursar',
               designation_id: 6, is_active: 1 },
      refs: {}, device_id: DESK_DEVICE, actor_uid: head.record_uid,
    };
    engine.accept(cloud, [legitimate], { side: 'cloud', device: DESK_DEVICE });
    ck('...while the administrator who may, does',
      !!cloud.prepare("SELECT 1 FROM users WHERE username = 'bursar'").get());

    cloud.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(head.id);
    const afterRevoke = {
      entry_uid: 'legit-2', record_uid: 'new-user-uid-2', table: 'users', op: 'insert',
      after: { username: 'bursar2', password_hash: 'x', full_name: 'Another',
               designation_id: 6, is_active: 1 },
      refs: {}, device_id: DESK_DEVICE, actor_uid: head.record_uid,
    };
    engine.accept(cloud, [afterRevoke], { side: 'cloud', device: DESK_DEVICE });
    ck('...and stops as soon as the account is revoked HERE, whatever the entry says',
      !cloud.prepare("SELECT 1 FROM users WHERE username = 'bursar2'").get());
    cloud.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(head.id);
  }

  // A register is not an access change, so it still travels unattributed —
  // which is what keeps migrations, backups and adoption working.
  ck('a pupil record still crosses without a named actor',
    modules.requiresNamedActor('students') === false
    && modules.requiresNamedActor('designation_permissions') === true);
}

// ── a number a school already issued ───────────────────────────────────────
console.log('\n── a lease cannot start underneath a school\'s own receipts ──');
{
  const leases = require(path.join(ROOT, 'electron/db/leases.js'));
  const school = makeDb('desktop');
  // A school mid-year: its counter says 1,205 and its last receipt was 1,204.
  school.prepare(`INSERT INTO settings (key, value, category) VALUES ('receipt_counter', '1205', 'system')
                  ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run();
  ck('the floor it must be granted above is its own counter',
    leases.localHighWater(school, 'receipt') === 1205,
    leases.localHighWater(school, 'receipt'));

  // And a database restored from a backup, whose counter is behind what it
  // actually issued. The receipts are the truth, not the counter.
  syncContext.stamp(school, { userId: 1, source: 'ipc' });
  school.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, status)
                  VALUES ('Mensah', 'Ama', 'ADM-L1', 1, 'active')`).run();
  const pupil = school.prepare("SELECT id FROM students WHERE index_number = 'ADM-L1'").get();
  school.prepare(`INSERT INTO payments (student_id, amount, payment_date, payment_method, receipt_number, term_id)
                  VALUES (?, 50, '2026-02-01', 'Cash', '1400', 1)`).run(pupil.id);
  school.prepare("UPDATE settings SET value = '900' WHERE key = 'receipt_counter'").run();
  ck('...or what it has actually issued, when a restored counter is behind',
    leases.localHighWater(school, 'receipt') === 1401,
    leases.localHighWater(school, 'receipt'));

  // A block granted at 1 would hand back receipt 1,400 and the next payment
  // could never be recorded — and because the number is taken inside the
  // payment's own transaction, the retry lands on it again for ever.
  leases.grant(school, 'receipt', { from: 1, to: 500, deviceId: 'x' });
  const collides = leases.take(school, 'receipt');
  ck('...which is why granting from 1 would be a number already on a receipt',
    collides.value === 1 && !!school.prepare('SELECT 1 FROM payments WHERE receipt_number = ?')
      .get(String(1400)), 'the floor is what prevents this');
}

// ── a reference that moved ─────────────────────────────────────────────────
console.log('\n── a pupil changing class is not a conflict ──');
{
  // The before image carries the SENDER'S id for the old class. Compared raw
  // against the receiver's own id, two databases' numbering look like two
  // different values and a clean move reads as a clash — which, for a
  // cloud-authoritative row, keeps the old class and never converges.
  const her = desktop.prepare('SELECT id, current_class_id FROM students WHERE record_uid = ?').get(akosuaUid);
  const from = desktop.prepare('SELECT id, record_uid FROM class_groups WHERE id = ?').get(her.current_class_id);
  const to = desktop.prepare('SELECT id, record_uid FROM class_groups WHERE id <> ? ORDER BY level_order LIMIT 1')
    .get(her.current_class_id);

  syncContext.stamp(desktop, { userId: 1, source: 'ipc' });
  desktop.prepare('UPDATE students SET current_class_id = ? WHERE record_uid = ?').run(to.id, akosuaUid);
  const moved = wire.encode(desktop, desktop.prepare(
    "SELECT * FROM sync_journal WHERE record_uid = ? AND op = 'update' ORDER BY seq DESC LIMIT 1").get(akosuaUid));

  ck('the entry names the class she came from as well as the one she went to',
    moved.before_refs && moved.before_refs.current_class_id
    && moved.before_refs.current_class_id.uid === from.record_uid,
    JSON.stringify(moved.before_refs));

  const res = engine.accept(cloud, [moved], { side: 'cloud', device: DESK_DEVICE });
  const there = cloud.prepare(`SELECT c.record_uid FROM students s JOIN class_groups c ON c.id = s.current_class_id
                                WHERE s.record_uid = ?`).get(akosuaUid);
  ck('...so the move is applied rather than refused as a clash',
    there && there.record_uid === to.record_uid,
    `${JSON.stringify(res.applied)} — she is in ${there && there.record_uid}`);
}

// ── the chain the whole first-school migration hangs on ────────────────────
console.log('\n── an existing school\'s staff accounts reach the cloud ──');
{
  // The case: a school that has been running offline for years has its own
  // Proprietor, who is a stranger to the cloud. Adoption has to carry that
  // person up — and the receiving side refuses an unattributed change to a
  // school's accounts, so the pass cannot be attributed to them. If this
  // chain is broken, every staff account the school already had is refused
  // and nobody can sign in online.
  const adoptLib = require(path.join(ROOT, 'electron/db/adopt.js'));
  const { uuidv7 } = require(path.join(ROOT, 'electron/utils/uid.js'));

  const school = makeDb('desktop');
  const sky = makeDb('cloud');
  const device = syncContext.deviceId(school);

  // The cloud's administrator, created when the Super Admin enrolled.
  syncContext.stamp(sky, { userId: null, source: 'ipc' });
  sky.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
               VALUES ('nickland-setup', 'x', 'Set Up By Nickland', 1, 1)`).run();
  const cloudAdmin = sky.prepare("SELECT id, record_uid FROM users WHERE username = 'nickland-setup'").get();

  // The school's own people, from years before any of this.
  const { dropSyncTriggers } = require(path.join(ROOT, 'electron/db/sync_schema.js'));
  dropSyncTriggers(school);
  school.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active, record_uid)
                  VALUES ('proprietor', 'x', 'The Proprietor', 1, 1, ?)`).run(uuidv7());
  school.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active, record_uid)
                  VALUES ('bursar', 'x', 'The Bursar', 6, 1, ?)`).run(uuidv7());
  applySyncSchema(school);
  school.prepare("DELETE FROM settings WHERE key = 'cloud_last_journal_at'").run();

  // Activation: the cloud's administrator is materialised locally WITH the
  // cloud's own identity for them, and pinned as the one the cloud knows.
  const { __materialiseAdministratorForTest } = require(path.join(ROOT, 'electron/licence/refresh.js'));
  __materialiseAdministratorForTest(school, {
    user: { username: 'nickland-setup', full_name: 'Set Up By Nickland',
            record_uid: cloudAdmin.record_uid },
    designation: 'Proprietor', must_change_password: false,
  }, 'a-long-enough-password');

  const localAdmin = school.prepare("SELECT id, record_uid FROM users WHERE username = 'nickland-setup'").get();
  ck('activation gives the local copy of that person the CLOUD\'s identity',
    localAdmin && localAdmin.record_uid === cloudAdmin.record_uid,
    localAdmin && localAdmin.record_uid);
  ck('...so the first sync cannot push them up as a second administrator',
    sky.prepare('SELECT COUNT(*) c FROM users WHERE record_uid = ?').get(cloudAdmin.record_uid).c === 1);
  ck('...and adoption is attributed to them, not to a Proprietor the cloud has never met',
    adoptLib.adoptingAdministrator(school) === localAdmin.id,
    `picked user ${adoptLib.adoptingAdministrator(school)}, wanted ${localAdmin.id}`);

  // Now the whole pass, up to a cloud that knows only its own administrator.
  adoptLib.adopt(school);
  const transport2 = {
    post: async (entries) => engine.accept(sky, entries, { side: 'cloud', device }),
    get: async (since) => engine.serve(sky, { since, device }),
  };
  let guard = 0;
  while (journal.pendingCount(school) > 0 && guard++ < 20) {
    const up = await engine.upload(school, transport2.post, { batch: 500 });
    if (!up.ok || !up.pushed) break;
  }

  ck('the school\'s own Proprietor reaches the cloud',
    sky.prepare("SELECT COUNT(*) c FROM users WHERE username = 'proprietor'").get().c === 1);
  ck('...and the bursar with them',
    sky.prepare("SELECT COUNT(*) c FROM users WHERE username = 'bursar'").get().c === 1);
  ck('...and nothing was refused as an unattributed change to access',
    sky.prepare(`SELECT COUNT(*) c FROM sync_conflicts
                  WHERE cloud_value LIKE 'unattributed%'`).get().c === 0,
    JSON.stringify(sky.prepare("SELECT cloud_value FROM sync_conflicts LIMIT 1").get() || {}));
  ck('...and the school has three accounts, not four',
    sky.prepare('SELECT COUNT(*) c FROM users').get().c === 3,
    sky.prepare('SELECT username FROM users').all().map(r => r.username).join(', '));
}

// ── accounts made on the desktop before it was ever connected ──────────────
console.log('\n── a login created on the desktop signs in online ──');
for (const withPupils of [true, false]) {
  const adoptLib = require(path.join(ROOT, 'electron/db/adopt.js'));
  const { __materialiseAdministratorForTest } = require(path.join(ROOT, 'electron/licence/refresh.js'));
  const pc = makeDb('desktop');
  const sky = makeDb('cloud');
  const device = syncContext.deviceId(pc);
  const say = withPupils ? '' : ' (a school with no pupils entered yet)';

  syncContext.stamp(sky, { userId: null, source: 'ipc' });
  sky.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
               VALUES ('head', 'x', 'The Head', 2, 1)`).run();
  const cloudAdmin = sky.prepare("SELECT record_uid FROM users WHERE username = 'head'").get();

  // The desktop has its own `admin`, unknown to the cloud, who adds a teacher.
  // Unlike the adoption case above, the journal is running and records both.
  syncContext.stamp(pc, { userId: null, source: 'ipc' });
  const addUser = (name, desig, hash) => pc.prepare(`INSERT INTO users
    (username, password_hash, full_name, designation_id, is_active) VALUES (?, ?, ?, ?, 1)`).run(name, hash, name, desig);
  addUser('admin', 2, 'h-admin');
  const local = pc.prepare("SELECT id FROM users WHERE username = 'admin'").get();
  syncContext.stamp(pc, { userId: local.id, source: 'ipc' });
  addUser('early', 4, 'h-early');
  if (withPupils) {
    pc.prepare(`INSERT INTO students (surname, first_name, index_number, status)
                VALUES ('Mensah', 'Ama', 'ADM-V1', 'Active')`).run();
  }

  pc.prepare("DELETE FROM settings WHERE key = 'cloud_last_journal_at'").run();
  __materialiseAdministratorForTest(pc, {
    user: { username: 'head', full_name: 'The Head', record_uid: cloudAdmin.record_uid },
    designation: 'Super Admin', must_change_password: false,
  }, 'a-long-enough-password');

  const send = async () => {
    if (adoptLib.needed(pc)) adoptLib.adopt(pc);
    for (let i = 0; i < 20 && journal.pendingCount(pc) > 0; i++) {
      const up = await engine.upload(pc,
        async (entries) => engine.accept(sky, entries, { side: 'cloud', device }), { batch: 500 });
      if (!up.ok || !up.pushed) break;
    }
    pc.prepare(`INSERT INTO settings (key, value, category) VALUES ('cloud_last_journal_at', '2026-01-01', 'cloud')
                ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run();
  };
  const hashOnline = (name) => (sky.prepare('SELECT password_hash FROM users WHERE username = ?').get(name) || {}).password_hash;

  await send();
  ck(`an account made before connecting is online, with its password${say}`, hashOnline('early') === 'h-early');
  ck(`...and so is the desktop administrator who made it${say}`, hashOnline('admin') === 'h-admin');

  syncContext.stamp(pc, { userId: local.id, source: 'ipc' });
  addUser('late', 4, 'h-late');
  const mine = pc.prepare("SELECT user_id FROM sync_journal WHERE table_name = 'users' ORDER BY seq DESC LIMIT 1").get();
  await send();
  ck(`...and an account they add after connecting${say}`, hashOnline('late') === 'h-late');
  ck(`...which stays in their own name${say}`,
    mine.user_id === local.id
    && pc.prepare("SELECT user_id FROM sync_journal WHERE table_name = 'users' ORDER BY seq DESC LIMIT 1").get().user_id === local.id);
}

// ── a receipt number is not an integer ─────────────────────────────────────
console.log('\n── the floor, when receipts look like FE/26/01400 ──');
{
  const leases = require(path.join(ROOT, 'electron/db/leases.js'));
  const school = makeDb('desktop');
  syncContext.stamp(school, { userId: 1, source: 'ipc' });
  school.prepare(`INSERT INTO students (surname, first_name, index_number, current_class_id, status)
                  VALUES ('Mensah', 'Ama', 'ADM-R1', 1, 'active')`).run();
  const pupil = school.prepare("SELECT id FROM students WHERE index_number = 'ADM-R1'").get();

  // The real shape. CAST('FE/26/01400' AS INTEGER) is 0, which is how the
  // first version of this read a school on receipt 1,400 as being on none.
  school.prepare(`INSERT INTO payments (student_id, amount, payment_date, payment_method, receipt_number, term_id)
                  VALUES (?, 50, '2026-02-01', 'Cash', 'FE/26/01400', 1)`).run(pupil.id);
  school.prepare(`INSERT INTO settings (key, value, category) VALUES ('receipt_counter', '900', 'system')
                  ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run();
  ck('a receipt number in the shape a school actually issues is read',
    leases.localHighWater(school, 'receipt') === 1401,
    leases.localHighWater(school, 'receipt'));

  // And the other desks, which draw on the SAME counter with other prefixes.
  school.prepare(`INSERT INTO books_payments (student_id, amount, payment_date, receipt_number)
                  VALUES (?, 20, '2026-02-02', 'BK/26/02000')`).run(pupil.id);
  ck('...from whichever desk issued it, because they share one counter',
    leases.localHighWater(school, 'receipt') === 2001,
    leases.localHighWater(school, 'receipt'));
  ck('...and a six-figure sequence is not truncated',
    leases.receiptSequence('FE/26/123456') === 123456);
  ck('...and a device-suffixed number still reads as its block\'s last',
    leases.receiptSequence('4500-A7F3') === 4500);
}

// ── one person, one password, one account ───────────────────────────────────
console.log('\n── a password is the latest one, wherever it was changed ──');
{
  const { applyEntry } = require(path.join(ROOT, 'electron/server/sync/apply_entry.js'));
  const auth = require(path.join(ROOT, 'electron/ipc/auth.js'));
  const refresh = require(path.join(ROOT, 'electron/licence/refresh.js'));
  const { setSetting } = require(path.join(ROOT, 'electron/utils/idgen.js'));
  const pc = makeDb('desktop');
  const superAdmin = pc.prepare("SELECT id FROM designations WHERE name = 'Super Admin'").get().id;
  pc.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
              VALUES ('admin', 'h0', 'Administrator', ?, 1)`).run(superAdmin);
  const acct = pc.prepare("SELECT id, record_uid FROM users WHERE username = 'admin'").get();
  const hash = () => pc.prepare('SELECT password_hash FROM users WHERE id = ?').get(acct.id).password_hash;
  const fromCloud = (id, before, after, at) => applyEntry(pc, {
    entry_uid: id, record_uid: acct.record_uid, table: 'users', op: 'update',
    before, after, refs: {}, happened_at: at,
  }, { side: 'desktop', actorId: acct.id });

  pc.prepare("UPDATE users SET password_hash = 'h1' WHERE id = ?").run(acct.id);
  fromCloud('acct-1', { password_hash: 'h0', last_login: null },
            { password_hash: 'h0', last_login: '2099-01-02 08:00:00' }, '2099-01-02 08:00:00');
  ck('a sign-in online never puts back a password changed on this computer', hash() === 'h1', hash());
  ck('...while what that sign-in did change is taken',
    pc.prepare('SELECT last_login FROM users WHERE id = ?').get(acct.id).last_login === '2099-01-02 08:00:00');
  fromCloud('acct-2', { password_hash: 'h0' }, { password_hash: 'h3' }, '2000-01-01 00:00:00');
  ck('of two password changes, an earlier online one does not replace a later one here',
    hash() === 'h1', hash());
  fromCloud('acct-3', { password_hash: 'h0' }, { password_hash: 'h4' }, '2099-02-01 00:00:00');
  ck('...and a later one does', hash() === 'h4', hash());

  // Signing in by email.
  pc.prepare(`INSERT INTO staff (surname, first_name, email, role) VALUES ('Mensah', 'Kofi', 'Kofi@AveMaria.test', 'Teacher')`).run();
  const staffId = pc.prepare("SELECT id FROM staff WHERE email = 'Kofi@AveMaria.test'").get().id;
  pc.prepare(`INSERT INTO users (username, password_hash, full_name, staff_id, is_active)
              VALUES ('kofi', 'x', 'Kofi Mensah', ?, 1)`).run(staffId);
  ck('the email on a staff record signs in as that person', auth.accountFor(pc, ' kofi@avemaria.test ') === 'kofi');
  ck('...and a username is a username', auth.accountFor(pc, 'kofi') === 'kofi');

  // The administrator the cloud registered, folded into the school's own admin.
  pc.prepare(`INSERT INTO users (username, password_hash, full_name, designation_id, is_active)
              VALUES ('avemariaschool.ach', 'hc', 'Head', ?, 1)`).run(superAdmin);
  const reg = pc.prepare("SELECT id, record_uid FROM users WHERE username = 'avemariaschool.ach'").get();
  pc.prepare(`INSERT INTO user_permission_overrides (user_id, module, can_view) VALUES (?, 'fees', 1)`).run(reg.id);
  setSetting(pc, 'cloud_administrator_uid', reg.record_uid, 'cloud');
  refresh.rememberIdentities(pc, [{ email: 'Head@AveMaria.test', username: 'avemariaschool.ach', role: 'school_admin' }]);
  ck('the administrator\'s online email signs in here too',
    auth.accountFor(pc, 'head@avemaria.test') === 'avemariaschool.ach');
  ck('...and nothing is merged while the cloud still names the same account',
    !!pc.prepare('SELECT 1 FROM users WHERE id = ?').get(reg.id));

  const pendingBefore = journal.pendingCount(pc);
  refresh.rememberIdentities(pc, [{ email: 'head@avemaria.test', username: 'admin', role: 'school_admin' }]);
  ck('once the cloud has folded it into "admin", the local copy goes too',
    !pc.prepare('SELECT 1 FROM users WHERE id = ?').get(reg.id));
  ck('...what pointed at it points at "admin"',
    !!pc.prepare("SELECT 1 FROM user_permission_overrides WHERE user_id = ? AND module = 'fees'").get(acct.id));
  ck('...the email signs in as "admin"', auth.accountFor(pc, 'head@avemaria.test') === 'admin');
  ck('...the cloud administrator is now "admin"',
    pc.prepare("SELECT value FROM settings WHERE key = 'cloud_administrator_uid'").get().value === acct.record_uid);
  ck('...and none of it is sent back up, because the cloud did it first',
    journal.pendingCount(pc) === pendingBefore, `${pendingBefore} -> ${journal.pendingCount(pc)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

})().catch(e => { console.error('\n✗ the suite itself fell over:', e); process.exit(1); });
