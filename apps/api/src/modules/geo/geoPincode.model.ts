import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { geoPointSchema } from '@/db/fields';

/** Indian pincodes with a centre point (GEO-01, India Post / data.gov.in import). */
const geoPincodeSchema = new Schema(
  {
    pincode: { type: String, required: true, match: /^[1-9]\d{5}$/ },
    stateCode: { type: String, required: true, uppercase: true, maxlength: 10 },
    district: { type: String, maxlength: 100 },
    cityCode: { type: String, maxlength: 60 },
    /** Main post office name, shown in search results. */
    officeName: { type: String, maxlength: 150 },
    location: { type: geoPointSchema },
    active: { type: Boolean, required: true, default: true },
  },
  { collection: 'geoPincodes', timestamps: true },
);

geoPincodeSchema.index({ pincode: 1 }, { unique: true });
geoPincodeSchema.index({ stateCode: 1, district: 1 });
geoPincodeSchema.index({ cityCode: 1 });
geoPincodeSchema.index({ location: '2dsphere' }, { sparse: true });

export type GeoPincode = InferSchemaType<typeof geoPincodeSchema> & { _id: Types.ObjectId };
export const GeoPincodeModel = model('GeoPincode', geoPincodeSchema);
