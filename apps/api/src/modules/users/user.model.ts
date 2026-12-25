import { AccountRejectionReason, AccountStatus, Role } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { publishOnWrite } from '@/modules/serving/changes';

const acceptedPolicySchema = new Schema(
  {
    /** Version of the Terms or Privacy Policy that was accepted (for example `2026-12-01`). */
    version: { type: String, required: true },
    at: { type: Date, required: true },
    /** Keyed hash of the IP (lib/crypto hashIp), not the raw IP. */
    ipHash: { type: String },
  },
  { _id: false },
);

const twoFactorSchema = new Schema(
  {
    enabled: { type: Boolean, required: true, default: false },
    /** TOTP secret, encrypted with lib/crypto encryptField. Set while setting up, before `enabled`. */
    secretEnc: { type: String },
    /** argon2 hashes of the unused one-time backup codes (AUTH-04). */
    backupCodeHashes: { type: [String], default: undefined },
    enabledAt: { type: Date },
    /** Last accepted TOTP time step, so one code cannot be used twice. */
    lastUsedStep: { type: Number },
  },
  { _id: false },
);

/** Where a signup came from (plan 08): UTM tags, `ref` and the first page seen. */
const signupAttributionSchema = new Schema(
  {
    utm_source: { type: String, maxlength: 200 },
    utm_medium: { type: String, maxlength: 200 },
    utm_campaign: { type: String, maxlength: 200 },
    utm_term: { type: String, maxlength: 200 },
    utm_content: { type: String, maxlength: 200 },
    ref: { type: String, maxlength: 200 },
    landing: { type: String, maxlength: 500 },
  },
  { _id: false },
);

/**
 * Every login account: admins, advertisers and publishers (AUTH-01). Profile details live in
 * advertiserProfiles / publisherProfiles; the account status lives here.
 */
const userSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    emailVerifiedAt: { type: Date },
    /** New email waiting for verification (AUTH-07); `email` changes only after it is verified. */
    pendingEmail: { type: String, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    passwordChangedAt: { type: Date },
    role: { type: String, enum: Object.values(Role), required: true },
    /** Only for admins: the first admin, who can invite and disable other admins (AUTH-06). */
    isSuperAdmin: { type: Boolean, default: undefined },
    /**
     * The built-in house advertiser (house ads): the super admin runs Adspherio's own campaigns
     * from it. Nobody can log in to it with a password.
     */
    isHouse: { type: Boolean, default: undefined },
    status: {
      type: String,
      enum: Object.values(AccountStatus),
      required: true,
      default: AccountStatus.PendingEmail,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    /** E.164, for example +919876543210. */
    phone: { type: String, trim: true, maxlength: 16 },
    termsAccepted: { type: acceptedPolicySchema },
    privacyAccepted: { type: acceptedPolicySchema },
    /** Marketing attribution sent with the signup, if any (plan 08). */
    signupAttribution: { type: signupAttributionSchema },
    twoFactor: { type: twoFactorSchema, default: () => ({ enabled: false }), select: false },
    rejection: {
      type: new Schema(
        {
          reason: { type: String, enum: Object.values(AccountRejectionReason), required: true },
          note: { type: String, maxlength: 2_000 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        },
        { _id: false },
      ),
    },
    suspension: {
      type: new Schema(
        {
          reason: { type: String, required: true, maxlength: 2_000 },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          /** Status before the suspension, restored on reactivation (ADM-02). */
          previousStatus: { type: String, enum: Object.values(AccountStatus) },
        },
        { _id: false },
      ),
    },
    approvedAt: { type: Date },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    /** Admin who invited this admin (AUTH-06). */
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    lastLoginAt: { type: Date },
    /** Login lockout (AUTH-02). */
    failedLoginCount: { type: Number, required: true, default: 0, min: 0 },
    lockedUntil: { type: Date },
    /** SEC-02: when an admin removed the personal data (the account cannot be used again). */
    anonymisedAt: { type: Date },
    /**
     * Notification types whose emails the user switched off (NTF-01). Types are dotted names, which
     * cannot be Mongoose map keys, so a list is used. Required types are always emailed anyway.
     */
    emailOptOuts: { type: [String], default: undefined },
  },
  { collection: 'users', timestamps: true },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ pendingEmail: 1 }, { unique: true, sparse: true });
userSchema.index({ role: 1, status: 1, createdAt: -1 });
// At most one super admin.
userSchema.index(
  { isSuperAdmin: 1 },
  { unique: true, partialFilterExpression: { isSuperAdmin: true } },
);

// At most one house account.
userSchema.index({ isHouse: 1 }, { unique: true, partialFilterExpression: { isHouse: true } });

export type User = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(userSchema);

export const UserModel = model('User', userSchema);
