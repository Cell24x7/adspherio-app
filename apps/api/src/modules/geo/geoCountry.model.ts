import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/** Countries (GEO-01). `code` is ISO 3166-1 alpha-2. Seeded by migration 003. */
const geoCountrySchema = new Schema(
  {
    code: { type: String, required: true, uppercase: true, match: /^[A-Z]{2}$/ },
    name: { type: String, required: true, maxlength: 100 },
    /** Lower-case name for typeahead prefix search. */
    nameLower: { type: String, required: true, lowercase: true },
    active: { type: Boolean, required: true, default: true },
  },
  { collection: 'geoCountries', timestamps: true },
);

geoCountrySchema.index({ code: 1 }, { unique: true });
geoCountrySchema.index({ nameLower: 1 });

export type GeoCountry = InferSchemaType<typeof geoCountrySchema> & { _id: Types.ObjectId };
export const GeoCountryModel = model('GeoCountry', geoCountrySchema);
