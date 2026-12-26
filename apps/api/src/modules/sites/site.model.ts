import {
  AppPlatform,
  AppStoreStatus,
  INTEREST_SLUGS,
  SiteKind,
  SiteRejectionReason,
  SiteStatus,
  VerificationMethod,
} from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { statusChangeSchema } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

/**
 * One app key (plan 15 R4): 32 random bytes as base64url, stored encrypted (`encryptField`). The
 * SDK signs requests with it. A revoked key stays listed with `revokedAt` for the audit trail.
 */
const appKeySchema = new Schema(
  {
    id: { type: String, required: true, match: /^[A-Za-z0-9_-]{6,24}$/ },
    keyEnc: { type: String, required: true },
    createdAt: { type: Date, required: true },
    revokedAt: { type: Date },
  },
  { _id: false },
);

/** Store details of an app (plan 15 P2). Never set on websites. */
const appSchema = new Schema(
  {
    platform: { type: String, enum: Object.values(AppPlatform), required: true },
    /** Android: the package name. iOS: the numeric App Store id. */
    storeId: { type: String, required: true, maxlength: 150 },
    /** Android: the package name. iOS: the bundle id from the store lookup. */
    bundleId: { type: String, maxlength: 255 },
    storeUrl: { type: String, required: true, maxlength: 500 },
    /** Our re-encoded copy of the store icon (public bucket), never hotlinked. */
    iconUrl: { type: String, maxlength: 500 },
    iconKey: { type: String, maxlength: 300 },
    developerName: { type: String, trim: true, maxlength: 200 },
    developerUrl: { type: String, maxlength: 500 },
    /** As written in the store (Play genre id or App Store genre name). */
    storeGenre: { type: String, maxlength: 100 },
    storeStatus: {
      type: String,
      enum: Object.values(AppStoreStatus),
      required: true,
      default: AppStoreStatus.Unknown,
    },
    lastLookupAt: { type: Date },
    /** Always false: children's apps are not accepted (P8). Kept to record the answer. */
    forChildren: { type: Boolean, required: true, default: false },
    /** Device location for targeting (R9), off by default. */
    shareLocation: { type: Boolean, required: true, default: false },
    keys: { type: [appKeySchema], default: [] },
    /** The admin set `domain` by hand after checking the store page (P9). */
    developerDomainSetBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { _id: false },
);

/**
 * A publisher's website (PUB-01), or app (M13, plan 15 P1: `kind: 'app'`). `domain` is normalised
 * (lower case, no scheme, path or `www.`); for apps it is the developer domain from the store
 * listing (where app-ads.txt is checked), missing while it is not known. `publicId` is the short id
 * used in the ad tag and the SDK, so database ids never appear on web pages or in apps.
 */
const siteSchema = new Schema(
  {
    publisherId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    publicId: { type: String, required: true, match: /^[A-Za-z0-9_-]{8,24}$/ },
    /**
     * Auto ads (plan 19): `disabled` switches the site script's own ad spaces off; `setupAt` is
     * when the default spaces were made (so removing them all does not bring them back).
     */
    autoAds: {
      type: new Schema({ disabled: { type: Boolean }, setupAt: { type: Date } }, { _id: false }),
    },
    /** Missing on sites saved before M13 = `web` (migration 20261214-001 sets it). */
    kind: { type: String, enum: Object.values(SiteKind), required: true, default: SiteKind.Web },
    domain: {
      type: String,
      required(this: { kind?: string }) {
        return this.kind !== SiteKind.App;
      },
      lowercase: true,
      trim: true,
      maxlength: 253,
    },
    /** Apps only (plan 15 P2). */
    app: { type: appSchema },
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

// One website per domain per publisher; one app per store id per publisher (plan 15 P4). Both are
// partial, with their own names (migration 20261214-001 replaces the old full index).
siteSchema.index(
  { publisherId: 1, domain: 1 },
  {
    unique: true,
    name: 'publisherId_1_domain_1_web',
    partialFilterExpression: { kind: SiteKind.Web },
  },
);
siteSchema.index(
  { publisherId: 1, 'app.platform': 1, 'app.storeId': 1 },
  {
    unique: true,
    name: 'publisherId_1_app.platform_1_app.storeId_1_app',
    partialFilterExpression: { kind: SiteKind.App },
  },
);
// Admins see when another publisher claims the same app (P4, P11).
siteSchema.index(
  { 'app.platform': 1, 'app.storeId': 1 },
  { name: 'app.platform_1_app.storeId_1', partialFilterExpression: { kind: SiteKind.App } },
);
siteSchema.index({ publicId: 1 }, { unique: true });
siteSchema.index({ publisherId: 1, createdAt: -1 });
siteSchema.index({ status: 1, createdAt: 1 });
siteSchema.index({ domain: 1 });
siteSchema.index({ status: 1, primaryCategory: 1 });

export type Site = InferSchemaType<typeof siteSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(siteSchema);

export const SiteModel = model('Site', siteSchema);
