import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const AUTH_TOKEN_PURPOSES = [
  'email_verify',
  'password_reset',
  'email_change',
  'admin_invite',
] as const;
export type AuthTokenPurpose = (typeof AUTH_TOKEN_PURPOSES)[number];

/**
 * Single-use links sent by email (AUTH-01, AUTH-03, AUTH-06, AUTH-07). Only the SHA-256 hash of
 * the token is stored. `usedAt` makes it single use; MongoDB deletes it after `expiresAt`.
 */
const authTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: AUTH_TOKEN_PURPOSES, required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date },
    /** Purpose data, for example the new email for `email_change`. */
    newEmail: { type: String, lowercase: true, trim: true },
  },
  { collection: 'authTokens', timestamps: { createdAt: true, updatedAt: false } },
);

authTokenSchema.index({ tokenHash: 1 }, { unique: true });
authTokenSchema.index({ userId: 1, purpose: 1, createdAt: -1 });
authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type AuthToken = InferSchemaType<typeof authTokenSchema> & { _id: Types.ObjectId };
export const AuthTokenModel = model('AuthToken', authTokenSchema);
