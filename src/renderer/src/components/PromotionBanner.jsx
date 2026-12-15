// Nickland Edusoft — "students have not been promoted into this year".
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Each academic year has its own class register: a past term lists the class
// each pupil was in THAT year. When the school moves into a new year without
// promoting, the new year's classes hold last year's pupils — this banner says
// so wherever results and rolls are worked on, and fixes it in one step.
import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store/index.js';
import Modal from './Modal.jsx';

export function PromoteYearModal({ onClose, onDone }) {
  const showToast = useStore(s => s.showToast);
  const [plan, setPlan] = useState(null);
  const [mapping, setMapping] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      const p = await window.api.students.promotionPlan({});
      if (!p || !p.ok) { setError(p?.error || 'Could not prepare the promotion.'); return; }
      setPlan(p);
      setMapping(p.mapping || {});
    })().catch(e => setError(e.message));
  }, []);

  const classes = plan?.classes || [];
  const className = id => classes.find(c => String(c.id) === String(id))?.name || '—';
  const counts = useMemo(() => {
    const m = {};
    for (const it of plan?.items || []) if (it.from_class_id) m[it.from_class_id] = (m[it.from_class_id] || 0) + 1;
    return m;
  }, [plan]);
  // Pupils whose own report decides otherwise than their class's mapping.
  const exceptions = (plan?.items || []).filter(i => i.action === 'keep' || /Promoted To/.test(i.reason || ''));

  async function promote() {
    setBusy(true);
    try {
      const res = await window.api.students.promoteYear({ yearId: plan.target_year?.id, mapping });
      if (!res || !res.ok) throw new Error(res?.error || 'Promotion failed');
      showToast(`Promoted ${res.promoted}, repeating ${res.repeated}, graduated ${res.graduated} into ${res.target_year?.label || 'the new year'}.`);
      onDone && onDone(res);
    } catch (e) {
      showToast(e.message, 'error');
    } finally { setBusy(false); }
  }

  async function confirmAsIs() {
    setBusy(true);
    try {
      const res = await window.api.students.confirmClasses({ yearId: plan.target_year?.id });
      if (!res || !res.ok) throw new Error(res?.error || 'Could not record the classes');
      showToast(`Recorded ${res.recorded} pupils' present classes for ${plan.target_year?.label}.`);
      onDone && onDone(res);
    } catch (e) {
      showToast(e.message, 'error');
    } finally { setBusy(false); }
  }

  const fromLabel = plan?.from_year?.label;
  const toLabel = plan?.target_year?.label;

  return (
    <Modal title={toLabel ? `Promote students into ${toLabel}` : 'Promote students'} onClose={onClose} size="lg"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        {plan && plan.pending > 0 && (
          <button className="btn btn-outline" onClick={confirmAsIs} disabled={busy}
            title="Use this only if every pupil is ALREADY in their correct class for this year.">
            Classes are already correct
          </button>
        )}
        <button className="btn btn-primary" onClick={promote} disabled={busy || !plan || plan.pending === 0}>
          {busy ? <><span className="spinner" /> Working…</> : `Promote ${plan?.pending ?? ''} students`}
        </button>
      </>}>
      {error && <div className="mb-3" style={{ color: 'var(--danger)' }}>{error}</div>}
      {!plan && !error && <div className="text-muted">Preparing…</div>}
      {plan && (
        <>
          <p className="text-sm mb-3">
            {fromLabel
              ? <>Every active pupil not yet registered in <strong>{toLabel}</strong> moves up from the class they were in for <strong>{fromLabel}</strong>. </>
              : <>Every active pupil not yet registered in <strong>{toLabel}</strong> moves up one class. </>}
            {fromLabel && <><strong>{fromLabel}</strong> keeps its own class lists, so its terms and report cards stay exactly as they were.</>}
            {' '}A third-term <em>“Promoted To”</em> entered on a pupil's report overrides the class mapping.
          </p>
          {plan.pending === 0 ? (
            <div className="text-muted">Every active pupil is already registered in {toLabel}. Nothing to do.</div>
          ) : (
            <table className="table">
              <thead><tr><th>Class in {fromLabel || 'the previous year'}</th><th>Pupils</th><th>→ Class in {toLabel}</th></tr></thead>
              <tbody>
                {classes.filter(c => counts[c.id]).map(c => (
                  <tr key={c.id}>
                    <td style={{ fontWeight: 600 }}>{c.name}</td>
                    <td>{counts[c.id]}</td>
                    <td>
                      <select className="select" value={mapping[c.id] ?? ''}
                        onChange={e => setMapping({ ...mapping, [c.id]: e.target.value })}>
                        {classes.filter(nc => String(nc.id) !== String(c.id)).map(nc => (
                          <option key={nc.id} value={nc.id}>{nc.name}</option>
                        ))}
                        <option value="__stay__">Stay in {c.name} (repeat)</option>
                        <option value="__graduate__">Completed — mark Graduated</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {exceptions.length > 0 && (
            <div className="mt-3">
              <div className="text-sm mb-2" style={{ fontWeight: 600 }}>Decided by the pupil's own record</div>
              <table className="table">
                <tbody>
                  {exceptions.slice(0, 50).map(i => (
                    <tr key={i.student_id}>
                      <td>{i.name}</td>
                      <td>{className(i.from_class_id)} → {i.to_class_id ? className(i.to_class_id) : '—'}</td>
                      <td className="text-muted text-sm">{i.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="text-muted text-sm mt-3">
            Running this again later only moves pupils not yet registered in {toLabel}; nobody is promoted twice.
            A pupil's class can still be corrected one by one on their record.
          </div>
        </>
      )}
    </Modal>
  );
}

export default function PromotionBanner({ onChanged }) {
  const can = useStore(s => s.can);
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(false);

  async function load() {
    try {
      const s = await window.api.students.promotionStatus();
      setStatus(s && s.ok ? s : null);
    } catch (_) { setStatus(null); }
  }
  useEffect(() => { load(); }, []);

  if (!status || !status.pending) return null;
  const mayEdit = can('students', 'edit');

  return (
    <>
      <div className="card mb-3" role="alert" style={{ borderLeft: '4px solid var(--warning)', background: 'var(--warning-bg)' }}>
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, color: 'var(--warning)' }}>Students have not been promoted into {status.target_year?.label}</div>
            <div className="text-sm">
              {status.unregistered} active pupils are still in their {status.from_year?.label} classes, so the {status.target_year?.label} class
              lists show last year's pupils. Promote them before entering {status.target_year?.label} results.
              {' '}{status.from_year?.label} results and report cards are not affected.
            </div>
          </div>
          {mayEdit
            ? <button className="btn btn-primary" onClick={() => setOpen(true)}>Review &amp; promote</button>
            : <div className="text-sm text-muted">Ask an administrator to run the promotion.</div>}
        </div>
      </div>
      {open && (
        <PromoteYearModal
          onClose={() => setOpen(false)}
          onDone={() => { setOpen(false); load(); onChanged && onChanged(); }}
        />
      )}
    </>
  );
}
