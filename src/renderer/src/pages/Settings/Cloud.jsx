// Nickland Edusoft — Online & Sync
//
// Connecting this computer to the school's online system, and keeping the two
// in step. Three tabs, because they are three different jobs done at three
// different times:
//
//   This computer  activating the installation against the school's online
//                  account. Done once — and again if the machine is replaced or
//                  its lease goes stale. ALWAYS reachable: the old page hid this
//                  form whenever a School ID was filled in, which is exactly the
//                  state an existing school is in, so it could never activate.
//   Sync           whether records are going up and coming down, and what to do
//                  when they are not. The everyday tab.
//   Advanced       the School ID and sync key by hand. Activation fills both in;
//                  this is for the rare case it cannot be used.
//
// The desktop stays the source of truth throughout. Nothing here can lose the
// school's data: the worst any control does is queue records again.
import React, { useEffect, useState } from 'react';
import { useStore } from '../../store/index.js';
import { fmtDate } from '../../lib/format.js';

const TABS = [
  { id: 'computer', label: 'This computer' },
  { id: 'sync',     label: 'Sync' },
  { id: 'advanced', label: 'Advanced' },
];

// The licence state, in the words a school office uses.
function computerBadge(lic) {
  if (!lic) return { cls: 'badge-muted', text: 'Checking…' };
  if (!lic.activated) return { cls: 'badge-warning', text: 'Not connected' };
  if (lic.access === 'blocked') return { cls: 'badge-danger', text: 'Blocked' };
  if (lic.access === 'read_only') return { cls: 'badge-warning', text: 'Read-only' };
  return { cls: 'badge-success', text: 'Connected' };
}

export default function Cloud() {
  const showToast = useStore(s => s.showToast);
  const [st, setSt] = useState(null);
  const [tab, setTab] = useState(null);
  const [busy, setBusy] = useState('');                 // which action is running
  const [form, setForm] = useState({ baseUrl: '', apiKey: '', schoolId: '' });
  const [connect, setConnect] = useState({ portalUrl: '', email: '', password: '', label: '' });
  const [connectError, setConnectError] = useState('');
  const [reconnect, setReconnect] = useState(false);    // show the form on an activated computer
  const [conflicts, setConflicts] = useState([]);
  const [showConflicts, setShowConflicts] = useState(false);

  async function refresh() {
    const s = await window.api.cloud.status();
    if (!s?.ok) return;
    setSt(s);
    setForm(f => ({ baseUrl: s.base_url || '', apiKey: f.apiKey, schoolId: s.school_id || '' }));
    setConnect(c => ({ ...c, portalUrl: c.portalUrl || s.base_url || '' }));
    // First visit: open where the work is. An unconnected computer has one job.
    setTab(t => t || (s.licence?.activated ? 'sync' : 'computer'));
  }
  useEffect(() => { refresh(); }, []);

  const lic = st?.licence;
  const activated = !!lic?.activated;
  const badge = computerBadge(lic);
  const waiting = st?.journal?.pending_upload ?? 0;
  const lastSync = st?.last_push_at || st?.last_pull_at;

  // ── This computer ─────────────────────────────────────────────────────
  async function activate(e) {
    e?.preventDefault();
    setConnectError('');
    if (!connect.portalUrl.trim()) return setConnectError('Enter the school’s online address.');
    if (!connect.email.trim() || !connect.password) return setConnectError('Enter the administrator’s email and password.');
    setBusy('activate');
    const r = await window.api.licence.activate({
      portalUrl: connect.portalUrl.trim(),
      email: connect.email.trim(), password: connect.password,
      label: connect.label.trim() || undefined,
    });
    setBusy('');
    if (!r?.ok) {
      setConnectError(r?.message || r?.error || 'That did not work. Check the details and try again.');
      return;
    }
    setConnect(c => ({ ...c, email: '', password: '', label: '' }));
    setReconnect(false);
    showToast('This computer is connected. Its records will go up on the next sync.', 'success');
    await refresh();
    setTab('sync');
  }

  // ── Sync ──────────────────────────────────────────────────────────────
  async function toggle(on) {
    setBusy('toggle');
    const r = await window.api.cloud.configure({ enabled: on });
    setBusy('');
    if (r?.ok === false) showToast(r.error || 'Could not switch sync on', 'error');
    else if (!on) showToast('Sync is off', 'success');
    else if (r?.backfilled) {
      const n = Object.values(r.backfilled).reduce((a, b) => a + b, 0);
      showToast(`Sync is on — ${n} existing record(s) queued`, 'success');
    } else showToast('Sync is on', 'success');
    refresh();
  }

  async function pushNow() {
    setBusy('push');
    const r = await window.api.cloud.pushNow();
    setBusy('');
    const left = r.remaining > 0 ? ` — ${r.remaining} still waiting, send again to continue` : '';
    const why = r.error === 'timeout'
      ? 'The online system took too long to answer. Try again in a minute.'
      : (r.error || 'Sending failed');
    showToast(r.ok ? `Sent ${r.pushed} update(s)${left}` : why, r.ok ? 'success' : 'error');
    refresh();
  }

  // "More to come" matters after a long outage: a computer that was off for a
  // month has thousands of changes, and a pull that stops at a full batch with
  // no explanation looks stuck rather than busy.
  async function pullNow() {
    setBusy('pull');
    const r = await window.api.cloud.pullNow();
    setBusy('');
    showToast(
      r.ok ? `Applied ${r.applied} change(s)${r.more ? ' — more to come; the next sync carries on' : ''}`
           : (r.error || 'Receiving failed'),
      r.ok ? 'success' : 'error');
    refresh();
  }

  async function backfill() {
    setBusy('backfill');
    const r = await window.api.cloud.backfill();
    setBusy('');
    if (r?.ok) {
      const c = r.counts;
      showToast(`Queued ${r.total}: ${c.students} student(s), ${c.parents} parent(s), ${c.announcements} notice(s), ${c.receipts} receipt(s)`, 'success');
    } else showToast(r?.error || 'Could not queue the re-send', 'error');
    refresh();
  }

  // What the school kept when a teacher's off-site work disagreed with it.
  // Shown only when there is something to show.
  async function loadConflicts() {
    const r = await window.api.cloud.conflicts({ limit: 50 });
    setConflicts(r?.ok ? (r.conflicts || []) : []);
    setShowConflicts(true);
  }
  async function dismissConflict(id) {
    await window.api.cloud.conflictReviewed(id);
    setConflicts(cs => cs.filter(c => c.id !== id));
    refresh();
  }

  // ── Advanced ──────────────────────────────────────────────────────────
  async function save(e) {
    e?.preventDefault();
    const patch = { baseUrl: form.baseUrl, schoolId: form.schoolId };
    if (form.apiKey) patch.apiKey = form.apiKey;
    const r = await window.api.cloud.configure(patch);
    if (r?.ok === false) showToast(r.error || 'Could not save', 'error');
    else showToast('Connection details saved', 'success');
    setForm(f => ({ ...f, apiKey: '' }));
    refresh();
  }
  async function test() {
    setBusy('test');
    const r = await window.api.cloud.test();
    setBusy('');
    showToast(r.ok ? `Reached the online system${r.school ? ' — ' + (r.school.name || r.school) : ''}` : (r.error || 'Could not reach it'),
      r.ok ? 'success' : 'error');
  }

  const showForm = !activated || reconnect;

  return (
    <div className="os-page">
      <header className="os-header">
        <h2 className="page-title">Online &amp; Sync</h2>
        <p className="page-subtitle">
          Connect this computer to the school’s online system, so teachers can work from their phones
          and their work comes back here. Everything keeps working without the internet.
        </p>
      </header>

      {/* Where things stand, in one line, on every tab. */}
      <section className="card os-summary" aria-label="Current state">
        <dl className="os-facts">
          <div>
            <dt>This computer</dt>
            <dd><span className={`badge ${badge.cls}`}>{badge.text}</span></dd>
          </div>
          <div>
            <dt>Sync</dt>
            <dd><span className={`badge ${st?.enabled ? 'badge-success' : 'badge-muted'}`}>{st ? (st.enabled ? 'On' : 'Off') : '…'}</span></dd>
          </div>
          <div>
            <dt>Waiting to go up</dt>
            <dd className="os-num">{st ? waiting : '…'}</dd>
          </div>
          <div>
            <dt>Last sync</dt>
            <dd>{lastSync ? fmtDate(lastSync) : 'Not yet'}</dd>
          </div>
        </dl>
        {lic?.message && (!lic.activated || lic.access !== 'full') && (
          <p className="os-note os-note-warning" role="status">{lic.message}</p>
        )}
        {st?.blocked_message && <p className="os-note os-note-danger" role="alert">{st.blocked_message}</p>}
      </section>

      <div className="tabs os-tabs" role="tablist" aria-label="Online & Sync">
        {TABS.map(t => (
          <button key={t.id} role="tab" type="button" id={`os-tab-${t.id}`}
            aria-selected={tab === t.id} aria-controls={`os-panel-${t.id}`}
            className={'tab' + (tab === t.id ? ' active' : '')}
            onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'computer' && st && !activated && <span className="os-dot" aria-label="needs attention" />}
          </button>
        ))}
      </div>

      {!st && <div className="card os-panel"><p className="text-muted text-sm">Reading this computer’s settings…</p></div>}

      {/* ── This computer ─────────────────────────────────────────────── */}
      {st && tab === 'computer' && (
        <section className="card os-panel" role="tabpanel" id="os-panel-computer" aria-labelledby="os-tab-computer">
          {activated && (
            <div className="os-block">
              <h3 className="card-title">Connected</h3>
              <dl className="os-rows">
                <div><dt>School</dt><dd>{lic.school_id || st.school_id || '—'}</dd></div>
                {lic.plan_name && <div><dt>Plan</dt><dd>{lic.plan_name}{lic.status_label ? ` · ${lic.status_label}` : ''}</dd></div>}
                <div><dt>Licence</dt><dd><span className={`badge ${badge.cls}`}>{badge.text}</span></dd></div>
                {lic.expires_at && <div><dt>Renews by</dt><dd>{fmtDate(lic.expires_at)}</dd></div>}
                <div><dt>Last checked</dt><dd>{lic.last_checked_at ? fmtDate(lic.last_checked_at) : 'Not yet'}</dd></div>
                {lic.last_error && <div><dt>Last problem</dt><dd className="os-text-warning">{lic.last_error}</dd></div>}
              </dl>
              {!reconnect && (
                <div className="os-actions">
                  <button type="button" className="btn btn-outline" onClick={() => { setReconnect(true); setConnectError(''); }}>
                    Connect again
                  </button>
                  <span className="text-xs text-muted">Use this if the computer was replaced, or the school moved to a new online address.</span>
                </div>
              )}
            </div>
          )}

          {showForm && (
            <form className="os-block" onSubmit={activate} noValidate>
              <h3 className="card-title">{activated ? 'Connect this computer again' : 'Connect this computer'}</h3>
              <p className="text-sm text-muted os-lede">
                Sign in with the school administrator’s Edusoft account. This computer gets its own key
                and licence, and stops counting down to read-only.
              </p>
              <div className="os-fields">
                <div className="form-group os-span">
                  <label htmlFor="os-url">School’s online address</label>
                  <input id="os-url" className="input" type="url" inputMode="url" autoComplete="url"
                    placeholder="https://…" value={connect.portalUrl}
                    onChange={e => setConnect({ ...connect, portalUrl: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="os-email">Administrator email</label>
                  <input id="os-email" className="input" type="email" autoComplete="username"
                    value={connect.email} onChange={e => setConnect({ ...connect, email: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="os-password">Password</label>
                  <input id="os-password" className="input" type="password" autoComplete="current-password"
                    value={connect.password} onChange={e => setConnect({ ...connect, password: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="os-label">Name for this computer <span className="text-muted">(optional)</span></label>
                  <input id="os-label" className="input" placeholder="Office PC"
                    value={connect.label} onChange={e => setConnect({ ...connect, label: e.target.value })} />
                </div>
              </div>
              {connectError && <p className="os-note os-note-danger" role="alert">{connectError}</p>}
              <div className="os-actions">
                <button type="submit" className="btn btn-primary" disabled={busy === 'activate'}>
                  {busy === 'activate' ? 'Connecting…' : 'Connect this computer'}
                </button>
                {reconnect && (
                  <button type="button" className="btn btn-ghost" onClick={() => { setReconnect(false); setConnectError(''); }}>Cancel</button>
                )}
              </div>
            </form>
          )}
        </section>
      )}

      {/* ── Sync ─────────────────────────────────────────────────────── */}
      {st && tab === 'sync' && (
        <section className="card os-panel" role="tabpanel" id="os-panel-sync" aria-labelledby="os-tab-sync">
          <div className="os-block">
            <label className="os-switch">
              <input type="checkbox" checked={!!st.enabled} disabled={busy === 'toggle'}
                onChange={e => toggle(e.target.checked)} />
              <span>
                <strong>Sync with the online system</strong>
                <span className="text-xs text-muted os-block-line">
                  Runs by itself every few minutes while this is on.
                </span>
              </span>
            </label>
            {!activated && (
              <p className="os-note os-note-warning">
                This computer is not connected yet. <button type="button" className="os-link" onClick={() => setTab('computer')}>Connect it</button> first.
              </p>
            )}
          </div>

          <div className="os-block">
            <h3 className="card-title">Progress</h3>
            <dl className="os-rows">
              <div><dt>Records waiting to go up</dt><dd className="os-num">{waiting}</dd></div>
              {st.journal?.waiting_to_apply > 0 && <div><dt>Received, being applied</dt><dd className="os-num">{st.journal.waiting_to_apply}</dd></div>}
              {st.journal?.parked > 0 && <div><dt>Could not be applied</dt><dd className="os-num os-text-warning">{st.journal.parked}</dd></div>}
              <div><dt>Last sent</dt><dd>{st.last_push_at ? fmtDate(st.last_push_at) : 'Not yet'}</dd></div>
              <div><dt>Last received</dt><dd>{st.last_pull_at ? fmtDate(st.last_pull_at) : 'Not yet'}</dd></div>
            </dl>
            {st.adoption?.needed && <p className="os-note">This school’s existing records go up on the next sync.</p>}
          </div>

          {st.conflicts > 0 && (
            <div className="os-block">
              <h3 className="card-title">Kept this computer’s version <span className="badge badge-warning">{st.conflicts}</span></h3>
              <p className="text-sm text-muted os-lede">
                A teacher changed these away from school, but this computer’s record had already moved on.
                This computer’s version was kept. Nothing has been changed — open the mark if the teacher’s figure should win.
              </p>
              {!showConflicts
                ? <button type="button" className="btn btn-outline btn-sm" onClick={loadConflicts}>See which</button>
                : (
                  <ul className="os-list">
                    {!conflicts.length && <li className="text-sm text-muted">Nothing outstanding.</li>}
                    {conflicts.map(c => (
                      <li key={c.id}>
                        <span className="text-sm">
                          <strong>{c.student_name || `Pupil #${c.student_id}`}</strong>
                          {c.subject_name ? ` · ${c.subject_name}` : ''}
                          {' — kept '}<strong>{c.local_value ?? '(blank)'}</strong>
                          {' rather than '}{c.cloud_value ?? '(blank)'}
                          {c.user_name ? ` from ${c.user_name}` : ''}
                        </span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => dismissConflict(c.id)}>Seen</button>
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          )}

          <div className="os-block">
            <div className="os-actions">
              <button type="button" className="btn btn-primary" onClick={pushNow} disabled={!!busy || !st.enabled}>
                {busy === 'push' ? 'Sending…' : 'Send now'}
              </button>
              <button type="button" className="btn btn-outline" onClick={pullNow} disabled={!!busy || !st.enabled}>
                {busy === 'pull' ? 'Receiving…' : 'Receive now'}
              </button>
              <button type="button" className="btn btn-outline" onClick={backfill} disabled={!!busy || !st.enabled}>
                {busy === 'backfill' ? 'Queuing…' : 'Re-send everything'}
              </button>
            </div>
            <p className="text-xs text-muted os-help">
              <strong>Re-send everything</strong> queues every active student, parent account, notice and recent
              receipt again. Use it after importing a class list, or if the online system looks out of step with this computer.
            </p>
          </div>
        </section>
      )}

      {/* ── Advanced ─────────────────────────────────────────────────── */}
      {st && tab === 'advanced' && (
        <section className="card os-panel" role="tabpanel" id="os-panel-advanced" aria-labelledby="os-tab-advanced">
          <form className="os-block" onSubmit={save}>
            <h3 className="card-title">Connection details</h3>
            <p className="text-sm text-muted os-lede">
              Connecting this computer fills these in for you. Change them by hand only if Nickland support asks you to.
            </p>
            <div className="os-fields">
              <div className="form-group os-span">
                <label htmlFor="os-adv-url">Online address</label>
                <input id="os-adv-url" className="input" type="url" placeholder="https://…" value={form.baseUrl}
                  onChange={e => setForm({ ...form, baseUrl: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="os-adv-id">School ID</label>
                <input id="os-adv-id" className="input" value={form.schoolId}
                  onChange={e => setForm({ ...form, schoolId: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="os-adv-key">School key</label>
                <input id="os-adv-key" className="input" type="password" autoComplete="off" value={form.apiKey}
                  placeholder={st.configured ? 'Saved — type to replace' : 'Paste the key'}
                  onChange={e => setForm({ ...form, apiKey: e.target.value })} />
              </div>
            </div>
            <div className="os-actions">
              <button type="submit" className="btn btn-primary">Save</button>
              <button type="button" className="btn btn-outline" onClick={test} disabled={busy === 'test'}>
                {busy === 'test' ? 'Testing…' : 'Test connection'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
