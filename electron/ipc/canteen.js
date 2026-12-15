// Canteen IPC handlers — academic calendar, per-student canteen profile, payments, debtors.
const { getSetting, getNextReceiptNumber } = require('../utils/idgen');
const { postIncome } = require('./_ledger');
const { autoReceiptForPayment, autoDeliverReceipt } = require('./receipts_engine');

function registerCanteenHandlers(ipcMain, db) {
  // ===== Calendar =====
  ipcMain.handle('canteen:list-calendar', (_e, termId) => {
    if (termId) {
      return db.prepare('SELECT * FROM school_calendar WHERE term_id = ? ORDER BY date').all(termId);
    }
    return db.prepare('SELECT * FROM school_calendar ORDER BY date').all();
  });

  ipcMain.handle('canteen:save-calendar-day', (_e, data) => {
    const existing = db.prepare('SELECT id FROM school_calendar WHERE date = ?').get(data.date);
    if (existing) {
      db.prepare(
        'UPDATE school_calendar SET day_type = ?, label = ?, term_id = ? WHERE date = ?'
      ).run(data.day_type, data.label || '', data.term_id || null, data.date);
    } else {
      db.prepare(
        'INSERT INTO school_calendar (date, day_type, label, term_id) VALUES (?, ?, ?, ?)'
      ).run(data.date, data.day_type, data.label || '', data.term_id || null);
    }
    return { ok: true };
  });

  ipcMain.handle('canteen:setup-term-calendar', (_e, { termId, startDate, endDate, excludeWeekends = true, holidays = [] }) => {
    // Auto-generate calendar for term, marking weekdays as school days, weekends/holidays accordingly.
    // The days belong to the term, so they come from inside the term's own
    // dates (Settings → Terms): left blank they are the term's dates, and a
    // range reaching outside the term is refused rather than filing canteen
    // days under a term they are not in.
    const { normDate } = require('./_calendar');
    const term = termId ? db.prepare('SELECT label, start_date, end_date FROM terms WHERE id = ?').get(termId) : null;
    if (!term) return { ok: false, error: 'Choose the term the calendar is for.' };
    const tStart = normDate(term.start_date), tEnd = normDate(term.end_date);
    startDate = normDate(startDate) || tStart;
    endDate = normDate(endDate) || tEnd;
    if (!startDate || !endDate) return { ok: false, error: `${term.label} has no dates yet. Set them under Settings → Terms first.` };
    if (endDate < startDate) return { ok: false, error: 'The calendar ends before it starts.' };
    if ((tStart && startDate < tStart) || (tEnd && endDate > tEnd)) {
      return { ok: false, error: `${term.label} runs from ${tStart} to ${tEnd}. The canteen calendar has to stay inside those dates — change the term's dates under Settings → Terms if they are wrong.` };
    }
    const tx = db.transaction(() => {
      const ins = db.prepare(`
        INSERT OR REPLACE INTO school_calendar (date, day_type, label, term_id)
        VALUES (?, ?, ?, ?)
      `);
      const start = new Date(startDate + 'T00:00:00Z');
      const end = new Date(endDate + 'T00:00:00Z');
      const holidaySet = new Set(holidays.map(h => h.date));
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const iso = d.toISOString().slice(0, 10);
        const dow = d.getUTCDay();
        let dayType = 'school_day';
        let label = '';
        if (excludeWeekends && (dow === 0 || dow === 6)) {
          dayType = 'holiday';
          label = dow === 0 ? 'Sunday' : 'Saturday';
        }
        if (holidaySet.has(iso)) {
          const h = holidays.find(x => x.date === iso);
          dayType = 'holiday';
          label = h.label || 'Holiday';
        }
        ins.run(iso, dayType, label, termId);
      }
    });
    tx();
    return { ok: true };
  });

  // ===== Per-student profile =====
  ipcMain.handle('canteen:student-profile', (_e, { studentId, termId }) => {
    const student = db.prepare(`
      SELECT s.id, s.index_number, s.surname, s.first_name, c.name AS class_name
      FROM students s LEFT JOIN class_groups c ON c.id = s.current_class_id
      WHERE s.id = ?
    `).get(studentId);
    if (!student) return null;

    const dailyRate = parseFloat(getSetting(db, 'canteen_daily_rate', '5'));

    // Pull calendar
    const calendar = db.prepare(
      'SELECT * FROM school_calendar WHERE term_id = ? ORDER BY date'
    ).all(termId);
    // Pull this student's day statuses
    const dayStatuses = db.prepare(`
      SELECT * FROM canteen_day_status
      WHERE student_id = ? AND date IN (
        SELECT date FROM school_calendar WHERE term_id = ?
      )
    `).all(studentId, termId);
    const dayMap = Object.fromEntries(dayStatuses.map(d => [d.date, d]));

    // Payment history
    const payments = db.prepare(`
      SELECT * FROM canteen_payments WHERE student_id = ? AND term_id = ?
      ORDER BY payment_date DESC
    `).all(studentId, termId);

    // Build per-day view
    const days = calendar.map(c => ({
      date: c.date,
      day_type: c.day_type,
      label: c.label,
      status: dayMap[c.date] ? dayMap[c.date].status :
              (c.day_type === 'school_day' ? 'unpaid' : 'na'),
    }));

    const totalSchoolDays = days.filter(d => d.day_type === 'school_day').length;
    const paidDays = days.filter(d => d.status === 'paid').length;
    const unpaidDays = days.filter(d => d.status === 'unpaid').length;
    const totalPaid = payments.reduce((s, p) => s + (p.amount || 0), 0);
    const expectedTotal = totalSchoolDays * dailyRate;
    const balance = expectedTotal - totalPaid;

    return {
      student, daily_rate: dailyRate, calendar: days, payments,
      summary: {
        total_school_days: totalSchoolDays,
        paid_days: paidDays,
        unpaid_days: unpaidDays,
        total_paid: totalPaid,
        expected_total: expectedTotal,
        balance,
      },
    };
  });

  ipcMain.handle('canteen:record-payment', (_e, data) => recordCanteenPayment(db, data));

  ipcMain.handle('canteen:debtors-report', (_e, termId) => {
    const dailyRate = parseFloat(getSetting(db, 'canteen_daily_rate', '5'));
    // For each active student, count unpaid school days
    return db.prepare(`
      SELECT s.id, s.index_number, s.surname, s.first_name, c.name AS class_name,
             s.father_contact, s.mother_contact, s.guardian_contact,
             (
               SELECT COUNT(*) FROM school_calendar sc
               LEFT JOIN canteen_day_status cds ON cds.date = sc.date AND cds.student_id = s.id
               WHERE sc.term_id = ? AND sc.day_type = 'school_day'
                 AND (cds.status IS NULL OR cds.status = 'unpaid')
             ) AS unpaid_days
      FROM students s
      LEFT JOIN class_groups c ON c.id = s.current_class_id
      WHERE s.status = 'Active'
      ORDER BY unpaid_days DESC, s.surname
    `).all(termId).map(r => ({
      ...r,
      amount_owed: (r.unpaid_days || 0) * dailyRate,
    })).filter(r => r.unpaid_days > 0);
  });
}

// Core canteen-collection logic, shared by the desktop IPC handler and the
// mobile API (electron/server/api.js). Computes the number of school days the
// amount covers, marks the next unpaid days as paid, posts to the income
// ledger, and generates + delivers a receipt. `term_id` and `payment_date`
// default to the current term and today so mobile callers can omit them.
function recordCanteenPayment(db, data) {
  const dailyRate = parseFloat(data.daily_rate ||
    getSetting(db, 'canteen_daily_rate', '5'));
  const amount = parseFloat(data.amount);
  if (!(amount > 0)) return { ok: false, error: 'A positive amount is required.' };
  const days = Math.floor(amount / dailyRate);
  const paymentDate = data.payment_date || new Date().toISOString().slice(0, 10);
  // The term the payment date falls in (Settings → Terms), else the current
  // one — the same rule the ledger files the money under.
  const termId = data.term_id != null
    ? data.term_id
    : (require('./_calendar').periodIdForDate(db, paymentDate)
       || db.prepare('SELECT id FROM terms WHERE is_current = 1').get()?.id || null);

  // Find next unpaid school day from payment_date forward
  const startFrom = paymentDate;
  const unpaidDays = db.prepare(`
    SELECT sc.date FROM school_calendar sc
    LEFT JOIN canteen_day_status cds ON cds.date = sc.date AND cds.student_id = ?
    WHERE sc.date >= ? AND sc.day_type = 'school_day'
      AND (cds.status IS NULL OR cds.status = 'unpaid')
    ORDER BY sc.date
    LIMIT ?
  `).all(data.student_id, startFrom, days);

  // Every receipt in the system carries an identifier a parent can quote back.
  // The canteen's used to print blank.
  const receiptNo = `CT/${new Date().getFullYear().toString().slice(-2)}/`
    + String(getNextReceiptNumber(db)).padStart(5, '0');

  const tx = db.transaction(() => {
    const startDate = unpaidDays.length > 0 ? unpaidDays[0].date : startFrom;
    const endDate = unpaidDays.length > 0 ? unpaidDays[unpaidDays.length - 1].date : startFrom;
    const paymentResult = db.prepare(`
      INSERT INTO canteen_payments (student_id, term_id, payment_date, amount,
        daily_rate, days_covered, start_date, end_date, received_by, notes,
        payment_method, reference, receipt_number)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.student_id, termId, paymentDate, amount,
      dailyRate, days, startDate, endDate,
      // NULL, not '' — received_by is a users(id) FK; an empty string is never a
      // valid id and violates the constraint when foreign_keys is enforced.
      data.received_by || null, data.notes || '',
      // How it was paid, and the transaction reference if there is one. The
      // canteen used to record neither, because it only ever took cash across
      // a counter — which stopped being true the moment a parent could send
      // mobile money for a month's feeding.
      data.payment_method || 'Cash', data.reference || null, receiptNo
    );
    const paymentId = paymentResult.lastInsertRowid;
    const insStatus = db.prepare(`
      INSERT OR REPLACE INTO canteen_day_status (student_id, date, status, payment_id)
      VALUES (?, ?, 'paid', ?)
    `);
    for (const d of unpaidDays) insStatus.run(data.student_id, d.date, paymentId);
    // Add to income ledger via the central helper — previously this INSERT
    // omitted transaction_date (a NOT NULL column) which rolled the whole
    // payment back, so canteen collections never reached Finance.
    postIncome(db, {
      receipt_number: receiptNo,
      category: 'canteen',
      amount,
      description: `Canteen payment - ${days} days @ GHS ${dailyRate.toFixed(2)}`,
      payment_method: data.payment_method || 'Cash',
      reference: data.reference || null,
      date: paymentDate,
      source: 'canteen_payment',
      student_id: data.student_id,
      term_id: termId,
      linked_canteen_payment_id: paymentId,
      recorded_by: data.received_by || null,
      is_auto: 1,
    });
    return paymentId;
  });
  const id = tx();
  let receiptRow = null;
  try { receiptRow = autoReceiptForPayment(db, 'canteen', id); } catch (_) {}
  try { autoDeliverReceipt(db, 'canteen', id); } catch (_) {}
  return {
    ok: true, id, days_covered: days,
    receipt_number: receiptNo,
    receipt_id: receiptRow?.id || null,
  };
}

module.exports = registerCanteenHandlers;
module.exports.recordCanteenPayment = recordCanteenPayment;
