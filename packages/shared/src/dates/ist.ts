/**
 * IST (India Standard Time) helpers. India has no daylight saving, so IST is always UTC+05:30
 * and these helpers use plain offset maths (no libraries, same result in browser and Node).
 * Rule: the database stores UTC; IST is used only for day boundaries, reports and display.
 * All boundary functions return UTC Date objects.
 */
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 86_400_000;

export interface IstParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  dayOfWeek: number;
}

/** Shifts a UTC instant so that its UTC fields read as IST wall-clock fields. */
function shifted(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

/** IST wall-clock parts of an instant. */
export function toIST(date: Date): IstParts {
  const s = shifted(date);
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth() + 1,
    day: s.getUTCDate(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
    second: s.getUTCSeconds(),
    dayOfWeek: s.getUTCDay(),
  };
}

const pad = (n: number): string => n.toString().padStart(2, '0');

/** IST calendar day as 'YYYY-MM-DD'. */
export function istDayKey(date: Date): string {
  const p = toIST(date);
  return `${p.year.toString()}-${pad(p.month)}-${pad(p.day)}`;
}

/** IST month as 'YYYY-MM'. */
export function istMonthKey(date: Date): string {
  const p = toIST(date);
  return `${p.year.toString()}-${pad(p.month)}`;
}

/** IST hour of day, 0–23. */
export function istHour(date: Date): number {
  return toIST(date).hour;
}

/** IST day of week, 0 = Sunday … 6 = Saturday. */
export function istDayOfWeek(date: Date): number {
  return toIST(date).dayOfWeek;
}

/** Start of the IST day containing `date` (00:00:00.000 IST), as a UTC Date. */
export function startOfIstDay(date: Date): Date {
  const s = shifted(date);
  const midnight = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
  return new Date(midnight - IST_OFFSET_MS);
}

/** End of the IST day containing `date` (23:59:59.999 IST), as a UTC Date. */
export function endOfIstDay(date: Date): Date {
  return new Date(startOfIstDay(date).getTime() + DAY_MS - 1);
}

/** Start of the IST month containing `date`, as a UTC Date. */
export function startOfIstMonth(date: Date): Date {
  const s = shifted(date);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1) - IST_OFFSET_MS);
}

/** End of the IST month containing `date` (last millisecond), as a UTC Date. */
export function endOfIstMonth(date: Date): Date {
  const s = shifted(date);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1) - IST_OFFSET_MS - 1);
}

/** Indian financial year (April–March) for an instant, e.g. 2026-12-06 → '2026-27'. */
export function financialYear(date: Date): string {
  const p = toIST(date);
  const startYear = p.month >= 4 ? p.year : p.year - 1;
  return `${startYear.toString()}-${pad((startYear + 1) % 100)}`;
}

const formatters = {
  date: new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }),
  datetime: new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }),
  time: new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }),
} as const;

/** Formats an instant in IST for display, e.g. '06 Dec 2026, 7:30 pm'. Display only. */
export function formatIST(date: Date, style: 'date' | 'datetime' | 'time' = 'datetime'): string {
  return formatters[style].format(date);
}
