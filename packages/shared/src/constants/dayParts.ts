/**
 * Days-and-hours targeting (TGT-03, plan 06 A17). Times are IST. A day part is one time range on
 * some days of the week; an empty list means "always". The web grid and the ad server share these
 * helpers so they always agree.
 */
import { toIST } from '../dates/ist';

export interface DayPart {
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** Minutes after IST midnight, 0–1439. */
  startMinute: number;
  /** Exclusive end, 1–1440. */
  endMinute: number;
}

/** 7 rows (Sunday first) × 24 hours. `true` = ads may run in that hour. */
export type DayHourGrid = boolean[][];

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** True when `now` falls inside one of the day parts (IST). An empty list always matches. */
export function isInDayParts(dayParts: readonly DayPart[], now: Date): boolean {
  if (dayParts.length === 0) return true;
  const ist = toIST(now);
  const minute = ist.hour * 60 + ist.minute;
  return dayParts.some(
    (part) =>
      part.days.includes(ist.dayOfWeek) && minute >= part.startMinute && minute < part.endMinute,
  );
}

export function emptyGrid(value = false): DayHourGrid {
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => value));
}

/** Grid from stored day parts (hours partly covered count as on). Empty list = every hour on. */
export function gridFromDayParts(dayParts: readonly DayPart[]): DayHourGrid {
  if (dayParts.length === 0) return emptyGrid(true);
  const grid = emptyGrid(false);
  for (const part of dayParts) {
    for (const day of part.days) {
      for (let hour = 0; hour < 24; hour++) {
        if (hour * 60 < part.endMinute && (hour + 1) * 60 > part.startMinute)
          grid[day]![hour] = true;
      }
    }
  }
  return grid;
}

/**
 * Day parts from a grid: each run of on-hours becomes one range, and days with the same ranges
 * are merged. A full grid gives `[]` (always). An empty grid gives `[]` too, so callers must
 * refuse an empty grid themselves (see `gridIsEmpty`).
 */
export function dayPartsFromGrid(grid: DayHourGrid): DayPart[] {
  if (grid.every((row) => row.every(Boolean))) return [];
  const byRange = new Map<string, DayPart>();
  grid.forEach((row, day) => {
    let hour = 0;
    while (hour < 24) {
      if (!row[hour]) {
        hour++;
        continue;
      }
      const start = hour;
      while (hour < 24 && row[hour]) hour++;
      const key = `${start.toString()}-${hour.toString()}`;
      const existing = byRange.get(key);
      if (existing) existing.days.push(day);
      else byRange.set(key, { days: [day], startMinute: start * 60, endMinute: hour * 60 });
    }
  });
  return [...byRange.values()];
}

export function gridIsEmpty(grid: DayHourGrid): boolean {
  return grid.every((row) => row.every((on) => !on));
}

/** Grid presets offered in the targeting step. */
export const DAY_PART_PRESETS = [
  { key: 'always', label: 'All day, every day', days: [0, 1, 2, 3, 4, 5, 6], from: 0, to: 24 },
  { key: 'weekdays', label: 'Weekdays only', days: [1, 2, 3, 4, 5], from: 0, to: 24 },
  { key: 'weekends', label: 'Weekends only', days: [0, 6], from: 0, to: 24 },
  { key: 'office', label: '9 AM to 6 PM', days: [0, 1, 2, 3, 4, 5, 6], from: 9, to: 18 },
  { key: 'evening', label: '6 PM to 10 PM', days: [0, 1, 2, 3, 4, 5, 6], from: 18, to: 22 },
] as const;

export function gridFromPreset(preset: (typeof DAY_PART_PRESETS)[number]): DayHourGrid {
  const grid = emptyGrid(false);
  for (const day of preset.days)
    for (let hour = preset.from; hour < preset.to; hour++) grid[day]![hour] = true;
  return grid;
}

const hourLabel = (minute: number) => {
  const hour = Math.floor(minute / 60) % 24;
  const suffix = hour < 12 ? 'AM' : 'PM';
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve.toString()} ${suffix}`;
};

/** Short summary such as "Mon–Fri 9 AM–6 PM" or "Always". */
export function describeDayParts(dayParts: readonly DayPart[]): string {
  if (dayParts.length === 0) return 'Always';
  return dayParts
    .map((part) => {
      const days = [...part.days].sort((a, b) => a - b);
      const contiguous = days.every((day, index) => index === 0 || day === days[index - 1]! + 1);
      const dayText =
        days.length === 7
          ? 'Every day'
          : contiguous && days.length > 2
            ? `${DAY_NAMES[days[0]!]}–${DAY_NAMES[days.at(-1)!]}`
            : days.map((day) => DAY_NAMES[day]).join(', ');
      const time =
        part.startMinute === 0 && part.endMinute === 1_440
          ? 'all day'
          : `${hourLabel(part.startMinute)}–${hourLabel(part.endMinute)}`;
      return `${dayText} ${time}`;
    })
    .join('; ');
}
