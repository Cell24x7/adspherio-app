import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { storedFileSchema } from '@/db/fields';

import { invoiceLineSchema, partySnapshotSchema, taxAmountsDefinition } from './taxFields';

/**
 * GST tax invoice, one per successful top-up (WAL-04). Number series per financial year with no
 * gaps, for example `ADS/2026-27/000123`, taken from `counters` in the payment transaction.
 */
const invoiceSchema = new Schema(
  {
    number: { type: String, required: true },
    financialYear: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    sequence: { type: Number, required: true, min: 1 },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    paymentOrderId: { type: Schema.Types.ObjectId, ref: 'PaymentOrder', required: true },
    issuedAt: { type: Date, required: true },
    seller: { type: partySnapshotSchema, required: true },
    buyer: { type: partySnapshotSchema, required: true },
    /** GST state code of the place of supply (the buyer's state). */
    placeOfSupply: { type: String, required: true, match: /^\d{2}$/ },
    lines: { type: [invoiceLineSchema], required: true },
    ...taxAmountsDefinition,
    amountInWords: { type: String, required: true, maxlength: 300 },
    /** Generated PDF in the private bucket. */
    pdf: { type: storedFileSchema },
  },
  { collection: 'invoices', timestamps: true },
);

invoiceSchema.index({ number: 1 }, { unique: true });
invoiceSchema.index({ paymentOrderId: 1 }, { unique: true });
invoiceSchema.index({ advertiserId: 1, issuedAt: -1 });
invoiceSchema.index({ issuedAt: -1 });

export type Invoice = InferSchemaType<typeof invoiceSchema> & { _id: Types.ObjectId };
export const InvoiceModel = model('Invoice', invoiceSchema);
