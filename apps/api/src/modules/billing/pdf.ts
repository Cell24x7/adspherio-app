/**
 * Invoice and credit note PDFs (WAL-04, plan 04 M7). pdfkit, A4, with the logo and the Inter
 * font (it has the ₹ sign). Assets are read from `apps/api/assets` (the working directory).
 */
import { resolve } from 'node:path';

import { amountInWords, formatINR, paise, stateByGstCode } from '@adspherio/shared';
import PDFDocument from 'pdfkit';

import type { CreditNote } from './creditNote.model';
import type { Invoice } from './invoice.model';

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

type Party = Invoice['seller'];
type Document_ =
  (Invoice & { kind: 'invoice' }) | (CreditNote & { kind: 'credit_note'; invoiceNumber: string });

const money = (value: number) => formatINR(paise(value));
const ist = (date: Date) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
const stateLabel = (gstCode: string) =>
  `${stateByGstCode(gstCode)?.name ?? 'Unknown'} (${gstCode})`;

function partyLines(party: Party): string[] {
  const address = party.address;
  return [
    address.line1,
    ...(address.line2 ? [address.line2] : []),
    `${address.city} ${address.pincode}`,
    `State: ${stateLabel(party.gstStateCode)}`,
    party.gstin ? `GSTIN: ${party.gstin}` : 'GSTIN: Unregistered',
    ...(party.email ? [party.email] : []),
  ];
}

export interface PdfExtras {
  supportEmail: string;
  supportPhone: string;
  companyPan?: string | null;
}

/** Renders the PDF and resolves with its bytes. */
export function renderBillingPdf(document: Document_, extras: PdfExtras): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    info: {
      Title: `${document.kind === 'invoice' ? 'Tax invoice' : 'Credit note'} ${document.number}`,
      Author: document.seller.name,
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

  // Header: logo and title
  doc.image(LOGO, left, 40, { width: 150 });
  const title = document.kind === 'invoice' ? 'TAX INVOICE' : 'CREDIT NOTE';
  doc.font('bold').fontSize(18).fillColor(NAVY).text(title, left, 42, { width, align: 'right' });
  doc.font('regular').fontSize(9).fillColor(MUTED);
  doc.text(`No. ${document.number}`, left, 66, { width, align: 'right' });
  doc.text(`Date: ${ist(document.issuedAt)}`, { width, align: 'right' });
  doc.text(`Financial year: ${document.financialYear}`, { width, align: 'right' });
  if (document.kind === 'credit_note')
    doc.text(`Against invoice: ${document.invoiceNumber}`, { width, align: 'right' });
  doc.moveTo(left, 120).lineTo(right, 120).strokeColor(LINE).lineWidth(1).stroke();

  // Seller and buyer
  const columnWidth = (width - 20) / 2;
  const blockTop = 132;
  doc.font('semibold').fontSize(8).fillColor(MUTED).text('FROM', left, blockTop);
  doc
    .font('bold')
    .fontSize(11)
    .fillColor(NAVY)
    .text(document.seller.name, left, blockTop + 12, { width: columnWidth });
  doc
    .font('regular')
    .fontSize(9)
    .fillColor(NAVY)
    .text(
      [
        ...partyLines(document.seller),
        ...(extras.companyPan ? [`PAN: ${extras.companyPan}`] : []),
      ].join('\n'),
      { width: columnWidth, lineGap: 1 },
    );
  const sellerBottom = doc.y;
  const buyerLeft = left + columnWidth + 20;
  doc.font('semibold').fontSize(8).fillColor(MUTED).text('BILL TO', buyerLeft, blockTop);
  doc
    .font('bold')
    .fontSize(11)
    .fillColor(NAVY)
    .text(document.buyer.name, buyerLeft, blockTop + 12, { width: columnWidth });
  doc
    .font('regular')
    .fontSize(9)
    .fillColor(NAVY)
    .text(partyLines(document.buyer).join('\n'), { width: columnWidth, lineGap: 1 });
  const buyerBottom = doc.y;

  let y = Math.max(sellerBottom, buyerBottom) + 14;
  doc
    .font('regular')
    .fontSize(9)
    .fillColor(MUTED)
    .text(
      `Place of supply: ${stateLabel(document.placeOfSupply)}    ·    Reverse charge: No`,
      left,
      y,
    );
  y += 22;

  // Lines table
  const cols = { no: left, description: left + 26, sac: right - 190, amount: right - 100 };
  doc.rect(left, y, width, 22).fill('#F8FAFC');
  doc.font('semibold').fontSize(8).fillColor(MUTED);
  doc.text('#', cols.no + 6, y + 7);
  doc.text('DESCRIPTION', cols.description, y + 7);
  doc.text('SAC', cols.sac, y + 7);
  doc.text('TAXABLE VALUE', cols.amount, y + 7, { width: 100, align: 'right' });
  y += 28;
  doc.font('regular').fontSize(9).fillColor(NAVY);
  document.lines.forEach((line, index) => {
    doc.text(String(index + 1), cols.no + 6, y);
    doc.text(line.description, cols.description, y, { width: cols.sac - cols.description - 10 });
    const rowBottom = doc.y;
    doc.text(line.sacCode, cols.sac, y);
    doc.text(money(line.taxablePaise), cols.amount, y, { width: 100, align: 'right' });
    y = Math.max(rowBottom, y + 12) + 8;
  });
  doc.moveTo(left, y).lineTo(right, y).strokeColor(LINE).stroke();
  y += 10;

  // Totals
  const rate = document.gstRateBps / 100;
  const totals: [string, number, boolean?][] = [['Taxable value', document.taxablePaise]];
  if (document.igstPaise > 0 || (document.cgstPaise === 0 && document.sgstPaise === 0))
    totals.push([`IGST @ ${rate}%`, document.igstPaise]);
  else
    totals.push(
      [`CGST @ ${rate / 2}%`, document.cgstPaise],
      [`SGST @ ${rate / 2}%`, document.sgstPaise],
    );
  totals.push([document.kind === 'invoice' ? 'Total' : 'Total credit', document.totalPaise, true]);
  for (const [label, value, strong] of totals) {
    doc
      .font(strong ? 'bold' : 'regular')
      .fontSize(strong ? 11 : 9)
      .fillColor(NAVY);
    doc.text(label, right - 260, y, { width: 150, align: 'right' });
    doc.text(money(value), right - 100, y, { width: 100, align: 'right' });
    y += strong ? 18 : 14;
  }
  y += 6;
  doc
    .font('semibold')
    .fontSize(9)
    .fillColor(NAVY)
    .text('Amount in words: ', left, y, { continued: true })
    .font('regular')
    .text(
      document.kind === 'invoice'
        ? document.amountInWords
        : amountInWords(paise(document.totalPaise)),
    );
  y = doc.y + 10;
  if (document.kind === 'credit_note') {
    doc
      .font('regular')
      .fontSize(9)
      .fillColor(NAVY)
      .text(`Reason: ${document.reason}`, left, y, { width });
    y = doc.y + 10;
  }
  if (document.kind === 'invoice') {
    doc
      .font('regular')
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(
        'Payment received in full online. The amount is credited to your Adspherio wallet as prepaid advertising credit.',
        left,
        y,
        { width },
      );
  }

  // Footer (the bottom margin is lifted so it never spills onto a second page)
  doc.page.margins.bottom = 0;
  const footerY = doc.page.height - 64;
  doc.moveTo(left, footerY).lineTo(right, footerY).strokeColor(LINE).stroke();
  doc.font('regular').fontSize(8).fillColor(MUTED);
  doc.text(
    'This is a computer-generated document and does not need a signature.',
    left,
    footerY + 8,
    { width: width - 120, lineBreak: false },
  );
  doc.text(`Questions: ${extras.supportEmail} · ${extras.supportPhone}`, left, footerY + 20, {
    width: width - 120,
    lineBreak: false,
  });
  doc.fillColor(BLUE).text('adspherio.com', right - 120, footerY + 8, {
    width: 120,
    align: 'right',
    lineBreak: false,
  });

  doc.end();
  return done;
}

/** File name for downloads and email attachments. */
export function billingFileName(kind: 'invoice' | 'credit_note', number: string): string {
  return `${kind === 'invoice' ? 'Invoice' : 'CreditNote'}-${number.replace(/[^\w-]+/g, '-')}.pdf`;
}
