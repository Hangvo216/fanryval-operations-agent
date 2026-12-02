import { requireValue } from './config.ts';

export interface SchedulePreference {
  enabled: boolean;
  dayOfWeek: number | null; // ISO: Monday=1 through Sunday=7.
  localTime: string | null;
  timeZone: string | null;
  missedPolicy: 'skip' | 'manual-review';
}
export function validateSchedule(value: unknown): SchedulePreference {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'INVALID_SCHEDULE_CONFIG');
  const input = value as Record<string, unknown>, keys = Object.keys(input);
  // Existing disabled configs remain valid. An enabled preference always needs
  // a complete explicit calendar, and never activates an OS scheduler.
  if (keys.length === 1 && input.enabled === false) return { enabled: false, dayOfWeek: null, localTime: null, timeZone: null, missedPolicy: 'manual-review' };
  requireValue(keys.length === 5 && ['enabled', 'dayOfWeek', 'localTime', 'timeZone', 'missedPolicy'].every(key => Object.hasOwn(input, key))
    && typeof input.enabled === 'boolean' && typeof input.missedPolicy === 'string' && ['skip', 'manual-review'].includes(input.missedPolicy), 'INVALID_SCHEDULE_CONFIG');
  const unset = input.dayOfWeek === null && input.localTime === null && input.timeZone === null;
  if (!unset) {
    requireValue(Number.isInteger(input.dayOfWeek) && Number(input.dayOfWeek) >= 1 && Number(input.dayOfWeek) <= 7
      && typeof input.localTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.localTime)
      && typeof input.timeZone === 'string' && input.timeZone.length <= 80 && /^(?:UTC|[A-Za-z0-9_+/-]+\/[A-Za-z0-9_+/-]+)$/.test(input.timeZone), 'INVALID_SCHEDULE_CALENDAR');
    try { new Intl.DateTimeFormat('en', { timeZone: input.timeZone }).format(0); }
    catch { requireValue(false, 'INVALID_SCHEDULE_TIMEZONE'); }
  }
  requireValue(!input.enabled || !unset, 'SCHEDULE_CALENDAR_REQUIRED');
  return { enabled: input.enabled, dayOfWeek: unset ? null : Number(input.dayOfWeek), localTime: unset ? null : String(input.localTime),
    timeZone: unset ? null : String(input.timeZone), missedPolicy: input.missedPolicy as SchedulePreference['missedPolicy'] };
}
