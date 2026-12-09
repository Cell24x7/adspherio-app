import { KycStatus, PayoutMethod } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statusChangeSchema, storedFileSchema } from '@/db/fields';

export const KYC_DOCUMENT_TYPES = [
  'pan_card',
  'cancelled_cheque',
  'gst_certificate',
  'other',
] as const;

/**
 * Publisher KYC for payouts (PAY-02). Sensitive values are encrypted with lib/crypto
 * (`…Enc` fields, decision E3); only the last 4 characters are kept readable for display.
 * `panHash` is a blind index, used to spot the same PAN on two accounts.
 */
const kycSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: {
      type: String,
      enum: Object.values(KycStatus),
      required: true,
      default: KycStatus.NotSubmitted,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    pan: {
      type: new Schema(
        {
          numberEnc: { type: String, required: true },
          last4: { type: String, required: true, maxlength: 4 },
          hash: { type: String, required: true },
          /** Name as printed on the PAN card. */
          name: { type: String, required: true, trim: true, maxlength: 100 },
        },
        { _id: false },
      ),
    },
    bank: {
      type: new Schema(
        {
          accountNumberEnc: { type: String, required: true },
          accountLast4: { type: String, required: true, maxlength: 4 },
          ifsc: { type: String, required: true, uppercase: true, match: /^[A-Z]{4}0[A-Z0-9]{6}$/ },
          holderName: { type: String, required: true, trim: true, maxlength: 100 },
          bankName: { type: String, trim: true, maxlength: 100 },
        },
        { _id: false },
      ),
    },
    upi: {
      type: new Schema(
        {
          idEnc: { type: String, required: true },
          /** For display, for example `ra****@okicici`. */
          masked: { type: String, required: true, maxlength: 60 },
        },
        { _id: false },
      ),
    },
    preferredMethod: { type: String, enum: Object.values(PayoutMethod) },
    /** Publisher's GSTIN, if registered (affects payout invoices; confirm with the CA). */
    gstin: { type: String, uppercase: true, trim: true, match: /^[0-9A-Z]{15}$/ },
    documents: {
      type: [
        new Schema(
          {
            type: { type: String, enum: KYC_DOCUMENT_TYPES, required: true },
            /** Always in the private bucket; opened only with short-lived signed URLs. */
            file: { type: storedFileSchema, required: true },
            uploadedAt: { type: Date, required: true, default: () => new Date() },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    rejectionNote: { type: String, maxlength: 2_000 },
  },
  { collection: 'kyc', timestamps: true },
);

kycSchema.index({ userId: 1 }, { unique: true });
kycSchema.index({ status: 1, submittedAt: 1 });
kycSchema.index({ 'pan.hash': 1 }, { sparse: true });

export type Kyc = InferSchemaType<typeof kycSchema> & { _id: Types.ObjectId };
export const KycModel = model('Kyc', kycSchema);
