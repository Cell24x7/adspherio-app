import { Schema } from 'mongoose';

import { addressSchema, paiseField } from '@/db/fields';

/** Seller or buyer details copied onto an invoice when it is made (later edits do not change it). */
export const partySnapshotSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 200 },
    address: { type: addressSchema, required: true },
    gstin: { type: String, uppercase: true, match: /^[0-9A-Z]{15}$/ },
    /** GST state code, for example `07` for Delhi. */
    gstStateCode: { type: String, required: true, match: /^\d{2}$/ },
    email: { type: String, lowercase: true },
  },
  { _id: false },
);

/** Taxable amount and GST split. Same state: CGST + SGST; other state: IGST (SHR-04 helpers). */
export const taxAmountsDefinition = {
  taxablePaise: paiseField({ required: true }),
  cgstPaise: paiseField({ required: true, default: 0 }),
  sgstPaise: paiseField({ required: true, default: 0 }),
  igstPaise: paiseField({ required: true, default: 0 }),
  totalPaise: paiseField({ required: true }),
  gstRateBps: { type: Number, required: true, min: 0, max: 10_000 },
} as const;

export const invoiceLineSchema = new Schema(
  {
    description: { type: String, required: true, maxlength: 300 },
    sacCode: { type: String, required: true, maxlength: 10 },
    taxablePaise: paiseField({ required: true }),
  },
  { _id: false },
);
