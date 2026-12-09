/** Invoice PDFs, delivery and lists (WAL-04, ADM-07). */
import {
  buildPageMeta,
  endOfIstDay,
  formatINR,
  formatIST,
  paise,
  startOfIstDay,
  type InvoiceItem,
  type PageMeta,
} from '@adspherio/shared';
import { Types, trusted, type QueryFilter } from 'mongoose';

import { env } from '@/config/env';
import { notFound } from '@/lib/errors';
import { putObject, signedDownloadUrl } from '@/lib/storage';
import { sendEmail } from '@/modules/email/email.service';
import { getSettings, supportContact } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { CreditNoteModel, type CreditNote } from './creditNote.model';
import { InvoiceModel, type Invoice } from './invoice.model';
import { billingFileName, renderBillingPdf } from './pdf';

export type BillingKind = 'invoice' | 'credit_note';

async function loadDocument(kind: BillingKind, id: string) {
  if (!Types.ObjectId.isValid(id)) throw notFound('Document not found');
  if (kind === 'invoice') {
    const invoice = await InvoiceModel.findById(id).lean<Invoice>();
    return invoice ? { kind, doc: invoice } : null;
  }
  const note = await CreditNoteModel.findById(id).lean<CreditNote>();
  return note ? { kind, doc: note } : null;
}

/** Makes the PDF once and stores it in the private bucket; returns its storage key. */
export async function ensurePdf(
  kind: BillingKind,
  id: string,
): Promise<{ key: string; fileName: string; doc: Invoice | CreditNote }> {
  const found = await loadDocument(kind, id);
  if (!found) throw notFound('Document not found');
  const { doc } = found;
  const fileName = billingFileName(kind, doc.number);
  if (doc.pdf?.key) return { key: doc.pdf.key, fileName, doc };

  const [support, company] = await Promise.all([supportContact(), getSettings('company')]);
  const extras = {
    supportEmail: support.email,
    supportPhone: support.phone,
    companyPan: company.pan,
  };
  let bytes: Buffer;
  if (kind === 'invoice') {
    bytes = await renderBillingPdf({ ...(doc as Invoice), kind: 'invoice' }, extras);
  } else {
    const note = doc as CreditNote;
    const invoice = await InvoiceModel.findById(note.invoiceId).select('number').lean();
    bytes = await renderBillingPdf(
      { ...note, kind: 'credit_note', invoiceNumber: invoice?.number ?? '' },
      extras,
    );
  }
  const key = `billing/${kind === 'invoice' ? 'invoices' : 'credit-notes'}/${doc.financialYear}/${fileName}`;
  await putObject('private', key, bytes, 'application/pdf');
  const pdf = { bucket: 'private', key, mime: 'application/pdf', bytes: bytes.length };
  if (kind === 'invoice') await InvoiceModel.updateOne({ _id: doc._id }, { $set: { pdf } });
  else await CreditNoteModel.updateOne({ _id: doc._id }, { $set: { pdf } });
  return { key, fileName, doc };
}

/** Billing job: PDF, then the receipt email with the PDF attached (once per document). */
export async function deliverDocument(kind: BillingKind, id: string): Promise<void> {
  const { key, fileName, doc } = await ensurePdf(kind, id);
  const user = await UserModel.findById(doc.advertiserId).select('name email').lean();
  if (!user) return;
  const attachment = {
    filename: fileName,
    bucket: 'private' as const,
    key,
    contentType: 'application/pdf',
  };
  if (kind === 'invoice') {
    const invoice = doc as Invoice;
    await sendEmail({
      template: 'payment_receipt',
      to: user.email,
      props: {
        name: user.name,
        credit: formatINR(paise(invoice.taxablePaise)),
        gst: formatINR(paise(invoice.cgstPaise + invoice.sgstPaise + invoice.igstPaise)),
        total: formatINR(paise(invoice.totalPaise)),
        invoiceNumber: invoice.number,
        paidOn: formatIST(invoice.issuedAt, 'datetime'),
        walletUrl: `${env.WEB_APP_URL}/advertiser/wallet`,
      },
      attachments: [attachment],
      related: { type: 'invoice', id: invoice._id },
    });
  } else {
    const note = doc as CreditNote;
    await sendEmail({
      template: 'notification',
      to: user.email,
      props: {
        name: user.name,
        title: `Credit note ${note.number}`,
        paragraphs: [
          `We issued a credit note for your refund of ${formatINR(paise(note.totalPaise))}. It is attached as a PDF.`,
        ],
        details: [
          { label: 'Credit note', value: note.number },
          { label: 'Amount', value: formatINR(paise(note.totalPaise)) },
        ],
      },
      attachments: [attachment],
      related: { type: 'creditNote', id: note._id },
    });
  }
}

/** 5-minute download link. `ownerId` limits it to the advertiser's own documents. */
export async function downloadUrl(
  kind: BillingKind,
  id: string,
  ownerId?: string,
): Promise<{ url: string; fileName: string }> {
  const found = await loadDocument(kind, id);
  if (!found || (ownerId && found.doc.advertiserId.toString() !== ownerId))
    throw notFound('Document not found');
  const { key, fileName } = await ensurePdf(kind, id);
  return { url: await signedDownloadUrl('private', key, 300, fileName), fileName };
}

export interface InvoiceFilter {
  page: number;
  limit: number;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  advertiserId?: string | undefined;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function listInvoices(
  filter: InvoiceFilter,
): Promise<{ items: InvoiceItem[]; meta: PageMeta }> {
  const query: QueryFilter<Invoice> = {};
  if (filter.advertiserId) query.advertiserId = new Types.ObjectId(filter.advertiserId);
  if (filter.q) {
    const pattern = new RegExp(escapeRegex(filter.q), 'i');
    query.$or = [
      { number: trusted({ $regex: pattern }) },
      { 'buyer.name': trusted({ $regex: pattern }) },
      { 'buyer.gstin': trusted({ $regex: pattern }) },
    ];
  }
  if (filter.from || filter.to) {
    query.issuedAt = trusted({
      ...(filter.from ? { $gte: startOfIstDay(new Date(`${filter.from}T12:00:00+05:30`)) } : {}),
      ...(filter.to ? { $lte: endOfIstDay(new Date(`${filter.to}T12:00:00+05:30`)) } : {}),
    });
  }
  const [rows, total] = await Promise.all([
    InvoiceModel.find(query)
      .sort({ issuedAt: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<Invoice[]>(),
    InvoiceModel.countDocuments(query),
  ]);
  return {
    items: rows.map((row) => ({
      id: row._id.toString(),
      number: row.number,
      issuedAt: row.issuedAt.toISOString(),
      taxablePaise: row.taxablePaise,
      cgstPaise: row.cgstPaise,
      sgstPaise: row.sgstPaise,
      igstPaise: row.igstPaise,
      totalPaise: row.totalPaise,
      buyerName: row.buyer.name,
      advertiserId: row.advertiserId.toString(),
    })),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}
