// Nickland Edusoft — Students Status: where pupils move.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// Everything that changes WHERE a pupil is happens on this screen: up a class,
// down a class, across to another stream or any other class, off the roll
// (withdrawn, transferred, dismissed, suspended, graduated) and back on it.
// One pupil or forty at once — select, choose the move, check the list of
// who goes where, confirm.
//
// Every move goes through electron/ipc/_movement.js, which the Students Sheet
// and the pupil's form also use: the class register is dated, so the terms
// before the move keep the class the pupil was in (lists, rankings, report
// cards), and the pupil's history says what happened and why.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from '../../store/index.js';
import { fullName } from '../../lib/format.js';
import { STATUSES, needsReason, statusTone } from '../../lib/studentStatus.js';
import Modal from '../../components/Modal.jsx';
import StudentForm from './Form.jsx';
import Avatar from '../../components/Avatar.jsx';
import { PromoteYearModal } from '../../components/PromotionBanner.jsx';

const todayISO = () => new Date().toISOString().slice(0, 10);

// The moves, as the selection bar offers them.
const MOVES = {
  promote:   { label: 'Promote',       verb: 'Promote',        done: 'promoted',            needs: 'active' },
  demote:    { label: 'Demote',        verb: 'Demote',         done: 'demoted',             needs: 'active' },
  class:     { label: 'Change class',  verb: 'Move',           done: 'moved',               needs: 'active' },
  remove:    { label: 'Take off roll', verb: 'Take off roll',  done: 'taken off the roll',  needs: 'active' },
  reinstate: { label: 'Reinstate',     verb: 'Reinstate',      done: 'reinstated',          needs: 'off' },
};
const OFF_ROLL = STATUSES.filter(s => s.value !== 'Active');

export default function StudentsStatusTab() {
  const classes = useStore(s => s.classes);
  const showToast = useStore(s => s.showToast);
  const can = useStore(s => s.can);
  const canView = can('students', 'view');
  const canCreate = can('students', 'create');
  const canEdit = can('students', 'edit');
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [view, setView] = useState('pupils');              // 'pupils' | 'history'
  const [all, setAll] = useState(null);                    // every pupil for the status + search
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState(params.get('class') || '');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [selected, setSelected] = useState(() => new Set());
  const [move, setMove] = useState(null);                  // key of MOVES while the panel is open
  const [result, setResult] = useState(null);              // { text, tone }
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showPromote, setShowPromote] = useState(false);
  const lastClicked = useRef(null);

  const orderedClasses = useMemo(
    () => [...classes].sort((a, b) => (a.level_order || 0) - (b.level_order || 0) || String(a.name).localeCompare(String(b.name))),
    [classes],
  );

  const refresh = useCallback(async () => {
    const list = await window.api.students.list({
      status: statusFilter || undefined,
      search: search || undefined,
    });
    setAll(Array.isArray(list) ? list : []);
  }, [statusFilter, search]);
  useEffect(() => { refresh(); }, [refresh]);

  // Pupils per class for the current status and search: the class strip.
  const counts = useMemo(() => {
    const m = new Map();
    for (const s of all || []) m.set(String(s.current_class_id ?? ''), (m.get(String(s.current_class_id ?? '')) || 0) + 1);
    return m;
  }, [all]);
  const students = useMemo(
    () => (all || []).filter(s => !classFilter || String(s.current_class_id) === String(classFilter)),
    [all, classFilter],
  );

  // A selection never outlives the rows it named.
  useEffect(() => {
    setSelected(prev => {
      const visible = new Set(students.map(s => s.id));
      const next = new Set([...prev].filter(id => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [students]);

  useEffect(() => {
    if (!result) return undefined;
    const t = setTimeout(() => setResult(null), result.tone === 'error' ? 15000 : 6000);
    return () => clearTimeout(t);
  }, [result]);

  const selectedRows = students.filter(s => selected.has(s.id));
  const anyActive = selectedRows.some(s => (s.status || 'Active') === 'Active');
  const anyOff = selectedRows.some(s => (s.status || 'Active') !== 'Active');
  const allVisibleSelected = students.length > 0 && students.every(s => selected.has(s.id));
  const someVisibleSelected = students.some(s => selected.has(s.id));

  function toggle(id, shift) {
    setSelected(prev => {
      const next = new Set(prev);
      if (shift && lastClicked.current != null) {
        const ids = students.map(s => s.id);
        const a = ids.indexOf(lastClicked.current), b = ids.indexOf(id);
        if (a >= 0 && b >= 0) {
          const on = !prev.has(id);
          for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? next.add(x) : next.delete(x);
          return next;
        }
      }
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
    lastClicked.current = id;
  }
  function toggleAll() {
    setSelected(allVisibleSelected ? new Set() : new Set(students.map(s => s.id)));
  }
  function openMoveFor(student, key) {
    setSelected(new Set([student.id]));
    setMove(key);
  }

  async function handlePrintClassList() {
    if (!classFilter) return;
    const res = await window.api.reports.generateClassList(parseInt(classFilter, 10), {});
    if (res.ok) showToast('Class list PDF saved');
  }
  async function handleDownload() {
    const res = await window.api.app.showSaveDialog({
      title: 'Save students as Excel',
      defaultPath: `students_${Date.now()}.xlsx`,
      filters: [{ name: 'Excel', extensions: ['xlsx'] }],
    });
    if (res.canceled || !res.filePath) return;
    const out = await window.api.students.bulkDownload(
      { classId: classFilter || undefined, status: statusFilter || undefined },
      res.filePath,
    );
    if (out.ok) showToast(`Exported ${out.count} students`);
  }

  function onMoved(res, key) {
    setMove(null);
    setSelected(new Set());
    const n = res.moved || 0;
    const skipped = res.skipped ? ` ${res.skipped} left as they were.` : '';
    setResult({ tone: n ? 'success' : 'muted', text: `${n} pupil${n === 1 ? '' : 's'} ${MOVES[key].done}.${skipped}` });
    refresh();
  }

  const className = id => orderedClasses.find(c => String(c.id) === String(id))?.name || '—';
  const total = all ? all.length : 0;

  return (
    <div className="mv">
      <div className="page-header">
        <div>
          <h1 className="page-title">Students Status</h1>
          <div className="page-subtitle">
            Promote, demote, move between classes, or take pupils off the roll — one at a time or many at once.
          </div>
        </div>
        {/* Admitting, importing and moving pupils are school-office acts; a
            class teacher reads this screen. The main process refuses the
            writes regardless; these checks stop the app offering them. */}
        <div className="row gap-2">
          {canView && <button className="btn btn-outline" onClick={handleDownload}>Export</button>}
          {canCreate && <button className="btn btn-outline" onClick={() => setShowImport(true)}>Import</button>}
          {classFilter && canView && <button className="btn btn-outline" onClick={handlePrintClassList}>Class list</button>}
          {canEdit && <button className="btn btn-outline" onClick={() => setShowPromote(true)}
            title="Move every pupil into the new academic year">Year-end promotion</button>}
          {canCreate && <button className="btn btn-primary" onClick={() => setShowAdd(true)}>+ Add Student</button>}
        </div>
      </div>

      <div className="mv-views" role="tablist" aria-label="What to show">
        <button role="tab" aria-selected={view === 'pupils'} className={'mv-view' + (view === 'pupils' ? ' is-on' : '')} onClick={() => setView('pupils')}>Pupils</button>
        <button role="tab" aria-selected={view === 'history'} className={'mv-view' + (view === 'history' ? ' is-on' : '')} onClick={() => setView('history')}>Movement history</button>
      </div>

      {view === 'history' ? (
        <MovementHistory classes={orderedClasses} navigate={navigate} />
      ) : (
        <div className="card mv-card">
          <div className="mv-toolbar">
            <div className="search-wrap mv-search">
              <input className="search-input" placeholder="Search by name or Index No…" aria-label="Search pupils"
                value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <label className="mv-field">
              <span>Status</span>
              <select className="select" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setSelected(new Set()); }}>
                <option value="Active">On the roll (Active)</option>
                <option value="">Every status</option>
                {OFF_ROLL.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
            {result && (
              <div className={'mv-result mv-result-' + result.tone} role="status">
                <span className="mv-dot" aria-hidden="true" />{result.text}
              </div>
            )}
          </div>

          <div className="mv-classes" role="tablist" aria-label="Class">
            <button role="tab" aria-selected={!classFilter} className={'mv-class' + (!classFilter ? ' is-on' : '')}
              onClick={() => setClassFilter('')}>
              All classes <span className="mv-count">{total}</span>
            </button>
            {orderedClasses.map(c => {
              const n = counts.get(String(c.id)) || 0;
              const on = String(classFilter) === String(c.id);
              return (
                <button key={c.id} role="tab" aria-selected={on}
                  className={'mv-class' + (on ? ' is-on' : '') + (n === 0 ? ' is-empty' : '')}
                  onClick={() => setClassFilter(String(c.id))}>
                  {c.name} <span className="mv-count">{n}</span>
                </button>
              );
            })}
          </div>

          <div className="table-wrap">
            <table className="table mv-table">
              <thead>
                <tr>
                  {canEdit && (
                    <th className="mv-check">
                      <input type="checkbox" aria-label="Select every pupil shown"
                        checked={allVisibleSelected}
                        ref={el => { if (el) el.indeterminate = !allVisibleSelected && someVisibleSelected; }}
                        onChange={toggleAll} disabled={!students.length} />
                    </th>
                  )}
                  <th>Index No</th><th>Pupil</th><th>Class</th><th>Sex</th><th>Status</th>
                  {canEdit && <th className="mv-actions-h"><span className="sr-only">Move</span></th>}
                </tr>
              </thead>
              <tbody>
                {all === null && [0, 1, 2, 3, 4].map(i => (
                  <tr key={'sk' + i} className="mv-skeleton" aria-hidden="true">
                    {canEdit && <td />}<td><i /></td><td><i style={{ width: 180 }} /></td><td><i /></td><td><i style={{ width: 40 }} /></td><td><i /></td>{canEdit && <td />}
                  </tr>
                ))}
                {students.map(s => {
                  const on = selected.has(s.id);
                  const status = s.status || 'Active';
                  return (
                    <tr key={s.id} className={on ? 'is-selected' : ''}
                      onClick={canEdit ? (e => toggle(s.id, e.shiftKey)) : undefined}>
                      {canEdit && (
                        <td className="mv-check" onClick={e => e.stopPropagation()}>
                          <input type="checkbox" checked={on} aria-label={`Select ${fullName(s)}`}
                            onChange={e => toggle(s.id, e.nativeEvent.shiftKey)} />
                        </td>
                      )}
                      <td className="mv-index">{s.index_number || '—'}</td>
                      <td>
                        <button className="mv-name" onClick={e => { e.stopPropagation(); navigate(`/students/${s.id}`); }}
                          title="Open the pupil's record">
                          <Avatar person={s} /><span>{fullName(s)}</span>
                        </button>
                      </td>
                      <td>{s.class_name || '—'}</td>
                      <td className="td-muted">{s.gender || '—'}</td>
                      <td>
                        <span className={'badge ' + statusTone(status)}>{status}</span>
                        {status !== 'Active' && s.inactive_reason && (
                          <div className="mv-reason" title={s.inactive_reason}>{s.inactive_reason}</div>
                        )}
                      </td>
                      {canEdit && (
                        <td className="mv-actions" onClick={e => e.stopPropagation()}>
                          {status === 'Active'
                            ? <button className="btn btn-ghost btn-sm" onClick={() => openMoveFor(s, 'class')}>Move…</button>
                            : <button className="btn btn-ghost btn-sm" onClick={() => openMoveFor(s, 'reinstate')}>Reinstate…</button>}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {all !== null && students.length === 0 && (
                  <tr><td colSpan={canEdit ? 7 : 5}>
                    <div className="empty-state">
                      <h3>{classFilter ? `No ${statusFilter ? statusFilter.toLowerCase() + ' ' : ''}pupils in ${className(classFilter)}` : 'No pupils match'}</h3>
                      <p>{search ? 'Clear the search, or ' : ''}choose another class or status above.</p>
                    </div>
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>

          {canEdit && selected.size > 0 && (
            <div className="mv-bar" role="toolbar" aria-label="Move the selected pupils">
              <div className="mv-bar-count"><strong>{selected.size}</strong> selected</div>
              <div className="mv-bar-moves">
                {anyActive && <>
                  <button className="btn btn-outline btn-sm" onClick={() => setMove('promote')}>Promote</button>
                  <button className="btn btn-outline btn-sm" onClick={() => setMove('demote')}>Demote</button>
                  <button className="btn btn-outline btn-sm" onClick={() => setMove('class')}>Change class</button>
                  <button className="btn btn-outline btn-sm mv-danger" onClick={() => setMove('remove')}>Take off roll</button>
                </>}
                {anyOff && <button className="btn btn-outline btn-sm" onClick={() => setMove('reinstate')}>Reinstate</button>}
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
            </div>
          )}
        </div>
      )}

      {move && (
        <MovementPanel
          moveKey={move}
          students={selectedRows}
          classes={orderedClasses}
          onClose={() => setMove(null)}
          onDone={res => onMoved(res, move)}
        />
      )}

      {showAdd && (
        <Modal title="Add new student" onClose={() => setShowAdd(false)} size="lg">
          <StudentForm
            onSaved={(id) => { setShowAdd(false); refresh(); showToast('Student added'); navigate(`/students/${id}`); }}
            onCancel={() => setShowAdd(false)}
          />
        </Modal>
      )}
      {showImport && <BulkImportModal onClose={() => setShowImport(false)} onDone={() => { setShowImport(false); refresh(); }} />}
      {showPromote && <PromoteYearModal onClose={() => setShowPromote(false)} onDone={() => { setShowPromote(false); refresh(); }} />}
    </div>
  );
}

// ===== The move: choose, check who goes where, confirm =====
function MovementPanel({ moveKey, students, classes, onClose, onDone }) {
  const meta = MOVES[moveKey];
  const [toClassId, setToClassId] = useState('');
  const [status, setStatus] = useState(moveKey === 'remove' ? 'Withdrawn' : 'Active');
  const [newSchool, setNewSchool] = useState('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(todayISO());
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const firstField = useRef(null);

  useEffect(() => { firstField.current?.focus(); }, []);
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const ids = useMemo(() => students.map(s => s.id), [students]);
  const fullReason = () => {
    const r = reason.trim();
    if (moveKey === 'remove' && status === 'Transferred' && newSchool.trim()) {
      return `Transferred to ${newSchool.trim()}${r ? ` — ${r}` : ''}`;
    }
    return r;
  };
  const args = useMemo(() => {
    const base = { studentIds: ids, date, reason: fullReason() };
    if (moveKey === 'promote' || moveKey === 'demote') return { ...base, action: moveKey };
    if (moveKey === 'class') return { ...base, action: 'class', toClassId: toClassId ? Number(toClassId) : null };
    if (moveKey === 'remove') return { ...base, action: 'status', status };
    return { ...base, action: 'status', status: 'Active', toClassId: toClassId ? Number(toClassId) : undefined };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, date, moveKey, toClassId, status, reason, newSchool]);

  // The preview is the server's own answer, so what is shown is what happens.
  useEffect(() => {
    if (moveKey === 'class' && !args.toClassId) { setPlan(null); setError(''); return undefined; }
    let live = true;
    const t = setTimeout(async () => {
      const p = await window.api.students.movementPreview(args);
      if (!live) return;
      if (p && p.ok) { setPlan(p); setError(''); } else { setPlan(null); setError(p?.error || 'Could not prepare the move.'); }
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [args, moveKey]);

  const reasonNeeded = moveKey === 'remove' && needsReason(status);
  const reasonOk = !reasonNeeded || fullReason().length >= 3;
  const changing = plan ? plan.changing : 0;
  const canConfirm = !busy && plan && changing > 0 && reasonOk;
  const title = moveKey === 'remove' ? `Take ${students.length === 1 ? fullName(students[0]) : `${students.length} pupils`} off the roll`
    : `${meta.verb} ${students.length === 1 ? fullName(students[0]) : `${students.length} pupils`}`;

  async function confirm() {
    setBusy(true); setError('');
    try {
      const res = await window.api.students.move(args);
      if (!res || !res.ok) throw new Error(res?.error || 'Nothing was moved.');
      onDone(res);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <div className="mv-scrim" onClick={() => !busy && onClose()}>
      <aside className="mv-panel" role="dialog" aria-modal="true" aria-labelledby="mv-panel-title"
        onClick={e => e.stopPropagation()}>
        <header className="mv-panel-head">
          <h2 id="mv-panel-title">{title}</h2>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </header>

        <div className="mv-panel-body">
          {moveKey === 'promote' && <p className="mv-lede">Each pupil moves up one level from their own class. Pupils in the top class are left — take them off the roll as <b>Graduated</b>.</p>}
          {moveKey === 'demote' && <p className="mv-lede">Each pupil moves down one level from their own class.</p>}

          {(moveKey === 'class' || moveKey === 'reinstate') && (
            <div className="form-group">
              <label htmlFor="mv-to">{moveKey === 'class' ? 'Move to class' : 'Reinstate into class'}</label>
              <select id="mv-to" ref={firstField} value={toClassId} onChange={e => setToClassId(e.target.value)}>
                <option value="">{moveKey === 'class' ? 'Choose a class…' : 'Keep their present class'}</option>
                {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              {moveKey === 'class' && <div className="form-hint">Any class: another stream of the same level, a class above or a class below.</div>}
            </div>
          )}

          {moveKey === 'remove' && (
            <fieldset className="mv-statuses">
              <legend>Why are they leaving the roll?</legend>
              {OFF_ROLL.map((s, i) => (
                <label key={s.value} className={'mv-status' + (status === s.value ? ' is-on' : '')}>
                  <input type="radio" name="mv-status" value={s.value} checked={status === s.value}
                    ref={i === 0 ? firstField : undefined} onChange={() => setStatus(s.value)} />
                  <span className="mv-status-name">{s.label}</span>
                  <span className="mv-status-note">{s.note}</span>
                </label>
              ))}
            </fieldset>
          )}

          {moveKey === 'remove' && status === 'Transferred' && (
            <div className="form-group">
              <label htmlFor="mv-school">New school</label>
              <input id="mv-school" value={newSchool} onChange={e => setNewSchool(e.target.value)} placeholder="e.g. St Joseph's JHS, Sunyani" />
            </div>
          )}

          <div className="form-group">
            <label htmlFor="mv-reason">{reasonNeeded ? 'Reason (required)' : 'Note (optional)'}</label>
            <textarea id="mv-reason" rows={3} value={reason} onChange={e => setReason(e.target.value)}
              placeholder={moveKey === 'remove' ? 'Goes on each pupil’s record, so the next person does not have to ask.' : 'e.g. Moved to balance class sizes'} />
            {reasonNeeded && !reasonOk && <div className="form-hint">Say why — at least a few words.</div>}
          </div>

          <div className="form-group">
            <label htmlFor="mv-date">Takes effect from</label>
            <input id="mv-date" type="date" value={date} max="9999-12-31" onChange={e => setDate(e.target.value || todayISO())} />
            <div className="form-hint">Terms that ended before this date keep the pupil’s old class on their lists and report cards.</div>
          </div>

          <section className="mv-preview" aria-live="polite">
            <h3>
              {plan ? <>{changing} will {moveKey === 'remove' ? 'leave the roll' : moveKey === 'reinstate' ? 'return' : 'move'}{plan.skipped ? <span className="mv-skipcount"> · {plan.skipped} unchanged</span> : null}</>
                : moveKey === 'class' && !toClassId ? 'Choose a class to see who moves' : 'Checking…'}
            </h3>
            {plan && (
              <ul>
                {plan.items.map(it => (
                  <li key={it.student_id} className={it.change ? '' : 'is-skip'}>
                    <span className="mv-p-name">{it.name}</span>
                    {it.change ? (
                      <span className="mv-p-move">
                        {it.to_class_id !== it.from_class_id && <>{it.from_class || '—'} <span aria-hidden="true">→</span><span className="sr-only">to</span> <b>{it.to_class}</b></>}
                        {it.to_status !== it.from_status && <>{it.to_class_id !== it.from_class_id ? ' · ' : ''}{it.from_status} <span aria-hidden="true">→</span><span className="sr-only">to</span> <b>{it.to_status}</b></>}
                      </span>
                    ) : (
                      <span className="mv-p-skip">{it.skip_reason}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="mv-panel-foot">
          {error && <div className="mv-error" role="alert"><span className="mv-dot" aria-hidden="true" />{error}</div>}
          <div className="mv-panel-buttons">
            <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className={'btn ' + (moveKey === 'remove' ? 'btn-danger' : 'btn-primary')} onClick={confirm} disabled={!canConfirm}>
              {busy ? <><span className="spinner" /> Saving…</>
                : `${meta.verb === 'Take off roll' ? `Mark ${status}` : meta.verb} ${changing || ''} pupil${changing === 1 ? '' : 's'}`}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}

// ===== What moved, newest first =====
function MovementHistory({ classes, navigate }) {
  const [rows, setRows] = useState(null);
  const [search, setSearch] = useState('');
  const [classId, setClassId] = useState('');
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const r = await window.api.students.movementHistory({ search: search || undefined, classId: classId || undefined, limit: 500 });
      if (live) setRows(Array.isArray(r) ? r : []);
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [search, classId]);

  return (
    <div className="card mv-card">
      <div className="mv-toolbar">
        <div className="search-wrap mv-search">
          <input className="search-input" placeholder="Search pupil, Index No or move…" aria-label="Search the history"
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <label className="mv-field">
          <span>Class now</span>
          <select className="select" value={classId} onChange={e => setClassId(e.target.value)}>
            <option value="">All classes</option>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Date</th><th>Pupil</th><th>What happened</th><th>Reason / note</th><th>By</th></tr></thead>
          <tbody>
            {rows === null && <tr><td colSpan="5" className="td-muted">Loading…</td></tr>}
            {rows && rows.map(r => (
              <tr key={r.id}>
                <td className="mv-date">{r.date}</td>
                <td>
                  <button className="mv-name" onClick={() => navigate(`/students/${r.student_id}`)}>
                    <span>{r.surname}, {r.first_name}</span>
                  </button>
                  <div className="td-muted">{r.index_number || ''}{r.class_name ? ` · now ${r.class_name}` : ''}</div>
                </td>
                <td>{r.title}</td>
                <td className="mv-note">{r.description || '—'}</td>
                <td className="td-muted">{r.recorded_by_name || '—'}</td>
              </tr>
            ))}
            {rows && rows.length === 0 && (
              <tr><td colSpan="5">
                <div className="empty-state">
                  <h3>No movements yet</h3>
                  <p>Promotions, class changes and pupils leaving or returning to the roll appear here, with who did it and why.</p>
                </div>
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ===== Bulk Import (two-phase: preview → review & fix → commit) =====

// Best-effort client-side status so the review grid gives live feedback as the
// user edits. The server re-validates authoritatively on commit.
function computeRowStatus(row, allRows) {
  const d = row.data || {};
  const errs = [];
  if (!d.surname && !d.first_name) errs.push({ field: 'surname', message: 'Enter a surname or first name.' });
  if (row.action === 'create' && !d.current_class_id) errs.push({ field: 'current_class_id', message: 'Choose a class for this new student.' });
  const idx = (d.index_number || '').trim();
  if (idx) {
    const dupRow = allRows.find(r => r !== row && ((r.data.index_number || '').trim() === idx));
    if (dupRow) errs.push({ field: 'index_number', message: `Index "${idx}" is also on row ${dupRow.rowNumber}.` });
  }
  // Carry through any server warnings (e.g. "will update existing record").
  const warns = (row.issues || []).filter(i => i.level === 'warning').map(i => ({ field: i.field, message: i.message }));
  return { errs, warns, status: errs.length ? 'error' : (warns.length || !idx ? 'warning' : 'ok') };
}

function BulkImportModal({ onClose, onDone }) {
  const showToast = useStore(s => s.showToast);
  const classes = useStore(s => s.classes);
  const [step, setStep] = useState('pick');       // 'pick' | 'review'
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState(null);

  async function pickFile() {
    const res = await window.api.app.showOpenDialog({
      title: 'Select Excel file',
      filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return;
    setBusy(true);
    const out = await window.api.students.bulkPreview(res.filePaths[0]);
    setBusy(false);
    if (!out.ok) { showToast(out.error || 'Could not read that file', 'error'); return; }
    setRows(out.rows.map(r => ({ ...r, data: { ...r.data } })));
    setSummary(out.summary);
    setCommitResult(null);
    setStep('review');
  }

  function updateCell(rowIndex, field, value) {
    setRows(prev => {
      const next = [...prev];
      const row = { ...next[rowIndex], data: { ...next[rowIndex].data } };
      row.data[field] = value === '' ? null : value;
      if (field === 'current_class_id') {
        row.data.current_class_id = value ? parseInt(value, 10) : null;
        row.class_short = classes.find(c => c.id === row.data.current_class_id)?.short_code || '';
      }
      next[rowIndex] = row;
      return next;
    });
  }

  async function commit() {
    setCommitting(true);
    const payload = rows.map(r => ({ rowNumber: r.rowNumber, classRaw: r.classRaw, data: r.data }));
    const res = await window.api.students.bulkCommit(payload);
    setCommitting(false);
    setCommitResult(res);

    if (res.failed && res.failed.length > 0) {
      // Keep ONLY the rows that still failed, so the user can fix & retry the
      // rest without re-importing the ones that already saved.
      const failedRows = res.failed.map(f => ({
        rowNumber: f.rowNumber,
        data: { ...f.data },
        classRaw: f.classRaw,
        class_short: classes.find(c => c.id === f.data.current_class_id)?.short_code || '',
        action: f.data.index_number ? 'create' : 'create',
        existingId: null,
        issues: (f.reasons || []).map(m => ({ level: 'error', field: '', message: m })),
        status: 'error',
      }));
      setRows(failedRows);
      showToast(`${res.created + res.updated} saved · ${res.failed.length} still need fixing`, 'error');
    } else {
      showToast(`Import complete — ${res.created} added, ${res.updated} updated`);
    }
  }

  const errorCount = rows.filter(r => computeRowStatus(r, rows).status === 'error').length;
  const allDone = commitResult && (!commitResult.failed || commitResult.failed.length === 0);

  // ── Step 1: pick a file ──
  if (step === 'pick') {
    return (
      <Modal title="Bulk import students" onClose={onClose} size="md">
        <p className="text-muted text-sm mb-4">
          Upload an Excel file. Recognised columns: <code>INDEX NUMBER, CLASS, SURNAME, FIRST NAME, OTHER NAMES,
          GENDER, DATE OF BIRTH, DENOMINATION, PLACE OF BIRTH, PLACE OF RESIDENCE, FATHER'S NAME, FATHER'S CONTACT,
          MOTHER'S NAME, MOTHER'S CONTACT, GUARDIAN'S NAME, GUARDIAN'S CONTACT, STREET ADDRESS, HOUSE NO,
          DIGITAL ADDRESS, NHIS NO</code>.
        </p>
        <div className="card mb-4" style={{ background: 'var(--surface-2)', fontSize: 12, lineHeight: 1.6 }}>
          <div className="bold" style={{ marginBottom: 4 }}>How this works</div>
          • Index numbers on your sheet are kept <b>exactly as-is</b> — the system never changes them.<br />
          • Rows without an index number get one auto-assigned (you can type your own instead).<br />
          • You'll review every row and fix any flagged problems <b>before</b> anything is saved — no student is dropped.
        </div>
        <button className="btn btn-primary" onClick={pickFile} disabled={busy}>
          {busy ? <><span className="spinner" /> Reading file…</> : '📂 Select Excel file'}
        </button>
      </Modal>
    );
  }

  // ── Step 2: review & fix ──
  const inputStyle = { width: '100%', border: '1px solid var(--border)', borderRadius: 4, padding: '3px 5px', fontSize: 11, background: 'var(--surface)' };
  return (
    <Modal
      title="Review import"
      onClose={onClose}
      size="lg"
      footer={
        allDone ? (
          <button className="btn btn-primary" onClick={onDone}>Done</button>
        ) : (
          <div className="row" style={{ justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
            <span className="text-sm" style={{ color: errorCount ? 'var(--danger, #c0392b)' : 'var(--muted)' }}>
              {errorCount > 0
                ? `${errorCount} row${errorCount === 1 ? '' : 's'} still need fixing`
                : `${rows.length} row${rows.length === 1 ? '' : 's'} ready to import`}
            </span>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-ghost" onClick={() => setStep('pick')} disabled={committing}>← Choose another file</button>
              <button className="btn btn-primary" onClick={commit} disabled={committing || rows.length === 0}>
                {committing ? <><span className="spinner" /> Importing…</> : `Import ${rows.length} student${rows.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )
      }
    >
      {commitResult && (
        <div className="card mb-3" style={{ background: 'var(--surface-2)' }}>
          <div className="bold">{commitResult.created} added · {commitResult.updated} updated
            {commitResult.failed && commitResult.failed.length > 0 && ` · ${commitResult.failed.length} still need fixing`}</div>
          {allDone && <div className="text-sm text-muted">All rows imported successfully.</div>}
        </div>
      )}

      {!allDone && (
        <>
          <p className="text-sm text-muted" style={{ marginTop: 0 }}>
            Fix any highlighted cells, then import. Rows highlighted red must be corrected;
            amber rows are fine to import (e.g. an index number will be auto-assigned).
          </p>
          <div style={{ overflowX: 'auto', maxHeight: '55vh', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11 }}>
              <thead>
                <tr style={{ position: 'sticky', top: 0, background: 'var(--surface-2)', zIndex: 1 }}>
                  {['Row', 'Index No.', 'Surname', 'First Name', 'Other Names', 'Class', 'Sex', 'Date of Birth', 'Denomination', 'Action', 'Notes'].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => {
                  const st = computeRowStatus(row, rows);
                  const bg = st.status === 'error' ? 'rgba(192,57,43,0.08)' : (st.status === 'warning' ? 'rgba(243,156,18,0.08)' : 'transparent');
                  const cellErr = (field) => st.errs.some(e => e.field === field);
                  const d = row.data;
                  return (
                    <tr key={i} style={{ background: bg, borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '4px 8px', color: 'var(--muted)' }}>{row.rowNumber}</td>
                      <td style={{ padding: '4px 6px', minWidth: 120 }}>
                        <input style={{ ...inputStyle, fontFamily: 'monospace', borderColor: cellErr('index_number') ? 'var(--danger, #c0392b)' : undefined }}
                          value={d.index_number || ''} placeholder="auto"
                          onChange={e => updateCell(i, 'index_number', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 110 }}>
                        <input style={{ ...inputStyle, borderColor: cellErr('surname') ? 'var(--danger, #c0392b)' : undefined }}
                          value={d.surname || ''} onChange={e => updateCell(i, 'surname', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 110 }}>
                        <input style={inputStyle} value={d.first_name || ''} onChange={e => updateCell(i, 'first_name', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 110 }}>
                        <input style={inputStyle} value={d.other_names || ''} onChange={e => updateCell(i, 'other_names', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 90 }}>
                        <select style={{ ...inputStyle, borderColor: cellErr('current_class_id') ? 'var(--danger, #c0392b)' : undefined }}
                          value={d.current_class_id || ''} onChange={e => updateCell(i, 'current_class_id', e.target.value)}>
                          <option value="">{row.classRaw ? `? ${row.classRaw}` : '—'}</option>
                          {classes.map(c => <option key={c.id} value={c.id}>{c.short_code || c.name}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 74 }}>
                        <select style={inputStyle} value={d.gender || ''} onChange={e => updateCell(i, 'gender', e.target.value)}>
                          <option value="">—</option>
                          <option>Male</option>
                          <option>Female</option>
                        </select>
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 130 }}>
                        <input type="date" style={inputStyle} value={d.date_of_birth || ''} onChange={e => updateCell(i, 'date_of_birth', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 6px', minWidth: 110 }}>
                        <input style={inputStyle} value={d.denomination || ''} onChange={e => updateCell(i, 'denomination', e.target.value)} />
                      </td>
                      <td style={{ padding: '4px 8px', whiteSpace: 'nowrap' }}>
                        <span className="badge badge-muted">{row.action === 'update' ? 'Update' : 'New'}</span>
                      </td>
                      <td style={{ padding: '4px 8px', minWidth: 180, color: 'var(--muted)', fontSize: 10.5 }}>
                        {[...st.errs, ...st.warns].map((m, k) => (
                          <div key={k} style={{ color: st.errs.includes(m) ? 'var(--danger, #c0392b)' : 'var(--muted)' }}>{m.message}</div>
                        ))}
                        {row.action === 'update' && row.existingName && <div>↻ Updates: {row.existingName}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

