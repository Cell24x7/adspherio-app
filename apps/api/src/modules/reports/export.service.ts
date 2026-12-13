/**
 * Report export (RPT-06, plan 09 R8): CSV or XLSX with the columns each role sees. Up to
 * EXPORT_NOW_ROWS rows are made at once; bigger exports run as a background job that stores the
 * file privately and notifies the user with a download link.
 */
import { randomUUID } from 'node:crypto';

import type { ReportGroupBy, ReportMetrics, ReportRow } from '@adspherio/shared';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';

import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';

import { getSignedUrlFor, putPrivateFile } from './export.storage';
import { PDF_MAX_ROWS, renderReportPdf } from './reportPdf';
import { runReport, type ReportQueryInput, type ReportScope } from './reports.service';

export const EXPORT_NOW_ROWS = 5_000;
const EXPORT_MAX_ROWS = 100_000;
const PAGE = 500;

type Column = { header: string; value: (row: ReportRow) => string | number | null };

const rupees = (paise: number | null) => (paise === null ? null : Math.round(paise) / 100);
const percent = (rate: number | null) => (rate === null ? null : Math.round(rate * 10_000) / 100);
const m = (pick: (row: ReportMetrics) => number | null) => (row: ReportRow) => pick(row);

const LABEL: Column = { header: 'Group', value: (row) => row.label };
const COMMON = {
  impressions: { header: 'Impressions', value: m((r) => r.impressions) },
  viewable: { header: 'Viewable impressions', value: m((r) => r.viewableImpressions) },
  clicks: { header: 'Clicks', value: m((r) => r.clicks) },
  ctr: { header: 'CTR %', value: m((r) => percent(r.ctr)) },
  invalidImpressions: {
    header: 'Invalid impressions filtered',
    value: m((r) => r.invalidImpressions),
  },
  invalidClicks: { header: 'Invalid clicks filtered', value: m((r) => r.invalidClicks) },
  requests: { header: 'Ad requests', value: m((r) => r.requests) },
  fillRate: { header: 'Fill rate %', value: m((r) => percent(r.fillRate)) },
  conversions: { header: 'Conversions', value: m((r) => r.conversions) },
  conversionValue: {
    header: 'Conversion value ₹',
    value: m((r) => rupees(r.conversionValuePaise)),
  },
} satisfies Record<string, Column>;

export const COLUMNS: Record<ReportScope['role'], Column[]> = {
  advertiser: [
    LABEL,
    COMMON.impressions,
    COMMON.viewable,
    COMMON.clicks,
    COMMON.ctr,
    { header: 'Spend ₹', value: m((r) => rupees(r.spendPaise)) },
    { header: 'Average CPM ₹', value: m((r) => rupees(r.avgCpmPaise)) },
    { header: 'Average CPC ₹', value: m((r) => rupees(r.avgCpcPaise)) },
    COMMON.conversions,
    { header: 'Conversion rate %', value: m((r) => percent(r.conversionRate)) },
    { header: 'Cost per conversion ₹', value: m((r) => rupees(r.costPerConversionPaise)) },
    COMMON.conversionValue,
    { header: 'ROAS', value: m((r) => (r.roas === null ? null : Math.round(r.roas * 100) / 100)) },
    { header: 'Video starts', value: m((r) => r.videoStarts) },
    { header: 'Watched 25%', value: m((r) => r.videoQ25) },
    { header: 'Watched 50%', value: m((r) => r.videoQ50) },
    { header: 'Watched 75%', value: m((r) => r.videoQ75) },
    { header: 'Watched 100%', value: m((r) => r.videoCompletes) },
    { header: 'Video views', value: m((r) => r.videoViews) },
    { header: 'View rate %', value: m((r) => percent(r.viewRate)) },
    { header: 'Video skips', value: m((r) => r.videoSkips) },
    COMMON.invalidImpressions,
    COMMON.invalidClicks,
  ],
  publisher: [
    LABEL,
    COMMON.requests,
    COMMON.fillRate,
    COMMON.impressions,
    COMMON.viewable,
    COMMON.clicks,
    COMMON.ctr,
    { header: 'Estimated earnings ₹', value: m((r) => rupees(r.publisherRevenuePaise)) },
    { header: 'eCPM ₹', value: m((r) => rupees(r.ecpmPaise)) },
    COMMON.invalidImpressions,
    COMMON.invalidClicks,
  ],
  admin: [
    LABEL,
    COMMON.requests,
    COMMON.fillRate,
    COMMON.impressions,
    COMMON.viewable,
    COMMON.clicks,
    COMMON.ctr,
    { header: 'Ad spend ₹', value: m((r) => rupees(r.spendPaise)) },
    { header: 'Publisher earnings ₹', value: m((r) => rupees(r.publisherRevenuePaise)) },
    { header: 'Platform revenue ₹', value: m((r) => rupees(r.platformRevenuePaise)) },
    COMMON.conversions,
    COMMON.conversionValue,
    { header: 'Video views', value: m((r) => r.videoViews) },
    COMMON.invalidImpressions,
    COMMON.invalidClicks,
  ],
};

/** All rows of a report, page by page (up to `max`). */
export async function collectRows(
  query: ReportQueryInput,
  scope: ReportScope,
  max = EXPORT_MAX_ROWS,
): Promise<{ rows: ReportRow[]; total: number }> {
  const rows: ReportRow[] = [];
  for (let page = 1; ; page += 1) {
    const result = await runReport({ ...query, compare: undefined, page, limit: PAGE }, scope);
    const total = result.meta.total;
    rows.push(...result.rows);
    if (rows.length >= Math.min(total, max) || result.rows.length === 0)
      return { rows: rows.slice(0, max), total };
  }
}

export const csvCell = (value: string | number | null) => {
  if (value === null) return '';
  const text = String(value);
  // Quote when needed; a leading = + - @ tab or carriage return is neutralised so spreadsheets
  // never run the cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) && typeof value === 'string' ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export async function buildFile(
  rows: ReportRow[],
  role: ReportScope['role'],
  format: 'csv' | 'xlsx',
): Promise<{ body: Buffer; contentType: string }> {
  const columns = COLUMNS[role];
  if (format === 'csv') {
    const lines = [
      columns.map((column) => csvCell(column.header)).join(','),
      ...rows.map((row) => columns.map((column) => csvCell(column.value(row))).join(',')),
    ];
    return {
      body: Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`),
      contentType: 'text/csv; charset=utf-8',
    };
  }
  const book = new ExcelJS.Workbook();
  book.creator = 'Adspherio';
  const sheet = book.addWorksheet('Report');
  sheet.columns = columns.map((column) => ({
    header: column.header,
    width: Math.max(12, column.header.length + 2),
  }));
  sheet.getRow(1).font = { bold: true };
  for (const row of rows) sheet.addRow(columns.map((column) => column.value(row)));
  const body = Buffer.from(await book.xlsx.writeBuffer());
  return {
    body,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

const GROUP_LABEL: Record<ReportGroupBy, string> = {
  date: 'Date',
  hour: 'Hour',
  hourOfDay: 'Hour of day',
  campaign: 'Campaign',
  ad: 'Ad',
  advertiser: 'Advertiser',
  site: 'Website',
  unit: 'Ad unit',
  unitType: 'Unit type',
  publisher: 'Publisher',
  country: 'Country',
  state: 'State',
  city: 'City',
  pincode: 'Pincode (approximate)',
  interest: 'Interest',
  device: 'Device',
  os: 'Operating system',
  format: 'Ad format',
  pricingModel: 'Pricing',
  channel: 'Websites / apps',
};

const FILTER_LABEL: [keyof ReportQueryInput, string][] = [
  ['campaignId', 'one campaign'],
  ['adId', 'one ad'],
  ['siteId', 'one website'],
  ['unitId', 'one ad unit'],
  ['goalId', 'one conversion goal'],
  ['advertiserId', 'one advertiser'],
  ['publisherId', 'one publisher'],
];

/** The name shown on reports: the business or publisher name. */
export async function accountName(scope: ReportScope): Promise<string> {
  const userId = new Types.ObjectId(scope.userId);
  if (scope.role === 'advertiser')
    return (
      (await AdvertiserProfileModel.findOne({ userId }).select('businessName').lean())
        ?.businessName ?? 'Advertiser'
    );
  if (scope.role === 'publisher')
    return (
      (await PublisherProfileModel.findOne({ userId }).select('displayName').lean())?.displayName ??
      'Publisher'
    );
  return 'Adspherio (all accounts)';
}

/** PDF report (RPX-03): totals of the whole report and its first PDF_MAX_ROWS rows. */
export async function buildPdf(
  query: ReportQueryInput,
  scope: ReportScope,
): Promise<{ body: Buffer; contentType: string }> {
  const report = { ...query, compare: undefined };
  const first = await runReport({ ...report, page: 1, limit: 1 }, scope);
  const { rows, total } = await collectRows(report, scope, PDF_MAX_ROWS);
  const body = await renderReportPdf({
    role: scope.role,
    accountName: await accountName(scope),
    groupLabel: GROUP_LABEL[query.groupBy],
    groupBy: query.groupBy,
    from: query.from,
    to: query.to,
    filters: FILTER_LABEL.filter(([key]) => query[key]).map(([, label]) => label),
    totals: first.totals,
    rows,
    totalRows: total,
  });
  return { body, contentType: 'application/pdf' };
}

export const exportFileName = (query: ReportQueryInput, format: ExportFormat) =>
  `adspherio-report-${query.groupBy}-${query.from}-to-${query.to}.${format}`;

/** Background export (R8): writes the file privately and returns its id. */
export async function exportInBackground(
  query: ReportQueryInput,
  scope: ReportScope,
  format: 'csv' | 'xlsx',
): Promise<{ exportId: string; rows: number }> {
  const { rows } = await collectRows(query, scope);
  const file = await buildFile(rows, scope.role, format);
  const exportId = `${randomUUID()}.${format}`;
  await putPrivateFile(scope.userId, exportId, file.body, file.contentType);
  return { exportId, rows: rows.length };
}

export { getSignedUrlFor };
