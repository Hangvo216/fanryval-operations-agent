export const weekPattern = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;

export function isoWeek(date = new Date()) {
  // The supervisor uses host-local dates; preserve the single-host contract.
  return isoWeekFromCalendar(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function isoWeekFromCalendar(year: number, month: number, date: number) {
  const day = new Date(0);
  day.setUTCFullYear(year, month - 1, date);
  day.setUTCHours(0, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const isoYear = day.getUTCFullYear();
  const start = new Date(0);
  start.setUTCFullYear(isoYear, 0, 1);
  start.setUTCHours(0, 0, 0, 0);
  const number = Math.ceil(((day.getTime() - start.getTime()) / 86400000 + 1) / 7);
  return `${isoYear}-W${String(number).padStart(2, '0')}`;
}
