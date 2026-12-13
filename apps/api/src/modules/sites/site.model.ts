import {
  INTEREST_SLUGS,
  SiteRejectionReason,
  SiteStatus,
  VerificationMethod,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statusChangeSchema } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

/**
 * A publisher's website (PUB-01). `domain` is normalised (lower case, no scheme, path or `www.`).
 * `publicId` is the short id used in the ad tag, so database ids never appear on web pages.
 */
const siteSchema = new Schema(
  {
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    publicId: { type: String, required: true, match: /^[A-Za-z0-9_-]{8,24}$/ },
    domain: { type: String, required: true, lowercase: true, trim: true, maxlength: 253 },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    primaryCategory: { type: String, required: true },
    secondaryCategory: { type: String },
    /** ISO 639-1 code from TARGETING_LANGUAGES. */
    language: { type: String, required: true, maxlength: 5 },
    monthlyVisitors: { type: Number, min: 0 },
    description: { type: String, trim: true, maxlength: 1_000 },
    status: {
      type: String,
      enum: Object.values(SiteStatus),
      required: true,
      default: SiteStatus.PendingVerification,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    verification: {
      type: new Schema(
        {
          method: { type: String, enum: Object.values(VerificationMethod) },
          /** Value the publisher puts in the meta tag, HTML file or DNS TXT record. */
          token: { type: String, required: true },
          verifiedAt: { type: Date },
          lastCheckedAt: { type: Date },
          lastCheckOk: { type: Boolean },
          /** First failed weekly re-check; cleared when a check passes (PUB-02). */
          failingSince: { type: Date },
        },
        { _id: false },
      ),
      required: true,
    },
    adsTxt: {
      type: new Schema(
        {
          status: { type: String, enum: ['unknown', 'found', 'missing', 'error'], required: true },
          lastCheckedAt: { type: Date },
        },
        { _id: false },
      ),
      default: () => ({ status: 'unknown' }),
    },
    /** Brand-safety controls (PUB-05). Sensitive categories stay blocked unless listed here. */
    categoryRules: {
      type: new Schema(
        {
          blocked: { type: [String], default: [] },
          allowedSensitive: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: () => ({ blocked: [], allowedSensitive: [] }),
    },
    blockedAdvertiserDomains: { type: [String], default: [] },
    /** Hand-set interests (INT-01, plan 14 I7): win over the automatic match. Empty = automatic. */
    interests: { type: [{ type: String, enum: INTEREST_SLUGS }], default: [] },
    /**
     * Set when the site's or a unit's hand-set interests share none with the site's categories or
     * recent pages (security review L7): shown to admins for a look. See interestReview.ts.
     */
    interestsReviewAt: { type: Date },
    rejection: {
      type: new Schema(
        {
          reason: { type: String, enum: Object.values(SiteRejectionReason), required: true },
          note: { type: String, maxlength: 2_000 },
        },
        { _id: false },
      ),
    },
    approvedAt: { type: Date },
    /** Set while the site is blocked (ADM-03). */
    block: {
      type: new Schema(
        {
          reason: { type: String, required: true, maxlength: 2_000 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User' },
        },
        { _id: false },
      ),
    },
    /** Tag health (PUB-04): updated at most once a minute by the tracking pipeline. */
    lastImpressionAt: { type: Date },
  },
  { collection: 'sites', timestamps: true },
);

siteSchema.index({ publisherId: 1, domain: 1 }, { unique: true });
siteSchema.index({ publicId: 1 }, { unique: true });
siteSchema.index({ publisherId: 1, createdAt: -1 });
siteSchema.index({ status: 1, createdAt: 1 });
siteSchema.index({ domain: 1 });
siteSchema.index({ status: 1, primaryCategory: 1 });

export type Site = InferSchemaType<typeof siteSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(siteSchema);

export const SiteModel = model('Site', siteSchema);
