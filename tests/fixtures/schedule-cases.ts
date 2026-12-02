import type { SchedulePreference } from '../../backend/schedule-config.ts';
export const scheduleCases: { name: string; preference: SchedulePreference; now: string; previous: string | null;
  next: string; week: string; resolution: string; timing: string }[] = [
  { name: 'UTC due minute', preference: { enabled: true, dayOfWeek: 1, localTime: '13:00', timeZone: 'UTC', missedPolicy: 'manual-review' },
    now: '2026-11-30T13:00:15.000Z', previous: '2026-11-30T13:00:00.000Z', next: '2026-12-07T13:00:00.000Z', week: '2026-W49', resolution: 'exact', timing: 'due' },
  { name: 'ISO year boundary', preference: { enabled: true, dayOfWeek: 1, localTime: '10:00', timeZone: 'UTC', missedPolicy: 'skip' },
    now: '2027-01-01T12:00:00.000Z', previous: '2026-12-28T10:00:00.000Z', next: '2027-01-04T10:00:00.000Z', week: '2026-W53', resolution: 'exact', timing: 'missed' },
  { name: 'New York spring gap', preference: { enabled: true, dayOfWeek: 7, localTime: '02:30', timeZone: 'America/New_York', missedPolicy: 'manual-review' },
    now: '2026-03-08T07:45:00.000Z', previous: null, next: '2026-03-15T06:30:00.000Z', week: '2026-W10', resolution: 'nonexistent-skipped', timing: 'dst-gap-skipped' },
  { name: 'New York repeated hour first occurrence', preference: { enabled: true, dayOfWeek: 7, localTime: '01:30', timeZone: 'America/New_York', missedPolicy: 'manual-review' },
    now: '2026-11-01T05:30:20.000Z', previous: '2026-11-01T05:30:00.000Z', next: '2026-11-08T06:30:00.000Z', week: '2026-W44', resolution: 'ambiguous-earlier', timing: 'due' },
  { name: 'New York repeated hour never creates a second due slot', preference: { enabled: true, dayOfWeek: 7, localTime: '01:30', timeZone: 'America/New_York', missedPolicy: 'manual-review' },
    now: '2026-11-01T06:30:20.000Z', previous: '2026-11-01T05:30:00.000Z', next: '2026-11-08T06:30:00.000Z', week: '2026-W44', resolution: 'ambiguous-earlier', timing: 'missed' },
  { name: 'Lord Howe half-hour spring gap', preference: { enabled: true, dayOfWeek: 7, localTime: '02:15', timeZone: 'Australia/Lord_Howe', missedPolicy: 'skip' },
    now: '2026-10-03T15:45:00.000Z', previous: null, next: '2026-10-10T15:15:00.000Z', week: '2026-W40', resolution: 'nonexistent-skipped', timing: 'dst-gap-skipped' },
  { name: 'Kiritimati schedule uses local ISO week', preference: { enabled: true, dayOfWeek: 1, localTime: '12:00', timeZone: 'Pacific/Kiritimati', missedPolicy: 'skip' },
    now: '2026-11-29T22:00:15.000Z', previous: '2026-11-29T22:00:00.000Z', next: '2026-12-06T22:00:00.000Z', week: '2026-W49', resolution: 'exact', timing: 'due' },
];
