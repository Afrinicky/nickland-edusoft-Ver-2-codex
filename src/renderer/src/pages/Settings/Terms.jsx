// Settings → Terms: the academic calendar.
//
// Each academic year holds its periods — three terms, or two semesters — and
// every period sits inside its year. A new year gets its periods at once,
// spread across its dates; the school then adjusts any of them, adds or
// removes one, or moves the year between terms and semesters. The rules
// (inside the year, no overlaps, nothing removed that holds work) live in
// electron/ipc/_calendar.js; this screen shows them before they are hit.
import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../store/index.js';
import Modal from '../../components/Modal.jsx';
import { announceCalendarChange } from '../../lib/calendarEvents.js';

// ── dates, without the time zone wandering in ──
const MS_DAY = 86400000;
const toMs = iso => Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z');
function fmt(iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '—';
  const ms = toMs(iso);
  return isNaN(ms) ? String(iso) : new Date(ms).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
}
const fmtShort = iso => fmt(iso, { day: 'numeric', month: 'short' });
function weeks(a, b) {
  if (!a || !b) return null;
  return Math.round(((toMs(b) - toMs(a)) / MS_DAY + 1) / 7);
}
const todayIso = () => new Date().toISOString().slice(0, 10);
const NOUN = { term: 'term', semester: 'semester' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// The next year's name from the latest one ("2026/2027" → "2027/2028").
function suggestNextYear(years) {
  const latest = years[0];
  const m = latest && String(latest.label).match(/(\d{4})\D+(\d{4})/);
  if (m) return { label: `${+m[1] + 1}/${+m[2] + 1}`, start: shiftYear(latest.start_date), end: shiftYear(latest.end_date) };
  const y = new Date().getUTCFullYear();
  return { label: `${y}/${y + 1}`, start: `${y}-09-01`, end: `${y + 1}-07-31` };
}
function shiftYear(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${+y + 1}-${m}-${d}`;
}

export default function Terms() {
  const showToast = useStore(s => s.showToast);
  const loadClassesAndTerms = useStore(s => s.loadClassesAndTerms);
  const [cal, setCal] = useState(null);
  const [session, setSession] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [dialog, setDialog] = useState(null); // { kind, ... }

  async function refresh() {
    try {
      const c = await window.api.settings.academicCalendar();
      setCal(c);
      setLoadError('');
    } catch (e) {
      setLoadError(e?.message || 'The academic calendar could not be loaded.');
    }
    try { setSession(await window.api.session.status()); } catch (_) {}
  }
  useEffect(() => { refresh(); }, []);

  // After any change: this screen, the cached terms every other screen
  // reads, and the top bar's In Session / On Vacation chip.
  async function changed(message) {
    await refresh();
    try { await loadClassesAndTerms(); } catch (_) {}
    announceCalendarChange();
    if (message) showToast(message);
  }

  async function saveSession(patch) {
    await window.api.session.setMode(patch);
    await changed('Session settings updated');
  }

  async function setCurrent(term) {
    const res = await window.api.settings.setCurrentTerm(term.id);
    if (res && res.ok === false) return showToast(res.error || 'Could not change the current term', 'error');
    const moved = res?.enrolment;
    await changed(moved && (moved.promoted || moved.restored)
      ? `${term.label} ${term.year_label} is now current — pupils moved with the year`
      : `${term.label} ${term.year_label} is now current`);
  }

  async function addPeriod(year) {
    const res = await window.api.settings.addTerm(year.id);
    if (!res?.ok) return showToast(res?.error || 'Could not add a period', 'error');
    await changed(`Added a ${NOUN[year.system]} to ${year.label} — check its dates`);
  }

  async function respace(year) {
    const res = await window.api.settings.respaceTerms(year.id);
    if (!res?.ok) return showToast(res?.error || 'Could not spread the dates', 'error');
    await changed(`${year.label}'s ${year.system}s spread evenly across the year`);
  }

  const years = cal?.years || [];
  const currentYear = years.find(y => Number(y.is_current));

  return (
    <div className="cal">
      <SessionPanel session={session} onSave={saveSession} />

      <div className="cal-head">
        <div>
          <h2 className="cal-title">Academic years</h2>
          <p className="cal-sub">
            Each year holds its terms or semesters, and every one of them sits inside the year's dates.
            Attendance, fees, the canteen, payroll and report cards all go by these dates.
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setDialog({ kind: 'new-year' })}>+ New academic year</button>
      </div>

      {loadError && (
        <div className="cal-alert cal-alert-danger" role="alert">
          {loadError} <button className="btn btn-ghost btn-sm" onClick={refresh}>Try again</button>
        </div>
      )}

      {!cal && !loadError && (
        <div className="cal-year cal-skeleton" aria-busy="true">
          <div className="sk sk-line" style={{ width: 180 }} />
          <div className="sk sk-bar" />
          <div className="sk sk-line" /><div className="sk sk-line" /><div className="sk sk-line" />
        </div>
      )}

      {cal && years.length === 0 && (
        <div className="cal-empty">
          <h3>No academic years yet</h3>
          <p>Add the year the school is in now. Its three terms (or two semesters) are laid out for you across its dates, and you can adjust them.</p>
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'new-year' })}>+ New academic year</button>
        </div>
      )}

      {years.map(y => (
        <YearBlock key={y.id} year={y}
          today={session?.today || todayIso()}
          onEditYear={() => setDialog({ kind: 'edit-year', year: y })}
          onMakeCurrent={() => {
            const pick = y.periods.find(p => p.start_date <= todayIso() && todayIso() <= p.end_date)
              || y.periods.find(p => p.start_date > todayIso()) || y.periods[0];
            if (pick) setDialog({ kind: 'confirm-current', term: pick, year: y, fromYear: currentYear });
          }}
          onSystem={sys => setDialog({ kind: 'system', year: y, to: sys })}
          onAdd={() => addPeriod(y)}
          onLayout={async () => {
            const res = await window.api.settings.setYearSystem({ yearId: y.id, system: y.system, reshape: true });
            if (!res?.ok) return showToast(res?.error || 'Could not lay out the year', 'error');
            await changed(`${y.label} laid out with ${y.system === 'semester' ? '2 semesters' : '3 terms'}`);
          }}
          onRespace={() => setDialog({ kind: 'respace', year: y })}
          onEditPeriod={p => setDialog({ kind: 'edit-period', year: y, period: p })}
          onRemovePeriod={p => setDialog({ kind: 'remove-period', year: y, period: p })}
          onSetCurrent={p => {
            if (currentYear && Number(currentYear.id) !== Number(y.id)) setDialog({ kind: 'confirm-current', term: p, year: y, fromYear: currentYear });
            else setCurrent(p);
          }}
        />
      ))}

      {dialog?.kind === 'new-year' && (
        <NewYearDialog years={years} defaultSystem={cal?.default_system || 'term'}
          onClose={() => setDialog(null)}
          onDone={async (msg) => { setDialog(null); await changed(msg); }} />
      )}
      {dialog?.kind === 'edit-year' && (
        <EditYearDialog year={dialog.year}
          onClose={() => setDialog(null)}
          onDone={async (msg) => { setDialog(null); await changed(msg); }} />
      )}
      {dialog?.kind === 'edit-period' && (
        <PeriodDialog year={dialog.year} period={dialog.period}
          onClose={() => setDialog(null)}
          onDone={async (msg) => { setDialog(null); await changed(msg); }} />
      )}
      {dialog?.kind === 'remove-period' && (
        <RemovePeriodDialog year={dialog.year} period={dialog.period}
          onClose={() => setDialog(null)}
          onDone={async (msg) => { setDialog(null); await changed(msg); }} />
      )}
      {dialog?.kind === 'system' && (
        <SystemDialog year={dialog.year} to={dialog.to}
          onClose={() => setDialog(null)}
          onDone={async (msg) => { setDialog(null); await changed(msg); }} />
      )}
      {dialog?.kind === 'respace' && (
        <ConfirmDialog title={`Spread ${dialog.year.label}'s ${dialog.year.system}s evenly?`}
          confirm="Spread the dates"
          onClose={() => setDialog(null)}
          onConfirm={async () => { const y = dialog.year; setDialog(null); await respace(y); }}>
          <p>Every {NOUN[dialog.year.system]} in {dialog.year.label} gets new dates: equal lengths across {fmt(dialog.year.start_date)} – {fmt(dialog.year.end_date)}, with a short break between them.</p>
          <p className="cal-muted">Dates you set by hand, including vacation dates, are replaced. Names you gave them are kept.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'confirm-current' && (
        <ConfirmDialog title={`Make ${dialog.term.label} ${dialog.year.label} current?`}
          confirm={`Make ${dialog.term.label} current`}
          onClose={() => setDialog(null)}
          onConfirm={async () => { const t = { ...dialog.term, year_label: dialog.year.label }; setDialog(null); await setCurrent(t); }}>
          <p>The whole system moves to {dialog.term.label} of {dialog.year.label}: fees, attendance, the canteen, scores and report cards default to it.</p>
          {dialog.fromYear && Number(dialog.fromYear.id) !== Number(dialog.year.id) && (
            <p className="cal-muted">
              This changes the academic year from {dialog.fromYear.label}. Pupils move with it — into the next class going forward,
              or back to the class they were recorded in going back.
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

// ── Where the school is today ─────────────────────────
function SessionPanel({ session, onSave }) {
  if (!session?.ok) return null;
  const inSession = session.status === 'in_session';
  const manual = session.source === 'manual';
  const contradicts = manual && session.calendar_status && session.calendar_status !== session.status;
  let sentence;
  if (session.calendar_status === 'in_session' && session.term) {
    sentence = <>Today, {fmt(session.today)}, falls in <strong>{session.term.label} {session.term.year_label}</strong>
      {session.days_to_vacation != null && session.days_to_vacation >= 0 && <> — {plural(session.days_to_vacation, 'day')} to vacation</>}.</>;
  } else if (session.next_term) {
    sentence = <>Today, {fmt(session.today)}, is between periods. {session.next_term.label} starts {fmt(session.next_term.start_date)}
      {session.days_to_reopen != null && session.days_to_reopen >= 0 && <> ({plural(session.days_to_reopen, 'day')} away)</>}.</>;
  } else if (session.term) {
    sentence = <>Today, {fmt(session.today)}, is after {session.term.label} {session.term.year_label} ended ({fmt(session.term.end_date)}), and no later period has been entered.</>;
  } else {
    sentence = <>No term covers today, {fmt(session.today)}. Add the year and its terms below.</>;
  }

  return (
    <section className="cal-session" aria-label="School session">
      <div className="cal-session-main">
        <span className={'cal-chip ' + (inSession ? 'is-on' : 'is-off')}>
          <span className="cal-chip-dot" aria-hidden="true" />
          {inSession ? 'School in session' : 'On vacation'}{manual ? ' · set by hand' : ''}
        </span>
        <p className="cal-session-text">{sentence}</p>
      </div>
      {contradicts && (
        <div className="cal-alert cal-alert-warning" role="status">
          <span>
            The status is set by hand to <strong>{inSession ? 'in session' : 'on vacation'}</strong>, but the term dates say
            school is <strong>{session.calendar_status === 'in_session' ? 'in session' : 'on vacation'}</strong>.
          </span>
          <button className="btn btn-sm btn-primary" onClick={() => onSave({ mode: 'auto' })}>Follow the term dates</button>
        </div>
      )}
      <div className="cal-session-opts">
        <label className="cal-opt">
          <span>Status</span>
          <select className="select" value={session.mode || 'auto'} onChange={e => onSave({ mode: e.target.value })}>
            <option value="auto">From the term dates (recommended)</option>
            <option value="in_session">Always in session</option>
            <option value="vacation">Always on vacation</option>
          </select>
        </label>
        <label className="cal-opt">
          <span>When a new term starts</span>
          <select className="select" value={session.auto_migrate || 'prompt'} onChange={e => onSave({ autoMigrate: e.target.value })}>
            <option value="prompt">Ask me to move the system into it</option>
            <option value="auto">Move the system automatically</option>
            <option value="off">Do nothing</option>
          </select>
        </label>
        <label className="cal-opt">
          <span>Today's date from</span>
          <select className="select" value={session.use_network_time === false ? 'system' : 'network'}
            onChange={e => onSave({ useNetworkTime: e.target.value === 'network' })}>
            <option value="network">The internet (recommended)</option>
            <option value="system">This computer's clock</option>
          </select>
        </label>
      </div>
      {session.transition_pending && (
        <div className="cal-alert cal-alert-info" role="status">
          The calendar shows <strong>{session.term?.label}</strong> has begun, but the system is still on the earlier term.
          Use <strong>Make current</strong> on it below, or the button in the top bar.
        </div>
      )}
    </section>
  );
}

// ── One academic year ─────────────────────────────────
function YearBlock({ year, today, onEditYear, onMakeCurrent, onSystem, onAdd, onLayout, onRespace, onEditPeriod, onRemovePeriod, onSetCurrent }) {
  const isCurrent = !!Number(year.is_current);
  const noun = NOUN[year.system];
  const span = weeks(year.start_date, year.end_date);
  return (
    <section className={'cal-year' + (isCurrent ? ' is-current' : '')} aria-labelledby={`year-${year.id}`}>
      <header className="cal-year-head">
        <div className="cal-year-id">
          <h3 id={`year-${year.id}`}>{year.label}</h3>
          {isCurrent && <span className="badge badge-success">Current year</span>}
          <span className="cal-year-dates">
            {fmt(year.start_date)} – {fmt(year.end_date)}{span ? ` · ${span} weeks` : ''}
          </span>
        </div>
        <div className="cal-year-actions">
          <div className="cal-seg" role="group" aria-label={`${year.label} runs on`}>
            {['term', 'semester'].map(s => (
              <button key={s} type="button" aria-pressed={year.system === s}
                className={year.system === s ? 'is-on' : ''}
                onClick={() => year.system !== s && onSystem(s)}>
                {s === 'term' ? 'Terms' : 'Semesters'}
              </button>
            ))}
          </div>
          {!isCurrent && year.periods.length > 0 && (
            <button className="btn btn-outline btn-sm" onClick={onMakeCurrent}>Make current</button>
          )}
          <button className="btn btn-outline btn-sm" onClick={onEditYear}>Edit year</button>
        </div>
      </header>

      <Timeline year={year} today={today} />

      {year.problems.length > 0 && (
        <div className="cal-alert cal-alert-warning" role="status">
          <div>
            <strong>Check these dates.</strong>
            <ul>{year.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          </div>
        </div>
      )}

      {(year.notes || []).length > 0 && (
        <div className="cal-alert cal-alert-info" role="status">
          <div>{year.notes.map((n, i) => <p key={i} className="cal-note">{n}</p>)}</div>
        </div>
      )}

      {year.periods.length === 0 ? (
        <div className="cal-year-empty">
          {year.label} has no {noun}s yet.
          <button className="btn btn-primary btn-sm" onClick={onLayout}>Lay out {year.system === 'semester' ? '2 semesters' : '3 terms'}</button>
        </div>
      ) : (
        <table className="table cal-table">
          <thead>
            <tr>
              <th style={{ width: 44 }}>No.</th>
              <th>{year.system === 'semester' ? 'Semester' : 'Term'}</th>
              <th>Dates</th>
              <th>Length</th>
              <th>Vacates · Reopens</th>
              <th style={{ width: 120 }}><span className="sr-only">Status</span></th>
              <th style={{ width: 150 }}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {year.periods.map(p => {
              const current = !!Number(p.is_current);
              const live = p.start_date && p.end_date && p.start_date <= today && today <= p.end_date;
              const lockReason = current
                ? 'This is the current period. Make another one current first.'
                : p.in_use ? `Already holds ${p.in_use} record${p.in_use === 1 ? '' : 's'} (scores, bills, attendance…), so it cannot be removed.` : '';
              return (
                <tr key={p.id} className={current ? 'is-current' : ''}>
                  <td className="cal-num">{p.term_number}</td>
                  <td>
                    <span className="cal-period-name">{p.label}</span>
                    {live && <span className="cal-today">today</span>}
                  </td>
                  <td className="cal-nowrap">{fmt(p.start_date)} – {fmt(p.end_date)}</td>
                  <td className="cal-muted cal-nowrap">{weeks(p.start_date, p.end_date) != null ? `${weeks(p.start_date, p.end_date)} wks` : '—'}</td>
                  <td className="cal-muted cal-nowrap">{fmtShort(p.vacation_date || p.end_date)} · {p.reopening_date ? fmtShort(p.reopening_date) : '—'}</td>
                  <td>
                    {current
                      ? <span className="badge badge-success">Current</span>
                      : <button className="btn btn-ghost btn-sm cal-link" onClick={() => onSetCurrent(p)}>Make current</button>}
                  </td>
                  <td className="cal-row-actions">
                    <button className="btn btn-outline btn-sm" onClick={() => onEditPeriod(p)}>Edit</button>
                    <button className="btn btn-ghost btn-sm cal-remove" disabled={!!lockReason}
                      title={lockReason || `Remove ${p.label}`} aria-label={`Remove ${p.label}`}
                      onClick={() => onRemovePeriod(p)}>Remove</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {year.periods.length > 0 && (
        <footer className="cal-year-foot">
          <button className="btn btn-ghost btn-sm" onClick={onAdd} disabled={year.periods.length >= 6}>+ Add a {noun}</button>
          <button className="btn btn-ghost btn-sm" onClick={onRespace}>Spread dates evenly</button>
        </footer>
      )}
    </section>
  );
}

// The year drawn to scale: each period a block where it falls, the breaks
// between them left open, and today marked when it is inside the year.
function Timeline({ year, today }) {
  const start = toMs(year.start_date), end = toMs(year.end_date);
  if (!year.start_date || !year.end_date || !(end > start)) return null;
  const total = end - start + MS_DAY;
  const pos = iso => Math.max(0, Math.min(100, ((toMs(iso) - start) / total) * 100));
  const todayIn = today >= year.start_date && today <= year.end_date;
  return (
    <div className="cal-line" aria-hidden="true">
      <div className="cal-line-track">
        {year.periods.filter(p => p.start_date && p.end_date).map(p => {
          const left = pos(p.start_date);
          const width = Math.max(1.5, pos(p.end_date) + (MS_DAY / total) * 100 - left);
          return (
            <div key={p.id} className={'cal-line-seg' + (Number(p.is_current) ? ' is-current' : '')}
              style={{ left: left + '%', width: width + '%' }} title={`${p.label}: ${fmt(p.start_date)} – ${fmt(p.end_date)}`}>
              <span>{p.label}</span>
            </div>
          );
        })}
        {todayIn && <div className="cal-line-today" style={{ left: pos(today) + '%' }}><span>Today</span></div>}
      </div>
      <div className="cal-line-ends"><span>{fmtShort(year.start_date)}</span><span>{fmtShort(year.end_date)}</span></div>
    </div>
  );
}

// ── Dialogs ───────────────────────────────────────────
function Field({ label, hint, children }) {
  return (
    <label className="cal-field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="form-hint">{hint}</span>}
    </label>
  );
}
function DialogError({ error }) {
  return error ? <div className="cal-alert cal-alert-danger" role="alert">{error}</div> : null;
}

function NewYearDialog({ years, defaultSystem, onClose, onDone }) {
  const s = useMemo(() => suggestNextYear(years), [years]);
  const [label, setLabel] = useState(s.label);
  const [start, setStart] = useState(s.start);
  const [end, setEnd] = useState(s.end);
  const [system, setSystem] = useState(defaultSystem);
  const [makeCurrent, setMakeCurrent] = useState(years.length === 0);
  const [periods, setPeriods] = useState([]);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Lay the periods out again whenever the year or the system changes —
  // unless the school has already adjusted them by hand.
  useEffect(() => {
    if (touched) return;
    let gone = false;
    (async () => {
      if (!start || !end) { setPeriods([]); return; }
      const res = await window.api.settings.planPeriods({ start_date: start, end_date: end, period_system: system });
      if (!gone) setPeriods(res?.ok ? res.periods : []);
    })();
    return () => { gone = true; };
  }, [start, end, system, touched]);

  function editPeriod(i, patch) {
    setTouched(true);
    setPeriods(ps => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }

  async function save() {
    setBusy(true); setError('');
    const res = await window.api.settings.saveAcademicYear({
      label, start_date: start, end_date: end, period_system: system,
      periods, is_current: makeCurrent ? 1 : 0,
    });
    setBusy(false);
    if (!res?.ok) return setError(res?.error || 'The year could not be saved.');
    onDone(`${label} added with ${plural(res.created || periods.length, NOUN[system])}`);
  }

  return (
    <Modal title="New academic year" onClose={onClose} size="lg"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !label || !start || !end} onClick={save}>
          {busy ? 'Saving…' : `Add ${label || 'year'}`}
        </button>
      </>}>
      <div className="cal-form-grid">
        <Field label="Name"><input className="input" value={label} onChange={e => setLabel(e.target.value)} placeholder="2027/2028" /></Field>
        <Field label="Starts"><input className="input" type="date" value={start} onChange={e => { setStart(e.target.value); setTouched(false); }} /></Field>
        <Field label="Ends"><input className="input" type="date" value={end} onChange={e => { setEnd(e.target.value); setTouched(false); }} /></Field>
      </div>
      <fieldset className="cal-choice">
        <legend className="label">The year runs on</legend>
        {[['term', '3 terms', 'The usual Ghanaian year'], ['semester', '2 semesters', 'Two halves']].map(([v, t, d]) => (
          <label key={v} className={'cal-choice-opt' + (system === v ? ' is-on' : '')}>
            <input type="radio" name="system" value={v} checked={system === v} onChange={() => { setSystem(v); setTouched(false); }} />
            <span><strong>{t}</strong><small>{d}</small></span>
          </label>
        ))}
      </fieldset>

      <div className="cal-preview">
        <div className="cal-preview-head">
          <strong>{periods.length ? `${plural(periods.length, NOUN[system])} inside ${label || 'the year'}` : 'Periods'}</strong>
          {touched && <button className="btn btn-ghost btn-sm" onClick={() => setTouched(false)}>Reset to even spacing</button>}
        </div>
        {periods.length === 0
          ? <p className="cal-muted">Enter the year's start and end dates to lay out its {NOUN[system]}s.</p>
          : (
            <table className="table cal-preview-table">
              <thead><tr><th>Name</th><th>Starts</th><th>Ends</th><th>Length</th></tr></thead>
              <tbody>
                {periods.map((p, i) => (
                  <tr key={i}>
                    <td><input className="input input-sm" value={p.label} onChange={e => editPeriod(i, { label: e.target.value })} aria-label={`Name of period ${i + 1}`} /></td>
                    <td><input className="input input-sm" type="date" min={start} max={end} value={p.start_date || ''} onChange={e => editPeriod(i, { start_date: e.target.value })} aria-label={`${p.label} starts`} /></td>
                    <td><input className="input input-sm" type="date" min={start} max={end} value={p.end_date || ''} onChange={e => editPeriod(i, { end_date: e.target.value, vacation_date: e.target.value })} aria-label={`${p.label} ends`} /></td>
                    <td className="cal-muted">{weeks(p.start_date, p.end_date) ?? '—'} wks</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        <p className="form-hint">Adjust any date now or later. Each {NOUN[system]} must stay inside the year and not overlap another.</p>
      </div>

      <label className="row gap-2 cal-check">
        <input type="checkbox" checked={makeCurrent} onChange={e => setMakeCurrent(e.target.checked)} />
        <span>Make this the current academic year (the {NOUN[system]} that covers today becomes current)</span>
      </label>
      <DialogError error={error} />
    </Modal>
  );
}

function EditYearDialog({ year, onClose, onDone }) {
  const [form, setForm] = useState({ label: year.label, start_date: year.start_date || '', end_date: year.end_date || '' });
  const [error, setError] = useState('');
  const [needsFit, setNeedsFit] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save(fit = false) {
    setBusy(true); setError('');
    const res = await window.api.settings.saveAcademicYear({ id: year.id, ...form, fit });
    setBusy(false);
    if (!res?.ok) { setNeedsFit(!!res?.needs_fit); return setError(res?.error || 'The year could not be saved.'); }
    onDone(res.respaced ? `${form.label} saved — its ${year.system}s were spread across the new dates` : `${form.label} saved`);
  }
  return (
    <Modal title={`Edit ${year.label}`} onClose={onClose} size="sm"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        {needsFit && <button className="btn btn-outline" disabled={busy} onClick={() => save(true)}>Spread the {year.system}s across them</button>}
        <button className="btn btn-primary" disabled={busy} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save'}</button>
      </>}>
      <Field label="Name"><input className="input" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} /></Field>
      <div className="cal-form-grid cal-form-2">
        <Field label="Starts"><input className="input" type="date" value={form.start_date} onChange={e => { setForm({ ...form, start_date: e.target.value }); setNeedsFit(false); }} /></Field>
        <Field label="Ends"><input className="input" type="date" value={form.end_date} onChange={e => { setForm({ ...form, end_date: e.target.value }); setNeedsFit(false); }} /></Field>
      </div>
      <p className="form-hint">Its {year.periods.length} {NOUN[year.system]}{year.periods.length === 1 ? '' : 's'} must stay inside these dates.</p>
      <DialogError error={error} />
    </Modal>
  );
}

function PeriodDialog({ year, period, onClose, onDone }) {
  const [form, setForm] = useState({
    ...period,
    start_date: period.start_date || '', end_date: period.end_date || '',
    vacation_date: period.vacation_date || '', reopening_date: period.reopening_date || '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = patch => setForm(f => ({ ...f, ...patch }));
  async function save() {
    setBusy(true); setError('');
    const res = await window.api.settings.saveTerm({ ...form, academic_year_id: year.id });
    setBusy(false);
    if (!res?.ok) return setError(res?.error || 'The period could not be saved.');
    onDone(`${form.label} saved`);
  }
  return (
    <Modal title={`Edit ${period.label} · ${year.label}`} onClose={onClose}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </>}>
      <p className="cal-muted cal-dialog-lead">
        Part of <strong>{year.label}</strong>, which runs {fmt(year.start_date)} – {fmt(year.end_date)}. The dates below have to stay inside it.
      </p>
      <div className="cal-form-grid cal-form-name">
        <Field label="Name"><input className="input" value={form.label} onChange={e => set({ label: e.target.value })} /></Field>
        <Field label="Number"><input className="input" type="number" min="1" max="6" value={form.term_number} onChange={e => set({ term_number: parseInt(e.target.value, 10) || '' })} /></Field>
      </div>
      <div className="cal-form-grid cal-form-2">
        <Field label="Starts"><input className="input" type="date" min={year.start_date} max={year.end_date} value={form.start_date} onChange={e => set({ start_date: e.target.value })} /></Field>
        <Field label="Ends"><input className="input" type="date" min={year.start_date} max={year.end_date} value={form.end_date} onChange={e => set({ end_date: e.target.value })} /></Field>
        <Field label="Vacation date" hint={'Printed as "Vacation Date" on report cards. Usually the last day.'}>
          <input className="input" type="date" min={form.start_date || year.start_date} max={form.end_date || year.end_date} value={form.vacation_date} onChange={e => set({ vacation_date: e.target.value })} />
        </Field>
        <Field label="Reopening date" hint={'When school resumes after it — printed as "Reopening Date".'}>
          <input className="input" type="date" value={form.reopening_date} onChange={e => set({ reopening_date: e.target.value })} />
        </Field>
      </div>
      <DialogError error={error} />
    </Modal>
  );
}

function RemovePeriodDialog({ year, period, onClose, onDone }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true); setError('');
    const res = await window.api.settings.deleteTerm(period.id);
    setBusy(false);
    if (!res?.ok) return setError(res?.error || 'The period could not be removed.');
    onDone(`${period.label} removed from ${year.label}`);
  }
  return (
    <ConfirmDialog title={`Remove ${period.label} from ${year.label}?`} confirm={busy ? 'Removing…' : `Remove ${period.label}`} danger
      disabled={busy} onClose={onClose} onConfirm={remove}>
      <p>{period.label} ({fmt(period.start_date)} – {fmt(period.end_date)}) is taken out of the year. It holds no scores, bills or attendance yet, so nothing else is lost.</p>
      <p className="cal-muted">The {NOUN[year.system]}s after it are renumbered.</p>
      <DialogError error={error} />
    </ConfirmDialog>
  );
}

function SystemDialog({ year, to, onClose, onDone }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const want = to === 'semester' ? 2 : 3;
  const have = year.periods.length;
  async function apply(reshape) {
    setBusy(true); setError('');
    const res = await window.api.settings.setYearSystem({ yearId: year.id, system: to, reshape });
    setBusy(false);
    if (!res?.ok) return setError(res?.error || 'Could not change the system.');
    onDone(`${year.label} now runs on ${to === 'semester' ? 'semesters' : 'terms'}`);
  }
  return (
    <Modal title={`Move ${year.label} to ${to === 'semester' ? 'semesters' : 'terms'}`} onClose={onClose} size="sm"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        {have !== want && <button className="btn btn-outline" disabled={busy} onClick={() => apply(false)}>Keep {have}, rename only</button>}
        <button className="btn btn-primary" disabled={busy} onClick={() => apply(have !== want)}>
          {have !== want ? `Make it ${want} ${to}s` : `Rename as ${to}s`}
        </button>
      </>}>
      <div className="cal-confirm">
      {have === want
        ? <p>The {have} periods are renamed ({to === 'semester' ? 'First Semester, Second Semester' : 'First Term, Second Term …'}). Their dates stay as they are.</p>
        : <>
            <p>{year.label} has {plural(have, NOUN[year.system])}. A year on {to}s usually has {want}.</p>
            <p><strong>Make it {want} {to}s</strong> {have > want ? `removes the last ${have - want} (only if they hold nothing yet)` : `adds ${want - have}`} and spreads all of them evenly across the year.</p>
            <p className="cal-muted"><strong>Keep {have}</strong> renames them and changes nothing else.</p>
          </>}
      <p className="cal-muted">Names you gave them yourself are kept.</p>
      </div>
      <DialogError error={error} />
    </Modal>
  );
}

function ConfirmDialog({ title, children, confirm, danger, disabled, onClose, onConfirm }) {
  return (
    <Modal title={title} onClose={onClose} size="sm"
      footer={<>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className={'btn ' + (danger ? 'btn-danger' : 'btn-primary')} disabled={disabled} onClick={onConfirm}>{confirm}</button>
      </>}>
      <div className="cal-confirm">{children}</div>
    </Modal>
  );
}
