import { requireValue } from './config.ts';
import { isoWeekFromCalendar } from './week.ts';
import type { SchedulePreference } from './schedule-config.ts';

type Wall = { year: number; month: number; day: number; hour: number; minute: number };
const minute = 60_000, day = 86_400_000;

function formatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA-u-ca-iso8601-nu-latn', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

function wallAt(at: number, format: Intl.DateTimeFormat): Wall {
  const fields = Object.fromEntries(format.formatToParts(at).map(item => [item.type, item.value]));
  return {
    year: Number(fields.year), month: Number(fields.month), day: Number(fields.day),
    hour: Number(fields.hour), minute: Number(fields.minute),
  };
}

const wallNumber = (wall: Wall) => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
const weekOf = (wall: Wall) => isoWeekFromCalendar(wall.year, wall.month, wall.day);

export interface ScheduleSlot {
  localDate: string; localTime: string; timeZone: string; week: string; at: string | null;
  resolution: 'exact' | 'ambiguous-earlier' | 'nonexistent-skipped';
}

export function weeklyCalendar(preference: SchedulePreference, now: number) {
  requireValue(Number.isFinite(now) && Number.isFinite(new Date(now).getTime()), 'INVALID_SIMULATION_CLOCK');
  if (preference.dayOfWeek === null || !preference.localTime || !preference.timeZone) return null;
  const format = formatter(preference.timeZone), current = wallAt(now, format);
  const date = Date.UTC(current.year, current.month - 1, current.day);
  const weekday = new Date(date).getUTCDay() || 7;
  const monday = date - (weekday - 1) * day;
  const [hour, localMinute] = preference.localTime.split(':').map(Number);
  const slots: ScheduleSlot[] = [];
  for (let weekOffset = -2; weekOffset <= 2; weekOffset++) {
    const localDate = new Date(monday + (weekOffset * 7 + preference.dayOfWeek - 1) * day);
    const target: Wall = {
      year: localDate.getUTCFullYear(), month: localDate.getUTCMonth() + 1, day: localDate.getUTCDate(),
      hour: hour!, minute: localMinute!,
    };
    const naive = wallNumber(target), offsets = new Set<number>();
    // Observe possible UTC offsets around this wall date; do not assume a
    // one-hour shift. Round to minutes because schedule precision is HH:mm.
    for (let delta = -48; delta <= 48; delta += 6) {
      const sample = naive + delta * 3600_000;
      offsets.add(wallNumber(wallAt(sample, format)) - Math.floor(sample / minute) * minute);
    }
    const matches = [...offsets].map(offset => naive - offset)
      .filter(candidate => wallNumber(wallAt(candidate, format)) === naive)
      .sort((a, b) => a - b);
    slots.push({
      localDate: localDate.toISOString().slice(0, 10), localTime: preference.localTime, timeZone: preference.timeZone,
      week: weekOf(target), at: matches[0] === undefined ? null : new Date(matches[0]).toISOString(),
      resolution: matches.length > 1 ? 'ambiguous-earlier' : matches.length ? 'exact' : 'nonexistent-skipped',
    });
  }
  const localNow = wallNumber(current);
  const previous = slots.filter(slot => Date.parse(`${slot.localDate}T${slot.localTime}:00.000Z`) <= localNow).at(-1) ?? null;
  // During a repeated hour the chosen earlier instant remains the only slot.
  // An earlier wall clock after fallback must not choose the next duplicate.
  const elapsed = slots.filter(slot => slot.at && Date.parse(slot.at) <= now).at(-1);
  const latest = elapsed && (!previous || elapsed.localDate > previous.localDate) ? elapsed : previous;
  const next = slots.find(slot => slot.at && Date.parse(slot.at) > now) ?? null;
  return { currentWeek: weekOf(current), previous: latest, next, slots };
}
