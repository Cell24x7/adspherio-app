import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { publishOnWrite } from '@/modules/serving/changes';

export const BLOCKLIST_TYPES = ['ip', 'ip_range', 'user_agent', 'domain'] as const;

/**
 * Traffic block rules (FRD-02, FRD-06). The ad server keeps the active rules in memory.
 * - `ip`: one address; `ip_range`: CIDR (IPv4 or IPv6), with `rangeStart`/`rangeEnd` as
 *   fixed-width hex so a range lookup is a simple compare
 * - `user_agent`: case-insensitive substring; `domain`: page or landing domain
 */
const blocklistSchema = new Schema(
  {
    type: { type: String, enum: BLOCKLIST_TYPES, required: true },
    value: { type: String, required: true, trim: true, maxlength: 500 },
    rangeStart: { type: String },
    rangeEnd: { type: String },
    reason: { type: String, required: true, maxlength: 500 },
    active: { type: Boolean, required: true, default: true },
    /** Empty = permanent. Expired rules are ignored by the ad server (and kept for history). */
    expiresAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'blocklists', timestamps: true },
);

blocklistSchema.index({ type: 1, value: 1 }, { unique: true });
blocklistSchema.index({ active: 1, type: 1 });
blocklistSchema.index({ rangeStart: 1, rangeEnd: 1 }, { sparse: true });

export type Blocklist = InferSchemaType<typeof blocklistSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(blocklistSchema);

export const BlocklistModel = model('Blocklist', blocklistSchema);
