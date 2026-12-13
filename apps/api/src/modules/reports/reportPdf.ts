/**
 * PDF reports (RPX-03, plan 12 C14). pdfkit, A4 landscape, with the logo and the Inter font (it
 * has the ₹ sign): totals, a line chart of impressions for date reports, and the table (first
 * PDF_MAX_ROWS rows). No headless browser.
 */
import { resolve } from 'node:path';

import {
  formatINR,
  paise,
  type ReportGroupBy,
  type ReportMetrics,
  type ReportRow,
} from '@adspherio/shared';
import PDFDocument from 'pdfkit';

import type { ReportScope } from './reports.service';

export const PDF_MAX_ROWS = 1_000;

const ASSETS = resolve(process.cwd(), 'assets');
const FONT = {
  regular: `${ASSETS}/fonts/Inter-Regular.ttf`,
  semibold: `${ASSETS}/fonts/Inter-SemiBold.ttf`,
  bold: `${ASSETS}/fonts/Inter-Bold.ttf`,
};
const LOGO = `${ASSETS}/brand/adspherio-logo@2x.png`;
const NAVY = '#0B1F3A';
const BLUE = '#2563EB';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const TINT = '#F8FAFC';

const count = (value: number | null) =>
  value === null ? '–' : Math.round(value).toLocaleString('en-IN');
const money = (value: number | null) =>
  value === null ? '–' : formatINR(paise(Math.round(value)));
const pct = (value: number | null) =>
  value === null ? '–' : `${(value * 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const times = (value: number | null) =>
  value === null ? '–' : `${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}×`;

type Cell = { header: string; value: (row: ReportMetrics) => string };

const TABLE: Record<ReportScope['role'], Cell[]> = {
  advertiser: [
    { header: 'Impressions', value: (r) => count(r.impressions) },
    { header: 'Clicks', value: (r) => count(r.clicks) },
    { header: 'CTR', value: (r) => pct(r.ctr) },
    { header: 'Spend', value: (r) => money(r.spendPaise) },
    { header: 'Conversions', value: (r) => count(r.conversions) },
    { header: 'Cost / conversion', value: (r) => money(r.costPerConversionPaise) },
    { header: 'ROAS', value: (r) => times(r.roas) },
  ],
  publisher: [
    { header: 'Ad requests', value: (r) => count(r.requests) },
    { header: 'Fill rate', value: (r) => pct(r.fillRate) },
    { header: 'Impressions', value: (r) => count(r.impressions) },
    { header: 'Clicks', value: (r) => count(r.clicks) },
    { header: 'CTR', value: (r) => pct(r.ctr) },
    { header: 'Earnings', value: (r) => money(r.publisherRevenuePaise) },
    { header: 'eCPM', value: (r) => money(r.ecpmPaise) },
  ],
  admin: [
    { header: 'Impressions', value: (r) => count(r.impressions) },
    { header: 'Clicks', value: (r) => count(r.clicks) },
    { header: 'CTR', value: (r) => pct(r.ctr) },
    { header: 'Ad spend', value: (r) => money(r.spendPaise) },
    { header: 'Publisher earnings', value: (r) => money(r.publisherRevenuePaise) },
    { header: 'Platform revenue', value: (r) => money(r.platformRevenuePaise) },
    { header: 'Conversions', value: (r) => count(r.conversions) },
  ],
};

/** The four total cards of a role, as drawn in the PDF. */
export function pdfSummary(
  totals: ReportMetrics,
  role: ReportScope['role'],
): { label: string; value: string }[] {
  const cards: Record<ReportScope['role'], [string, string][]> = {
    advertiser: [
      ['Impressions', count(totals.impressions)],
      ['Clicks', count(totals.clicks)],
      ['Spend', money(totals.spendPaise)],
      ['Conversions', count(totals.conversions)],
    ],
    publisher: [
      ['Impressions', count(totals.impressions)],
      ['Clicks', count(totals.clicks)],
      ['Estimated earnings', money(totals.publisherRevenuePaise)],
      ['eCPM', money(totals.ecpmPaise)],
    ],
    admin: [
      ['Impressions', count(totals.impressions)],
      ['Ad spend', money(totals.spendPaise)],
      ['Publisher earnings', money(totals.publisherRevenuePaise)],
      ['Platform revenue', money(totals.platformRevenuePaise)],
    ],
  };
  return cards[role].map(([label, value]) => ({ label, value }));
}

export interface ReportPdfInput {
  role: ReportScope['role'];
  accountName: string;
  groupLabel: string;
  groupBy: ReportGroupBy;
  from: string;
  to: string;
  filters: string[];
  totals: ReportMetrics;
  rows: ReportRow[];
  /** Rows in the whole report (more than `rows` when cut). */
  totalRows: number;
  generatedAt?: Date;
}

const ist = (date: Date) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Renders the report and resolves with the PDF bytes. */
export function renderReportPdf(input: ReportPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 40,
    info: {
      Title: `Adspherio report ${input.from} to ${input.to}`,
      Author: 'Adspherio',
      // The total cards as text, so search and tests can read them.
      Subject: pdfSummary(input.totals, input.role)
        .map((card) => `${card.label}: ${card.value}`)
        .join(' | '),
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolveDone, reject) => {
    doc.on('end', () => resolveDone(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('regular', FONT.regular);
  doc.registerFont('semibold', FONT.semibold);
  doc.registerFont('bold', FONT.bold);

  const left = 40;
  const right = doc.page.width - 40;
  const width = right - left;
  const bottom = doc.page.height - 50;

  // Header
  doc.image(LOGO, left, 36, { width: 130 });
  doc.font('bold').fontSize(16).fillColor(NAVY);
  doc.text('Performance report', left, 38, { width, align: 'right' });
  doc.font('regular').fontSize(9).fillColor(MUTED);
  doc.text(input.accountName, left, 60, { width, align: 'right' });
  doc.text(`${input.from} to ${input.to} (IST) · By ${input.groupLabel.toLowerCase()}`, {
    width,
    align: 'right',
  });
  if (input.filters.length)
    doc.text(`Filters: ${input.filters.join(', ')}`, { width, align: 'right' });
  let y = Math.max(doc.y, 92) + 10;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(LINE).lineWidth(1).stroke();
  y += 14;

  // Total cards
  const cards = pdfSummary(input.totals, input.role);
  const gap = 12;
  const cardWidth = (width - gap * (cards.length - 1)) / cards.length;
  cards.forEach((card, index) => {
    const x = left + index * (cardWidth + gap);
    doc.roundedRect(x, y, cardWidth, 52, 6).fill(TINT);
    doc
      .font('regular')
      .fontSize(8)
      .fillColor(MUTED)
      .text(card.label.toUpperCase(), x + 12, y + 10);
    doc
      .font('bold')
      .fontSize(15)
      .fillColor(NAVY)
      .text(card.value, x + 12, y + 24, {
        width: cardWidth - 24,
      });
  });
  y += 70;

  // Line chart of impressions by date
  const points =
    input.groupBy === 'date' ? [...input.rows].sort((a, b) => (a.key < b.key ? -1 : 1)) : [];
  if (points.length >= 2) {
    const chartHeight = 110;
    const max = Math.max(1, ...points.map((row) => row.impressions));
    doc.font('semibold').fontSize(9).fillColor(NAVY).text('Impressions by day', left, y);
    y += 16;
    doc.rect(left, y, width, chartHeight).strokeColor(LINE).lineWidth(0.5).stroke();
    const step = width / (points.length - 1);
    points.forEach((row, index) => {
      const px = left + index * step;
      const py = y + chartHeight - (row.impressions / max) * (chartHeight - 10);
      if (index === 0) doc.moveTo(px, py);
      else doc.lineTo(px, py);
    });
    doc.strokeColor(BLUE).lineWidth(1.5).stroke();
    doc.font('regular').fontSize(7).fillColor(MUTED);
    doc.text(count(max), left + 4, y + 3);
    doc.text(points[0]?.key ?? '', left, y + chartHeight + 3);
    doc.text(points.at(-1)?.key ?? '', left, y + chartHeight + 3, { width, align: 'right' });
    y += chartHeight + 22;
  }

  // Table
  const cells = TABLE[input.role];
  const labelWidth = 220;
  const cellWidth = (width - labelWidth) / cells.length;
  const tableHeader = () => {
    doc.rect(left, y, width, 20).fill(TINT);
    doc.font('semibold').fontSize(7.5).fillColor(MUTED);
    doc.text(input.groupLabel.toUpperCase(), left + 6, y + 6, { width: labelWidth - 12 });
    cells.forEach((cell, index) => {
      doc.text(cell.header.toUpperCase(), left + labelWidth + index * cellWidth, y + 6, {
        width: cellWidth - 6,
        align: 'right',
      });
    });
    y += 24;
  };
  const row = (label: string, metrics: ReportMetrics, strong = false) => {
    if (y > bottom - 16) {
      doc.addPage();
      y = 40;
      tableHeader();
    }
    doc
      .font(strong ? 'semibold' : 'regular')
      .fontSize(8)
      .fillColor(NAVY);
    doc.text(clip(label, 48), left + 6, y, { width: labelWidth - 12, lineBreak: false });
    cells.forEach((cell, index) => {
      doc.text(cell.value(metrics), left + labelWidth + index * cellWidth, y, {
        width: cellWidth - 6,
        align: 'right',
        lineBreak: false,
      });
    });
    y += 14;
    doc
      .moveTo(left, y - 3)
      .lineTo(right, y - 3)
      .strokeColor(LINE)
      .lineWidth(0.5)
      .stroke();
  };
  tableHeader();
  for (const item of input.rows) row(item.label, item);
  row('Total', input.totals, true);

  // Notes
  const notes = [
    `Generated ${ist(input.generatedAt ?? new Date())} IST. Amounts in Indian rupees.`,
    ...(input.totalRows > input.rows.length
      ? [
          `Showing the first ${input.rows.length.toLocaleString('en-IN')} of ${input.totalRows.toLocaleString('en-IN')} rows. Download CSV or Excel for all rows. The total covers all rows.`,
        ]
      : []),
    ...(input.groupBy === 'pincode'
      ? ['Pincodes are approximate (from the network address).']
      : []),
    ...(input.groupBy === 'interest'
      ? [
          "Interests come from the website's categories and each page's topic, never from the visitor.",
        ]
      : []),
  ];
  if (y > bottom - 30) {
    doc.addPage();
    y = 40;
  }
  doc
    .font('regular')
    .fontSize(7.5)
    .fillColor(MUTED)
    .text(notes.join('\n'), left, y + 8, { width });

  doc.end();
  return done;
}
