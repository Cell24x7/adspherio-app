import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { addressSchema } from '@/db/fields';

/** Business details of an advertiser (ACC-01). One per advertiser user. */
const advertiserProfileSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    businessName: { type: String, required: true, trim: true, maxlength: 200 },
    contactPerson: { type: String, required: true, trim: true, maxlength: 100 },
    phone: { type: String, required: true, trim: true, maxlength: 16 },
    /** `address.stateCode` decides CGST+SGST or IGST on invoices (WAL-04). */
    address: { type: addressSchema, required: true },
    website: { type: String, trim: true, maxlength: 500 },
    /** Category slug of the advertiser's industry. */
    industry: { type: String, trim: true, maxlength: 60 },
    /** Optional GSTIN (format and checksum checked by the shared schema). */
    gstin: { type: String, uppercase: true, trim: true, match: /^[0-9A-Z]{15}$/ },
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'advertiserProfiles', timestamps: true },
);

advertiserProfileSchema.index({ userId: 1 }, { unique: true });
advertiserProfileSchema.index({ gstin: 1 }, { sparse: true });
advertiserProfileSchema.index({ businessName: 1 });

export type AdvertiserProfile = InferSchemaType<typeof advertiserProfileSchema> & {
  _id: Types.ObjectId;
};
export const AdvertiserProfileModel = model('AdvertiserProfile', advertiserProfileSchema);
