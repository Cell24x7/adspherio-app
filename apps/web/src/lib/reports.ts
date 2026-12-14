/**
 * Reports in the web app (RPT-01..06): the query hook, formatters and labels shared by the report
 * pages, dashboards and campaign detail. Reports refresh every 60 seconds (RPT-05).
 */
import { CHANNEL_LABELS, UNIT_TYPE_LABELS, interestLabel } from '@adspherio/shared';
import type {
  ReportGroupBy,
  ReportQuery,
  ReportResult,
  ReportScheduleDto,
  ReportScheduleFormat,
  ReportScheduleRecipientDto,
  ReportViewDto,
} from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';

export const REFRESH_MS = 60_000;

export const reportKeys = {
  all: ['reports'] as const,
  one: (query: ReportQuery) => ['reports', query] as const,
  /** Saved views and schedules sit outside `['reports', …]` so a report refresh leaves them. */
  views: ['report-views'] as const,
  schedules: ['report-schedules'] as const,
};

/** Saved report views (RPX-02). */
export function useReportViews() {
  return useQuery({
    queryKey: reportKeys.views,
    queryFn: () => apiRequest<ReportViewDto[]>('/reports/views'),
  });
}

/** Scheduled email reports (RPX-04). */
export function useReportSchedules() {
  return useQuery({
    queryKey: reportKeys.schedules,
    queryFn: () => apiRequest<ReportScheduleDto[]>('/reports/schedules'),
  });
}

export function useReport(query: ReportQuery, enabled = true) {
  return useQuery({
    queryKey: reportKeys.one(query),
    queryFn: () =>
      apiRequest<ReportResult>('/reports', { query: query as Record<string, string | number> }),
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
    enabled,
  });
}

const rupeeFormat = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const countFormat = new Intl.NumberFormat('en-IN');

/** ₹ from paise that may have decimals (reports keep micros precision). */
export const rupeesOf = (paise: number | null | undefined) =>
  paise === null || paise === undefined ? '—' : rupeeFormat.format(paise / 100);
export const countOf = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : countFormat.format(value);
export const percentOf = (rate: number | null | undefined, digits = 2) =>
  rate === null || rate === undefined
    ? '—'
    : `${(rate * 100).toLocaleString('en-IN', { maximumFractionDigits: digits })}%`;

/** Return on ad spend: "3.25×". */
export const roasOf = (roas: number | null | undefined) =>
  roas === null || roas === undefined
    ? '—'
    : `${roas.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}×`;

/** Change versus the previous period in percent; null when there is nothing to compare with. */
export function changePercent(
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined)
    return null;
  if (previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

const DAY_MS = 86_400_000;
const shiftDay = (key: string, days: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The period of the same length just before `from`–`to` (as the API's `compare=previous`). */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const days =
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  const end = shiftDay(from, -1);
  return { from: shiftDay(end, -(days - 1)), to: end };
}

/** ISO weekdays, 1 = Monday … 7 = Sunday (report schedules). */
export const WEEKDAY_LABELS: Record<number, string> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  7: 'Sunday',
};

export const REPORT_FORMAT_LABELS: Record<ReportScheduleFormat, string> = {
  pdf: 'PDF',
  xlsx: 'Excel (XLSX)',
  csv: 'CSV',
};

/** "Every day" or "Every Monday". */
export function scheduleWhen(schedule: Pick<ReportScheduleDto, 'frequency' | 'weekday'>): string {
  return schedule.frequency === 'daily'
    ? 'Every day'
    : `Every ${WEEKDAY_LABELS[schedule.weekday] ?? 'Monday'}`;
}

/**
 * An email-report address that has not confirmed yet: waiting for the person to confirm, or the
 * confirmation email was not sent (rate limit or expired link; saving the schedule again resends).
 * Null when confirmed, or for an address not saved yet.
 */
export function recipientStatus(
  recipient: ReportScheduleRecipientDto | undefined,
): 'waiting' | 'notSent' | null {
  if (!recipient || recipient.confirmed) return null;
  return recipient.confirmEmailSent === false ? 'notSent' : 'waiting';
}

export const RECIPIENT_WAITING = 'Waiting for confirmation';
export const RECIPIENT_NOT_SENT = 'Confirmation email not sent yet';

/** True when a saved schedule has an address whose confirmation email was not sent. */
export const hasUnsentConfirmation = (schedule: Pick<ReportScheduleDto, 'recipients'>) =>
  schedule.recipients.some((recipient) => recipientStatus(recipient) === 'notSent');

export const GROUP_LABELS: Record<ReportGroupBy, string> = {
  date: 'Date',
  hour: 'Hour',
  hourOfDay: 'Hour of day',
  campaign: 'Campaign',
  ad: 'Ad',
  advertiser: 'Advertiser',
  site: 'Website or app',
  unit: 'Ad unit',
  publisher: 'Publisher',
  country: 'Country',
  state: 'State',
  city: 'City',
  pincode: 'Pincode (approximate)',
  interest: 'Interest',
  unitType: 'Unit type',
  device: 'Device',
  os: 'Operating system',
  format: 'Ad format',
  pricingModel: 'Pricing',
  channel: 'Websites / apps',
};

/**
 * The name of a report row. Interest and unit type rows are named here from their key, so
 * `none` always reads "Not matched" (plan 14 I11, V21); other rows use the API's label.
 */
export function rowLabel(groupBy: ReportGroupBy, row: { key: string; label: string }): string {
  if (groupBy === 'interest') return interestLabel(row.key);
  if (groupBy === 'unitType')
    return UNIT_TYPE_LABELS[row.key as keyof typeof UNIT_TYPE_LABELS] ?? row.label;
  // Websites or apps (plan 15 R19); a removed site keeps the API's label.
  if (groupBy === 'channel')
    return CHANNEL_LABELS[row.key as keyof typeof CHANNEL_LABELS] ?? row.label;
  return row.label;
}

/** "Updated 10:32 am · data can be 1–2 minutes behind" (RPT-05). */
export function lastUpdatedText(iso: string | null | undefined): string {
  if (!iso) return 'Waiting for the first data. Reports update every minute.';
  const time = new Date(iso).toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });
  return `Updated ${time} IST · data can be 1–2 minutes behind`;
}

/** Short date for chart axes: "8 Dec". */
export const shortDay = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
