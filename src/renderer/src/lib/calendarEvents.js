// Told whenever the academic calendar (years, terms, the session override)
// changes, so everything that reads "where are we in the year" — the top
// bar's In Session / On Vacation chip above all — reads it again at once.
export const CALENDAR_CHANGED = 'edusoft:calendar-changed';
export function announceCalendarChange() {
  try { window.dispatchEvent(new Event(CALENDAR_CHANGED)); } catch (_) {}
}
