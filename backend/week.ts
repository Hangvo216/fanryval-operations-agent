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

function localParts(input: Date | number = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  const offsetMinutes = -d.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return {
    year: String(d.getFullYear()),
    month: pad2(d.getMonth() + 1),
    day: pad2(d.getDate()),
    hour: pad2(d.getHours()),
    minute: pad2(d.getMinutes()),
    second: pad2(d.getSeconds()),
    ms: pad3(d.getMilliseconds()),
    offH: pad2(Math.floor(abs / 60)),
    offM: pad2(abs % 60),
    sign,
  };
}

/** Formats a Date or epoch ms as an ISO-8601 timestamp in the host's local timezone. */
export function localTimestamp(input: Date | number = new Date()): string {
  const p = localParts(input);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.ms}${p.sign}${p.offH}:${p.offM}`;
}

/** Formats a Date or epoch ms as a filesystem-safe compact local timestamp with offset. */
export function localCompactTimestamp(input: Date | number = new Date()): string {
  const p = localParts(input);
  return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}${p.ms}${p.sign}${p.offH}${p.offM}`;
}
