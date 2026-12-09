import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * States and regions (GEO-01). For India `code` is the INDIAN_STATES code (for example `MH`) and
 * `gstCode` its GST state code. Other countries are imported from GeoNames in GEO-01.
 */
const geoStateSchema = new Schema(
  {
    countryCode: { type: String, required: true, uppercase: true, match: /^[A-Z]{2}$/ },
    code: { type: String, required: true, uppercase: true, maxlength: 10 },
    name: { type: String, required: true, maxlength: 100 },
    nameLower: { type: String, required: true, lowercase: true },
    type: { type: String, enum: ['state', 'ut', 'region'], required: true },
    gstCode: { type: String, match: /^\d{2}$/ },
    active: { type: Boolean, required: true, default: true },
  },
  { collection: 'geoStates', timestamps: true },
);

geoStateSchema.index({ countryCode: 1, code: 1 }, { unique: true });
geoStateSchema.index({ countryCode: 1, nameLower: 1 });

export type GeoState = InferSchemaType<typeof geoStateSchema> & { _id: Types.ObjectId };
export const GeoStateModel = model('GeoState', geoStateSchema);
