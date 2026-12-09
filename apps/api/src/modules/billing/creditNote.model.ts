import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { storedFileSchema } from '@/db/fields';

import { invoiceLineSchema, partySnapshotSchema, taxAmountsDefinition } from './taxFields';

/** GST credit note made when a refund is paid (WAL-04, WAL-06). Own gap-free series per FY. */
const creditNoteSchema = new Schema(
  {
    number: { type: String, required: true },
    financialYear: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    sequence: { type: Number, required: true, min: 1 },
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    refundId: { type: Schema.Types.ObjectId, ref: 'Refund', required: true },
    issuedAt: { type: Date, required: true },
    seller: { type: partySnapshotSchema, required: true },
    buyer: { type: partySnapshotSchema, required: true },
    placeOfSupply: { type: String, required: true, match: /^\d{2}$/ },
    lines: { type: [invoiceLineSchema], required: true },
    ...taxAmountsDefinition,
    reason: { type: String, required: true, maxlength: 300 },
    pdf: { type: storedFileSchema },
  },
  { collection: 'creditNotes', timestamps: true },
);

creditNoteSchema.index({ number: 1 }, { unique: true });
creditNoteSchema.index({ advertiserId: 1, issuedAt: -1 });
creditNoteSchema.index({ invoiceId: 1 });
creditNoteSchema.index({ refundId: 1 });

export type CreditNote = InferSchemaType<typeof creditNoteSchema> & { _id: Types.ObjectId };
export const CreditNoteModel = model('CreditNote', creditNoteSchema);
