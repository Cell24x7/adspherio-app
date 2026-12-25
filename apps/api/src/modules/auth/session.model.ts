import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const SESSION_REVOKE_REASONS = [
  'logout',
  'logout_all',
  'password_changed',
  'token_reuse',
  'admin',
  'account_suspended',
  /** Replaced by a newer session in the same family on refresh (decision L2). */
  'rotated',
  'admin_disabled',
  /** SEC-02: the account's personal data was removed. */
  'account_anonymised',
] as const;

/**
 * One row per logged-in device (AUTH-02). The refresh token is stored only as a SHA-256 hash and
 * rotates on every refresh; `familyId` links rotations, so reuse of an old token revokes the family.
 */
const sessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    refreshTokenHash: { type: String, required: true },
    familyId: { type: String, required: true },
    userAgent: { type: String, maxlength: 500 },
    /** Readable device label, for example "Chrome on Windows". */
    deviceLabel: { type: String, maxlength: 100 },
    ipHash: { type: String },
    /** Coarse location from GEO-02, for the sessions list and new-device emails. */
    location: { type: String, maxlength: 100 },
    /** When the user logged in on this device (kept across refresh rotations). */
    familyStartedAt: { type: Date, required: true, default: () => new Date() },
    lastUsedAt: { type: Date, required: true, default: () => new Date() },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    revokedReason: { type: String, enum: SESSION_REVOKE_REASONS },
    /**
     * House ads: the super admin who opened this house-account session, and the family of their
     * own login, which "Back to Super Admin" continues without a new password and 2FA step.
     */
    actingAdminId: { type: Schema.Types.ObjectId, ref: 'User' },
    returnFamilyId: { type: String },
  },
  { collection: 'sessions', timestamps: { createdAt: true, updatedAt: false } },
);

sessionSchema.index({ refreshTokenHash: 1 }, { unique: true });
sessionSchema.index({ userId: 1, revokedAt: 1, lastUsedAt: -1 });
sessionSchema.index({ familyId: 1 });
// Expired sessions are deleted by MongoDB.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type Session = InferSchemaType<typeof sessionSchema> & { _id: Types.ObjectId };
export const SessionModel = model('Session', sessionSchema);
