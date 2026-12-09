import { describe, expect, it } from 'vitest';

import {
  endOfIstDay,
  endOfIstMonth,
  financialYear,
  formatIST,
  istDayKey,
  istDayOfWeek,
  istHour,
  istMonthKey,
  startOfIstDay,
  startOfIstMonth,
  toIST,
} from '../src/dates';

const d = (iso: string) => new Date(iso);

describe('IST helpers', () => {
  it('switches day at 18:30 UTC', () => {
    expect(istDayKey(d('2026-12-05T18:29:59Z'))).toBe('2026-12-05');
    expect(istDayKey(d('2026-12-05T18:30:00Z'))).toBe('2026-12-06');
  });

  it('reads IST parts', () => {
    expect(toIST(d('2026-12-06T14:00:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 6,
      hour: 19,
      minute: 30,
      second: 0,
      dayOfWeek: 0,
    });
    expect(istHour(d('2026-12-06T14:00:00Z'))).toBe(19);
    expect(istDayOfWeek(d('2026-12-06T14:00:00Z'))).toBe(0); // Sunday
    expect(istMonthKey(d('2026-11-30T18:30:00Z'))).toBe('2026-12');
  });

  it('day boundaries', () => {
    expect(startOfIstDay(d('2026-12-06T14:00:00Z')).toISOString()).toBe('2026-12-05T18:30:00.000Z');
    expect(endOfIstDay(d('2026-12-06T14:00:00Z')).toISOString()).toBe('2026-12-06T18:29:59.999Z');
    expect(startOfIstDay(d('2026-12-05T18:30:00Z')).toISOString()).toBe('2026-12-05T18:30:00.000Z');
  });

  it('month boundaries across a month end', () => {
    // 1 Dec 00:15 IST is still 30 Nov in UTC
    const date = d('2026-11-30T18:45:00Z');
    expect(startOfIstMonth(date).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(endOfIstMonth(date).toISOString()).toBe('2026-12-31T18:29:59.999Z');
    expect(startOfIstMonth(d('2026-02-15T00:00:00Z')).toISOString()).toBe(
      '2026-01-31T18:30:00.000Z',
    );
    expect(endOfIstMonth(d('2026-02-15T00:00:00Z')).toISOString()).toBe('2026-02-28T18:29:59.999Z');
  });

  it('financial year changes at 1 April 00:00 IST', () => {
    expect(financialYear(d('2027-03-31T18:29:59Z'))).toBe('2026-27'); // 31 Mar 23:59:59 IST
    expect(financialYear(d('2027-03-31T18:30:00Z'))).toBe('2027-28'); // 1 Apr 00:00 IST
    expect(financialYear(d('2026-12-06T00:00:00Z'))).toBe('2026-27');
    expect(financialYear(d('2099-06-01T00:00:00Z'))).toBe('2099-00');
  });

  it('formats for display in IST', () => {
    const date = d('2026-12-06T14:00:00Z');
    expect(formatIST(date, 'date')).toBe('06 Dec 2026');
    expect(formatIST(date, 'time')).toMatch(/^7:30\s?pm$/i);
    expect(formatIST(date)).toMatch(/^06 Dec 2026, 7:30\s?pm$/i);
  });
});
