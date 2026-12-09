/**
 * GST invoices and credit notes (WAL-04, plan 04 M6/M12).
 * Numbers come from `counters` inside the caller's transaction, so a number is used only when
 * the payment (or refund) really commits: the series has no gaps.
 */
import {
  amountInWords,
  calculateGst,
  financialYear,
  missingInvoiceDetails,
  paise,
  stateByCode,
  type CompanySettings,
} from '@adspherio/shared';
import type { Types } from 'mongoose';
import { type ClientSession } from 'mongoose';

import { serviceUnavailable } from '@/lib/errors';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { CounterModel } from './counter.model';
import { CreditNoteModel, type CreditNote } from './creditNote.model';
import { InvoiceModel, type Invoice } from './invoice.model';

export const INVOICE_LINE_DESCRIPTION = 'Prepaid advertising credit (Adspherio wallet top-up)';

/** Company details, or 503 while the invoice details are incomplete (plan 04, M8). */
export async function invoiceReadyCompany(): Promise<
  CompanySettings & {
    address: NonNullable<CompanySettings['address']>;
    gstin: string;
    stateCode: string;
    sacCode: string;
  }
> {
  const company = await getSettings('company');
  if (missingInvoiceDetails(company).length) {
    throw serviceUnavailable(
      'Payments are not open yet: the company invoice details are not complete',
    );
  }
  return company as never;
}

export function gstCodeOf(stateCode: string): string {
  const state = stateByCode(stateCode);
  if (!state) throw new Error(`Unknown state ${stateCode}`);
  return state.gstCode;
}

/** Next number of a series in the transaction, e.g. ADS/2026-27/000042. */
async function nextNumber(
  series: 'invoice' | 'credit_note',
  prefix: string,
  fy: string,
  session: ClientSession,
) {
  const counter = await CounterModel.findOneAndUpdate(
    { _id: `${series}:${fy}` },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, session },
  ).lean();
  const sequence = counter.seq;
  return { sequence, number: `${prefix}/${fy}/${String(sequence).padStart(6, '0')}` };
}

function sellerOf(company: Awaited<ReturnType<typeof invoiceReadyCompany>>) {
  return {
    name: company.legalName,
    address: { ...company.address, countryCode: 'IN' },
    gstin: company.gstin,
    gstStateCode: gstCodeOf(company.stateCode),
    ...(company.email ? { email: company.email } : {}),
  };
}

async function buyerOf(advertiserId: Types.ObjectId, session?: ClientSession) {
  const [profile, user] = await Promise.all([
    AdvertiserProfileModel.findOne({ userId: advertiserId })
      .session(session ?? null)
      .lean(),
    UserModel.findById(advertiserId)
      .select('name email')
      .session(session ?? null)
      .lean(),
  ]);
  if (!profile || !user) throw new Error(`Advertiser ${advertiserId.toString()} has no profile`);
  return {
    name: profile.businessName,
    address: {
      line1: profile.address.line1,
      ...(profile.address.line2 ? { line2: profile.address.line2 } : {}),
      city: profile.address.city,
      stateCode: profile.address.stateCode,
      pincode: profile.address.pincode,
      countryCode: 'IN',
    },
    ...(profile.gstin ? { gstin: profile.gstin } : {}),
    gstStateCode: gstCodeOf(profile.address.stateCode),
    email: user.email,
  };
}

export interface PaidOrder {
  _id: Types.ObjectId;
  advertiserId: Types.ObjectId;
  creditPaise: number;
  totalPaise: number;
  gst: { rateBps: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
}

/** Makes the invoice of a captured top-up, in the payment's transaction. */
export async function createInvoiceForPayment(
  order: PaidOrder,
  issuedAt: Date,
  session: ClientSession,
): Promise<Invoice> {
  const existing = await InvoiceModel.findOne({ paymentOrderId: order._id })
    .session(session)
    .lean<Invoice>();
  if (existing) return existing;
  const company = await invoiceReadyCompany();
  const fy = financialYear(issuedAt);
  const { sequence, number } = await nextNumber('invoice', company.invoicePrefix, fy, session);
  const buyer = await buyerOf(order.advertiserId, session);
  const [invoice] = await InvoiceModel.create(
    [
      {
        number,
        financialYear: fy,
        sequence,
        advertiserId: order.advertiserId,
        paymentOrderId: order._id,
        issuedAt,
        seller: sellerOf(company),
        buyer,
        placeOfSupply: buyer.gstStateCode,
        lines: [
          {
            description: INVOICE_LINE_DESCRIPTION,
            sacCode: company.sacCode,
            taxablePaise: order.creditPaise,
          },
        ],
        taxablePaise: order.creditPaise,
        cgstPaise: order.gst.cgstPaise,
        sgstPaise: order.gst.sgstPaise,
        igstPaise: order.gst.igstPaise,
        totalPaise: order.totalPaise,
        gstRateBps: order.gst.rateBps,
        amountInWords: amountInWords(paise(order.totalPaise)),
      },
    ],
    { session },
  );
  return invoice!.toObject();
}

/**
 * Credit note for a refund (WAL-04, used by WAL-06). `taxablePaise` is the wallet credit refunded;
 * GST is reversed at the invoice's rate and type (same state → CGST+SGST, else IGST).
 */
export async function issueCreditNote(
  input: {
    invoiceId: Types.ObjectId;
    refundId: Types.ObjectId;
    taxablePaise: number;
    reason: string;
  },
  issuedAt: Date,
  session: ClientSession,
): Promise<CreditNote> {
  const existing = await CreditNoteModel.findOne({
    refundId: input.refundId,
    invoiceId: input.invoiceId,
  })
    .session(session)
    .lean<CreditNote>();
  if (existing) return existing;
  const invoice = await InvoiceModel.findById(input.invoiceId).session(session).lean<Invoice>();
  if (!invoice) throw new Error('Invoice not found');
  if (input.taxablePaise <= 0 || input.taxablePaise > invoice.taxablePaise)
    throw new Error('Credit note amount must be within the invoice');
  const company = await invoiceReadyCompany();
  const gst = calculateGst({
    taxablePaise: paise(input.taxablePaise),
    rateBps: invoice.gstRateBps,
    supplierStateGstCode: invoice.seller.gstStateCode,
    customerStateGstCode: invoice.buyer.gstStateCode,
  });
  const fy = financialYear(issuedAt);
  const { sequence, number } = await nextNumber(
    'credit_note',
    company.creditNotePrefix,
    fy,
    session,
  );
  const [note] = await CreditNoteModel.create(
    [
      {
        number,
        financialYear: fy,
        sequence,
        advertiserId: invoice.advertiserId,
        invoiceId: invoice._id,
        refundId: input.refundId,
        issuedAt,
        seller: invoice.seller,
        buyer: invoice.buyer,
        placeOfSupply: invoice.placeOfSupply,
        lines: [
          {
            description: `Refund of unused advertising credit (against invoice ${invoice.number})`,
            sacCode: invoice.lines[0]?.sacCode ?? company.sacCode,
            taxablePaise: input.taxablePaise,
          },
        ],
        taxablePaise: input.taxablePaise,
        cgstPaise: gst.cgstPaise,
        sgstPaise: gst.sgstPaise,
        igstPaise: gst.igstPaise,
        totalPaise: gst.grandTotalPaise,
        gstRateBps: invoice.gstRateBps,
        reason: input.reason,
      },
    ],
    { session },
  );
  return note!.toObject();
}
