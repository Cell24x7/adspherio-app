/**
 * Publisher statements (PAY-05, plan 10 P6): a PDF per payout and a monthly earnings statement,
 * with the logo. pdfkit, A4, Inter (it has the ₹ sign), like the invoices.
 */
import { resolve } from 'node:path';

import { MICROS_PER_PAISE, formatINR, paise } from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import PDFDocument from 'pdfkit';

import { env } from '@/config/env';
import { notFound } from '@/lib/errors';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { getSettings } from '@/modules/settings/settings.service';
import { SiteModel } from '@/modules/sites/site.model';

import { PayoutModel } from './payout.model';

const ASSETS = resolve(process.cwd(), 'assets');
const FONT = {
  regular: `${ASSETS}/fonts/Inter-Regular.ttf`,
  bold: `${ASSETS}/fonts/Inter-Bold.ttf`,
};
const LOGO = `${ASSETS}/brand/adspherio-logo@2x.png`;
const NAVY = '#0B1F3A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const money = (value: number) => formatINR(paise(Math.round(value)));
const METHOD = { bank_transfer: 'Bank transfer', upi: 'UPI' } as const;

function render(build: (doc: PDFKit.PDFDocument) => void, title: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    info: { Title: title, Author: 'Adspherio' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolveDone, reject) => {
    doc.on('end', () => resolveDone(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('regular', FONT.regular);
  doc.registerFont('bold', FONT.bold);
  build(doc);
  doc.end();
  return done;
}

function row(doc: PDFKit.PDFDocument, y: number, label: string, value: string, bold = false) {
  doc
    .font(bold ? 'bold' : 'regular')
    .fontSize(10)
    .fillColor(NAVY);
  doc.text(label, 40, y, { width: 300 });
  doc.text(value, 340, y, { width: 215, align: 'right' });
  doc
    .moveTo(40, y + 16)
    .lineTo(555, y + 16)
    .strokeColor(LINE)
    .stroke();
}

/** PDF for one payout (period, gross, TDS, net, method, UTR, status). */
export async function payoutStatementPdf(
  payoutId: string,
  publisherId?: string,
): Promise<{ body: Buffer; fileName: string }> {
  const payout = await PayoutModel.findById(payoutId).lean();
  if (!payout || (publisherId && payout.publisherId.toString() !== publisherId))
    throw notFound('Payout not found');
  const periods = (await PublisherEarningModel.distinct('month', { payoutId: payout._id }))
    .map(String)
    .sort();
  const lines: [string, string, boolean?][] = [
    ['Payout month', payout.month],
    ['Earnings periods', periods.join(', ') || payout.month],
    ['Gross earnings', money(payout.grossPaise)],
    ['TDS withheld', `− ${money(payout.tdsPaise)}`],
    ['Net paid', money(payout.netPaise), true],
    ['Method', `${METHOD[payout.method]} · ${payout.destination.masked}`],
    ['Status', payout.status.replace('_', ' ')],
    ['UTR / reference', payout.utr ?? '—'],
    [
      'Paid on',
      payout.paidAt ? payout.paidAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—',
    ],
  ];
  const body = await renderPayout(payout.publisherId, lines, payout.month);
  return { body, fileName: `adspherio-payout-${payout.month}.pdf` };
}

async function renderPayout(
  publisherId: Types.ObjectId,
  lines: [string, string, boolean?][],
  month: string,
): Promise<Buffer> {
  const [company, profile] = await Promise.all([
    getSettings('company'),
    PublisherProfileModel.findOne({ userId: publisherId }).select('displayName address').lean(),
  ]);
  return render((doc) => {
    drawHeader(doc, 'Payout statement', company.legalName, profile);
    let y = 200;
    for (const [label, value, bold] of lines) {
      row(doc, y, label, value, bold);
      y += 24;
    }
    doc
      .font('regular')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        'TDS is withheld under the Income-tax Act at the rate set by Adspherio. Use the yearly TDS summary when filing your return.',
        40,
        y + 16,
        { width: 515 },
      );
  }, `Payout statement ${month}`);
}

type ProfileForPdf = {
  displayName?: string | null;
  address?: { line1: string; line2?: string | null; city: string; pincode: string } | null;
} | null;

function drawHeader(
  doc: PDFKit.PDFDocument,
  title: string,
  legalName: string,
  profile: ProfileForPdf,
) {
  doc.image(LOGO, 40, 40, { width: 150 });
  doc
    .font('bold')
    .fontSize(18)
    .fillColor(NAVY)
    .text(title, 300, 44, { width: 255, align: 'right' });
  doc
    .font('regular')
    .fontSize(9)
    .fillColor(MUTED)
    .text(legalName, 300, 70, { width: 255, align: 'right' });
  doc.text(`Questions: ${env.SUPPORT_EMAIL}`, 300, 82, { width: 255, align: 'right' });
  doc.moveTo(40, 110).lineTo(555, 110).strokeColor(LINE).stroke();
  doc.font('bold').fontSize(10).fillColor(NAVY).text('Publisher', 40, 124);
  doc
    .font('regular')
    .fontSize(10)
    .fillColor(NAVY)
    .text(profile?.displayName ?? 'Publisher', 40, 138);
  if (profile?.address) {
    const a = profile.address;
    doc
      .fillColor(MUTED)
      .text([a.line1, a.line2, `${a.city} ${a.pincode}`].filter(Boolean).join(', '), 40, 152, {
        width: 300,
      });
  }
}

/** Monthly earnings statement: one line per website per day, with totals. */
export async function monthlyStatementPdf(
  publisherId: string,
  month: string,
): Promise<{ body: Buffer; fileName: string }> {
  const id = new Types.ObjectId(publisherId);
  const rows = await PublisherEarningModel.find({ publisherId: id, month })
    .sort({ date: 1 })
    .lean();
  if (rows.length === 0) throw notFound('No earnings in this month');
  const sites = await SiteModel.find({ _id: trusted({ $in: rows.map((row) => row.siteId) }) })
    .select('domain')
    .lean()
    .catch(() => []);
  const [company, profile] = await Promise.all([
    getSettings('company'),
    PublisherProfileModel.findOne({ userId: id }).select('displayName address').lean(),
  ]);
  const domainOf = (siteId: Types.ObjectId) =>
    sites.find((site) => site._id.equals(siteId))?.domain ?? 'Removed website';
  const final = (row: (typeof rows)[number]) =>
    row.finalEarningPaise ??
    Math.max(0, (row.estimatedEarningMicros - row.invalidDeductionMicros) / MICROS_PER_PAISE);
  const body = await render((doc) => {
    drawHeader(doc, `Earnings ${month}`, company.legalName, profile);
    let y = 196;
    const head = () => {
      doc.font('bold').fontSize(9).fillColor(MUTED);
      doc.text('Date', 40, y, { width: 70 });
      doc.text('Website', 110, y, { width: 170 });
      doc.text('Ad revenue', 280, y, { width: 90, align: 'right' });
      doc.text('Deduction', 370, y, { width: 80, align: 'right' });
      doc.text('Earnings', 450, y, { width: 105, align: 'right' });
      y += 18;
    };
    head();
    let totalGross = 0;
    let totalDeducted = 0;
    let total = 0;
    for (const row of rows) {
      if (y > 760) {
        doc.addPage();
        y = 50;
        head();
      }
      const gross = row.grossRevenueMicros / MICROS_PER_PAISE;
      const deducted = row.invalidDeductionMicros / MICROS_PER_PAISE;
      totalGross += gross;
      totalDeducted += deducted;
      total += final(row);
      doc.font('regular').fontSize(9).fillColor(NAVY);
      doc.text(row.date, 40, y, { width: 70 });
      doc.text(domainOf(row.siteId), 110, y, { width: 170, ellipsis: true });
      doc.text(money(gross), 280, y, { width: 90, align: 'right' });
      doc.text(deducted ? `− ${money(deducted)}` : '—', 370, y, { width: 80, align: 'right' });
      doc.text(money(final(row)), 450, y, { width: 105, align: 'right' });
      y += 16;
    }
    doc
      .moveTo(40, y + 2)
      .lineTo(555, y + 2)
      .strokeColor(LINE)
      .stroke();
    doc.font('bold').fontSize(10).fillColor(NAVY);
    doc.text('Total', 40, y + 8, { width: 230 });
    doc.text(money(totalGross), 280, y + 8, { width: 90, align: 'right' });
    doc.text(totalDeducted ? `− ${money(totalDeducted)}` : '—', 370, y + 8, {
      width: 80,
      align: 'right',
    });
    doc.text(money(total), 450, y + 8, { width: 105, align: 'right' });
    doc
      .font('regular')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        'Ad revenue is what advertisers paid for valid traffic on your sites; your earnings are your share after the commission. Deductions are invalid traffic found in review. Earnings are estimates until the month is finalised.',
        40,
        y + 32,
        { width: 515 },
      );
  }, `Earnings statement ${month}`);
  return { body, fileName: `adspherio-earnings-${month}.pdf` };
}
