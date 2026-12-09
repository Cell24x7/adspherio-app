import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * Ad and site categories (ADM-06). Seeded from CATEGORY_SEED by a migration. Sensitive categories
 * are blocked on sites unless the publisher allows them (PUB-05). Ads and sites store the `slug`.
 */
const categorySchema = new Schema(
  {
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]{2,60}$/ },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    sensitive: { type: Boolean, required: true, default: false },
    active: { type: Boolean, required: true, default: true },
    sortOrder: { type: Number, required: true, default: 0 },
  },
  { collection: 'categories', timestamps: true },
);

categorySchema.index({ slug: 1 }, { unique: true });
categorySchema.index({ active: 1, sortOrder: 1 });

export type Category = InferSchemaType<typeof categorySchema> & { _id: Types.ObjectId };
export const CategoryModel = model('Category', categorySchema);
