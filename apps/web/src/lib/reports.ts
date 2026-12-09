/**
 * Reports in the web app (RPT-01..06): the query hook, formatters and labels shared by the report
 * pages, dashboards and campaign detail. Reports refresh every 60 seconds (RPT-05).
 */
import type { ReportGroupBy, ReportQuery, ReportResult } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';

export const REFRESH_MS = 60_000;

export const reportKeys = {
  all: ['reports'] as const,
  one: (query: ReportQuery) => ['reports', query] as const,
};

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

export const GROUP_LABELS: Record<ReportGroupBy, string> = {
  date: 'Date',
  hour: 'Hour',
  hourOfDay: 'Hour of day',
  campaign: 'Campaign',
  ad: 'Ad',
  advertiser: 'Advertiser',
  site: 'Website',
  unit: 'Ad unit',
  publisher: 'Publisher',
  country: 'Country',
  state: 'State',
  city: 'City',
  device: 'Device',
  os: 'Operating system',
  format: 'Ad format',
  pricingModel: 'Pricing',
};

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
