// Settings IPC handlers — covers school identity, classes, terms, subjects, grading, and theming.
const fs = require('fs');
const path = require('path');
const secrets = require('./_secrets');
const security = require('./_security');

// Settings the parent and teacher apps read: the school's name, its crest, and
// the numbers the "Message the school" button dials. When one of them changes,
// the copy the internet portal serves has to change with it — otherwise a school
// that updates its WhatsApp number finds parents still messaging the old one.
const PROJECTED_KEYS = new Set([
  'school_name', 'school_abbreviation', 'school_motto', 'school_type',
  'school_location', 'school_address', 'school_digital_address', 'school_website',
  'school_email', 'school_phone_1', 'school_phone_2', 'school_whatsapp',
  'school_logo_path', 'payment_currency',
]);

function reprojectSchool(db) {
  try { require('../server/sync/outbox').enqueueSchoolProfile(db); } catch (_) {}
}

function registerSettingsHandlers(ipcMain, db, getResourcePath) {
  // ===== Generic key-value settings =====
  //
  // This channel is in ALWAYS_ALLOWED (ipc/_policy.js) and has to stay there:
  // the sign-in screen draws the school's crest, name and colours BEFORE
  // anybody has signed in, and those live in here. What it must not also do is
  // hand out the school's credentials, which is exactly what it did — the
  // gateway secret, the SMS key and the cloud sync key, to any signed-in
  // account, at the office PC and over /desk/call on the school Wi-Fi.
  //
  // Making the channel safe is the fix, not taking the permission away: the
  // branding has to be readable, and a secret has no business being readable
  // from anywhere. See ipc/_secrets.js.
  ipcMain.handle('settings:get-all', () => {
    const rows = db.prepare('SELECT key, value, category FROM settings').all();
    const grouped = {};
    for (const r of rows) {
      if (!grouped[r.category]) grouped[r.category] = {};
      grouped[r.category][r.key] = r.value;
    }
    return secrets.redactGrouped(grouped);
  });

  ipcMain.handle('settings:set', (_e, { key, value }) => {
    // ── An empty secret means "the one already saved" ────────────────────────
    //
    // This is what makes the redaction above safe, and it is not optional.
    // Settings → Payments and Settings → Notifications both load every field
    // into a form and write every field back on Save. Redacting a secret to ''
    // without this would mean: open the screen, press Save, and the school's
    // Paystack key is gone — silently, with the toast still saying "saved".
    //
    // Cloud.jsx has always done this in the screen (it only sends the key when
    // the box is non-empty) and Payments.jsx has always documented it as
    // already true. It is enforced here instead of in each screen, because the
    // next screen somebody writes will not remember.
    //
    // Clearing one is therefore an explicit act: settings:clear-secret below.
    if (secrets.isSecret(key) && !String(value ?? '').length) {
      return { ok: true, unchanged: true };
    }
    // Upsert
    const existing = db.prepare('SELECT key FROM settings WHERE key = ?').get(key);
    if (existing) {
      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(String(value ?? ''), key);
    } else {
      db.prepare('INSERT INTO settings (key, value, category) VALUES (?, ?, ?)')
        .run(key, String(value ?? ''), 'custom');
    }
    if (PROJECTED_KEYS.has(key)) reprojectSchool(db);
    return { ok: true };
  });

  // Removing a credential on purpose, which an empty box no longer does.
  //
  // Guarded by the policy table like any other settings write, and audited at
  // high severity: taking the gateway key out of a school stops it taking
  // money, and somebody should be able to find out when that happened.
  ipcMain.handle('settings:clear-secret', (_e, key) => {
    if (!secrets.isSecret(key)) {
      return { ok: false, error: 'That is not a credential this clears.' };
    }
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('', key);
    try {
      db.prepare(`
        INSERT INTO audit_log (entity_type, entity_id, action, user_id, justification, severity)
        VALUES ('settings', NULL, 'clear_secret', ?, ?, 'high')
      `).run(security.getCurrentUserId(), `Cleared ${key}`);
    } catch (_) { /* auditing a write must never be what fails it */ }
    return { ok: true, cleared: key };
  });

  // Save logo from chosen file path
  ipcMain.handle('settings:upload-logo', (_e, sourcePath) => {
    const ext = path.extname(sourcePath) || '.png';
    const destDir = path.join(db._userDataPath, 'uploads');
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const destPath = path.join(destDir, `school_logo${ext}`);
    fs.copyFileSync(sourcePath, destPath);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'school_logo_path'").run(destPath);
    // A new crest has to reach the browser portal too, and a stale cached copy
    // of the old file would otherwise be served until the host restarted.
    try { require('../server/media').forget(); } catch (_) {}
    reprojectSchool(db);
    return { ok: true, path: destPath };
  });

  // ===== Signature uploads =====
  // role must be 'proprietor' or 'headmaster'
  ipcMain.handle('settings:upload-signature', (_e, { role, sourcePath, name, userId }) => {
    if (!['proprietor', 'headmaster'].includes(role)) {
      return { ok: false, error: 'Invalid role. Must be proprietor or headmaster.' };
    }
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return { ok: false, error: 'File not found' };
    }
    const ext = path.extname(sourcePath) || '.png';
    const destDir = path.join(db._userDataPath, 'uploads', 'signatures');
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    // Use timestamp to bust file caches when the user re-uploads
    const destPath = path.join(destDir, `${role}_signature_${Date.now()}${ext}`);
    fs.copyFileSync(sourcePath, destPath);

    // Save path
    db.prepare(`UPDATE settings SET value = ? WHERE key = ?`)
      .run(destPath, `${role}_signature_path`);
    if (name !== undefined) {
      db.prepare(`UPDATE settings SET value = ? WHERE key = ?`)
        .run(name || '', `${role}_name`);
    }
    if (userId !== undefined) {
      db.prepare(`UPDATE settings SET value = ? WHERE key = ?`)
        .run(String(userId || ''), `${role}_user_id`);
    }
    return { ok: true, path: destPath };
  });

  ipcMain.handle('settings:remove-signature', (_e, role) => {
    if (!['proprietor', 'headmaster'].includes(role)) {
      return { ok: false, error: 'Invalid role' };
    }
    const cur = db.prepare("SELECT value FROM settings WHERE key = ?")
      .get(`${role}_signature_path`);
    if (cur?.value && fs.existsSync(cur.value)) {
      try { fs.unlinkSync(cur.value); } catch (e) {}
    }
    db.prepare(`UPDATE settings SET value = '' WHERE key = ?`).run(`${role}_signature_path`);
    db.prepare(`UPDATE settings SET value = 'false' WHERE key = ?`).run(`embed_${role}_signature`);
    return { ok: true };
  });

  // Get the signature for use in document generation
  // Enforces: only the assigned user (by designation) can use their signature
  ipcMain.handle('settings:get-signature-for-use', (_e, { role, currentUserId }) => {
    if (!['proprietor', 'headmaster'].includes(role)) {
      return { ok: false, error: 'Invalid role' };
    }
    const enabled = db.prepare("SELECT value FROM settings WHERE key = ?")
      .get(`embed_${role}_signature`)?.value === 'true';
    if (!enabled) {
      return { ok: false, error: `${role} signature embedding is disabled` };
    }
    const sigPath = db.prepare("SELECT value FROM settings WHERE key = ?")
      .get(`${role}_signature_path`)?.value;
    if (!sigPath) {
      return { ok: false, error: `No ${role} signature uploaded` };
    }
    const assignedUserId = db.prepare("SELECT value FROM settings WHERE key = ?")
      .get(`${role}_user_id`)?.value;
    // Access control: signature can only be embedded if the CURRENT user matches
    // the assigned user OR no specific user is assigned (school-wide signature)
    if (assignedUserId && String(currentUserId) !== String(assignedUserId)) {
      return {
        ok: false,
        error: `Only the assigned ${role} can apply this signature to documents.`,
        restricted: true,
      };
    }
    const name = db.prepare("SELECT value FROM settings WHERE key = ?")
      .get(`${role}_name`)?.value || '';
    return { ok: true, path: sigPath, name };
  });

  // ===== Class management =====
  // Every class picker in the app is built from this. A teacher assigned to
  // Basic 5 should not be offered Basic 6 in a dropdown and told "access
  // denied" on choosing it — they should not be offered it at all.
  ipcMain.handle('settings:list-classes', () => {
    const rows = db.prepare(`
      SELECT c.*, p.name AS parent_name, (
        SELECT COUNT(*) FROM students s WHERE s.current_class_id = c.id AND s.status = 'Active'
      ) AS student_count
      FROM class_groups c
      LEFT JOIN class_groups p ON p.id = c.parent_class_id
      ORDER BY c.level_order, c.name
    `).all();
    const security = require('./_security');
    const scopes = require('./_scope');
    const userId = security.getCurrentUserId();
    // Nobody signed in yet. The app loads the class list once at start-up,
    // BEFORE the login screen, and caches it for the session — so returning
    // nothing here emptied every class dropdown in the product for everybody,
    // administrators included. The list is reference data, not a record; the
    // handlers that read actual pupils are the ones that enforce scope, and
    // the renderer reloads this the moment somebody signs in.
    if (!userId) return rows;
    const only = scopes.visibleClassIds(db, scopes.scopeFor(db, userId));
    // null means unrestricted — an administrator, proprietor or head teacher.
    if (!only) return rows;
    return rows.filter(r => only.has(Number(r.id)));
  });

  ipcMain.handle('settings:save-class', (_e, data) => {
    if (data.id) {
      db.prepare(`
        UPDATE class_groups SET name = ?, short_code = ?, level_category = ?,
          level_order = ?, section = ?, parent_class_id = ?, capacity = ?, is_active = ?
        WHERE id = ?
      `).run(
        data.name, data.short_code, data.level_category, data.level_order,
        data.section || null, data.parent_class_id || null,
        data.capacity || null, data.is_active ?? 1, data.id
      );
      return { ok: true, id: data.id };
    } else {
      const result = db.prepare(`
        INSERT INTO class_groups (name, short_code, level_category, level_order,
          section, parent_class_id, capacity, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        data.name, data.short_code, data.level_category, data.level_order,
        data.section || null, data.parent_class_id || null,
        data.capacity || null, data.is_active ?? 1
      );
      return { ok: true, id: result.lastInsertRowid };
    }
  });

  ipcMain.handle('settings:delete-class', (_e, id) => {
    const inUse = db.prepare('SELECT COUNT(*) AS c FROM students WHERE current_class_id = ?').get(id);
    if (inUse.c > 0) {
      return { ok: false, error: `Cannot delete: ${inUse.c} students are in this class. Reassign first.` };
    }
    db.prepare('DELETE FROM class_groups WHERE id = ?').run(id);
    return { ok: true };
  });

  // ===== Terms & Academic Years =====
  ipcMain.handle('settings:list-academic-years', () => {
    return db.prepare('SELECT * FROM academic_years ORDER BY id DESC').all();
  });

  // Years and the periods inside them go through _calendar.js: a new year
  // gets its three terms (or two semesters) at once, every period has to sit
  // inside its year, and a period holding work cannot be removed.
  const calendar = require('./_calendar');
  const canEditCalendar = () => security.checkPermission(db, 'settings', 'edit');
  const calendarDenied = { ok: false, error: 'Access denied. Only someone who can change settings can change the academic calendar.' };

  // The one way the current term (and with it the current year) changes.
  // Moving into another academic year moves the pupils with it: forward
  // promotes everyone not yet registered in the new year, back restores the
  // class each pupil was recorded in for that year. See _enrolment.js —
  // without this the new year's classes held last year's pupils.
  function setCurrentTerm(id) {
    const enrolment = require('./_enrolment');
    const oldYear = enrolment.currentYearId(db);
    let moved = null;
    db.transaction(() => {
      db.prepare('UPDATE terms SET is_current = 0').run();
      db.prepare('UPDATE terms SET is_current = 1 WHERE id = ?').run(id);
      const t = db.prepare('SELECT academic_year_id FROM terms WHERE id = ?').get(id);
      if (t && t.academic_year_id) {
        db.prepare('UPDATE academic_years SET is_current = 0 WHERE id != ?').run(t.academic_year_id);
        db.prepare('UPDATE academic_years SET is_current = 1 WHERE id = ?').run(t.academic_year_id);
      }
      const newYear = enrolment.currentYearId(db);
      if (oldYear && newYear && Number(oldYear) !== Number(newYear)) {
        moved = enrolment.onCurrentYearChanged(db, oldYear, newYear);
      }
    })();
    return moved;
  }
  // Making a YEAR current means making one of its periods current: the one
  // today falls in, else the next to start, else its first.
  function makeYearCurrent(yearId) {
    const today = new Date().toISOString().slice(0, 10);
    const periods = db.prepare('SELECT id, start_date, end_date FROM terms WHERE academic_year_id = ? ORDER BY term_number').all(yearId)
      .map(t => ({ ...t, start_date: calendar.normDate(t.start_date), end_date: calendar.normDate(t.end_date) }));
    const pick = periods.find(t => t.start_date && t.end_date && t.start_date <= today && today <= t.end_date)
      || periods.find(t => t.start_date && t.start_date > today)
      || periods[0];
    if (pick) return setCurrentTerm(pick.id);
    db.prepare('UPDATE academic_years SET is_current = CASE WHEN id = ? THEN 1 ELSE 0 END').run(yearId);
    return null;
  }

  ipcMain.handle('settings:academic-calendar', () => calendar.overview(db));

  ipcMain.handle('settings:plan-periods', (_e, { start_date, end_date, period_system, count } = {}) => {
    const sys = period_system === 'semester' ? 'semester' : 'term';
    const n = Number(count) || calendar.SYSTEMS[sys].count;
    const periods = calendar.planPeriods(start_date, end_date, n, sys);
    return periods ? { ok: true, periods } : { ok: false, error: 'The dates are too close together for that many periods.' };
  });

  ipcMain.handle('settings:save-academic-year', (_e, data = {}) => {
    if (!canEditCalendar()) return calendarDenied;
    const wasCurrent = data.id ? Number((db.prepare('SELECT is_current FROM academic_years WHERE id = ?').get(data.id) || {}).is_current) : 0;
    const res = data.id ? calendar.updateYear(db, data) : calendar.createYear(db, data);
    if (!res.ok) return res;
    let enrolmentResult = null;
    if (data.is_current && !wasCurrent) enrolmentResult = makeYearCurrent(res.id);
    return { ...res, enrolment: enrolmentResult };
  });

  ipcMain.handle('settings:set-year-system', (_e, { yearId, system, reshape } = {}) => {
    if (!canEditCalendar()) return calendarDenied;
    return calendar.setYearSystem(db, yearId, system, { reshape: !!reshape });
  });
  ipcMain.handle('settings:respace-terms', (_e, yearId) => {
    if (!canEditCalendar()) return calendarDenied;
    return calendar.respaceYear(db, yearId);
  });
  ipcMain.handle('settings:add-term', (_e, yearId) => {
    if (!canEditCalendar()) return calendarDenied;
    return calendar.addPeriod(db, yearId);
  });
  ipcMain.handle('settings:delete-term', (_e, id) => {
    if (!canEditCalendar()) return calendarDenied;
    return calendar.removePeriod(db, id);
  });

  ipcMain.handle('settings:list-terms', () => {
    return db.prepare(`
      SELECT t.*, ay.label AS year_label
      FROM terms t
      JOIN academic_years ay ON ay.id = t.academic_year_id
      ORDER BY ay.id DESC, t.term_number
    `).all();
  });

  ipcMain.handle('settings:save-term', (_e, data = {}) => {
    if (!canEditCalendar()) return calendarDenied;
    return calendar.savePeriod(db, data);
  });

  ipcMain.handle('settings:set-current-term', (_e, id) => {
    return { ok: true, enrolment: setCurrentTerm(id) };
  });

  // ===== Grading bands =====
  ipcMain.handle('settings:list-grading-bands', () => {
    return db.prepare('SELECT * FROM grading_bands ORDER BY display_order').all();
  });

  ipcMain.handle('settings:save-grading-bands', (_e, bands) => {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM grading_bands').run();
      const ins = db.prepare(`
        INSERT INTO grading_bands (min_score, max_score, remark, display_order)
        VALUES (?, ?, ?, ?)
      `);
      bands.forEach((b, i) => ins.run(b.min_score, b.max_score, b.remark, b.display_order || (i + 1)));
    });
    tx();
    return { ok: true };
  });

  // ===== Subjects =====
  ipcMain.handle('settings:list-subjects', () => {
    return db.prepare('SELECT * FROM subjects WHERE is_active = 1 ORDER BY name').all();
  });

  ipcMain.handle('settings:save-subject', (_e, data) => {
    if (data.id) {
      db.prepare(`
        UPDATE subjects SET name = ?, code = ?, class_weight_pct = ?, exam_weight_pct = ?, is_active = ?
        WHERE id = ?
      `).run(data.name, data.code, data.class_weight_pct, data.exam_weight_pct,
        data.is_active ?? 1, data.id);
      return { ok: true, id: data.id };
    } else {
      const result = db.prepare(`
        INSERT INTO subjects (name, code, class_weight_pct, exam_weight_pct)
        VALUES (?, ?, ?, ?)
      `).run(data.name, data.code, data.class_weight_pct || 40, data.exam_weight_pct || 60);
      return { ok: true, id: result.lastInsertRowid };
    }
  });

  ipcMain.handle('settings:delete-subject', (_e, id) => {
    db.prepare('UPDATE subjects SET is_active = 0 WHERE id = ?').run(id);
    return { ok: true };
  });

  // Class ↔ subject mapping
  ipcMain.handle('settings:get-class-subjects', (_e, classId) => {
    return db.prepare(`
      SELECT s.* FROM subjects s
      JOIN class_subjects cs ON cs.subject_id = s.id
      WHERE cs.class_group_id = ? AND s.is_active = 1
      ORDER BY s.name
    `).all(classId);
  });

  ipcMain.handle('settings:set-class-subjects', (_e, { classId, subjectIds }) => {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM class_subjects WHERE class_group_id = ?').run(classId);
      const ins = db.prepare('INSERT INTO class_subjects (class_group_id, subject_id) VALUES (?, ?)');
      for (const sid of subjectIds) ins.run(classId, sid);
    });
    tx();
    return { ok: true };
  });
}

module.exports = registerSettingsHandlers;
