// Nickland Edusoft — the online school's answers, in the office's shape.
// Copyright © 2026 Nickland Sales. All rights reserved.
//
// The office computer and the online school hold the same facts and name them
// differently, and the screens were written against the office. Each function
// here takes one online answer and adds the names a screen reads. Nothing is
// imported, so test/online_shapes.mjs can run them as they are.

export const asBroadsheet = (r) => ({
  ...r,
  students: (r.students || []).map(s => ({
    ...s,
    id: s.id ?? s.student_id,
    scores: s.scores || s.subjects || {},
    rank: s.rank ?? s.position ?? null,
    number_on_roll: s.number_on_roll ?? r.class_size ?? null,
  })),
});

export const asReport = (r) => {
  const marks = r.result?.subjects || {};
  const summary = r.summary || r.result ? {
    ...(r.summary || {}),
    average_score: r.summary?.average_score ?? r.result?.average ?? null,
    class_rank: r.summary?.class_rank ?? r.result?.position ?? null,
    number_on_roll: r.summary?.number_on_roll ?? r.class_size ?? null,
  } : null;
  return {
    ...r,
    summary,
    attendance: r.attendance && { ...r.attendance, total: r.attendance.total ?? r.attendance.marked ?? 0 },
    grading_bands: r.grading_bands || r.bands || [],
    // A list of subjects with their marks apart becomes a list of marked
    // subjects, which is what the office sends.
    subjects: (r.subjects || [])
      .map(s => (s.subject ? s : { subject: s.name, ...(marks[s.id] || {}) }))
      .filter(s => s.total_score != null || s.class_score != null || s.exam_score != null),
  };
};

export const asHistory = (r) => ({
  ...r,
  days: (r.days || []).map(d => ({ ...d, late: d.late ?? 0, total: d.total ?? d.marked ?? 0 })),
});

export const asCanteenSheet = (r) => ({
  ...r,
  totals: r.totals || {
    owing: (r.students || []).filter(s => s.unpaid_days > 0).length,
    amount: r.owed_total ?? 0,
  },
});

// Online, a teacher's week arrives as the bell schedule and a grid of cells;
// the office sends each day with its own lessons already in it.
export const asMyWeek = (r) => {
  if (!r.entries) return r;
  const days = (r.days || []).map(d => ({
    ...d,
    periods: (r.periods || []).map(p => {
      const cell = (r.entries[d.value] || {})[p.id];
      return p.is_break
        ? { period_label: p.label, start_time: p.start_time, end_time: p.end_time, is_break: true }
        : cell && { ...cell, period_label: p.label, start_time: p.start_time, end_time: p.end_time };
    }).filter(Boolean),
  }));
  return { ...r, days, today: days.find(d => d.value === new Date().getDay()) || null };
};

// The riders come inside the route online, and beside it from the office.
export const asRoute = (r) => ({
  ...r,
  riders: (r.riders || r.route?.riders || []).map(p => ({ ...p, name: p.name || p.student_name })),
});

// Quick Pay also needs the day's register, so that a child who is not in
// school is not ticked as having paid for lunch.
export const asQuickPay = (r, register) => {
  const here = new Map((register?.students || []).map(s => [s.id, s.status]));
  const students = (r.students || []).map(s => ({
    ...s,
    canteen_status: s.canteen_status ?? s.today_status ?? 'unpaid',
    attendance_status: s.attendance_status ?? here.get(s.id) ?? null,
  }));
  const count = (k, v) => students.filter(s => s[k] === v).length;
  return {
    ...r, students,
    totals: r.totals || {
      on_roll: students.length,
      paid: count('canteen_status', 'paid'),
      exempt: count('canteen_status', 'exempt'),
      unpaid: count('canteen_status', 'unpaid'),
      absent: count('attendance_status', 'absent'),
    },
  };
};
