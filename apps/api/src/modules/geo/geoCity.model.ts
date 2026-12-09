import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { geoPointSchema } from '@/db/fields';

/**
 * Cities (GEO-01). `code` is `gn-<geonameid>`, stable across imports (plan 06 A12);
 * campaigns and stats store it.
 */
const geoCitySchema = new Schema(
  {
    code: { type: String, required: true, maxlength: 60 },
    countryCode: { type: String, required: true, uppercase: true, match: /^[A-Z]{2}$/ },
    stateCode: { type: String, required: true, uppercase: true, maxlength: 10 },
    name: { type: String, required: true, maxlength: 100 },
    nameLower: { type: String, required: true, lowercase: true },
    location: { type: geoPointSchema },
    population: { type: Number, min: 0 },
    active: { type: Boolean, required: true, default: true },
  },
  { collection: 'geoCities', timestamps: true },
);

geoCitySchema.index({ code: 1 }, { unique: true });
geoCitySchema.index({ countryCode: 1, stateCode: 1, nameLower: 1 });
geoCitySchema.index({ countryCode: 1, nameLower: 1 });
geoCitySchema.index({ location: '2dsphere' }, { sparse: true });

export type GeoCity = InferSchemaType<typeof geoCitySchema> & { _id: Types.ObjectId };
export const GeoCityModel = model('GeoCity', geoCitySchema);
