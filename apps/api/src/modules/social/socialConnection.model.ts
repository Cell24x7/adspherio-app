import { SocialChannel, SocialConnectionStatus } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

const errorSchema = new Schema(
  {
    at: { type: Date, required: true },
    /** Our error code (`rate_limited`, `auth`, `unavailable`, `invalid`, `not_configured`). */
    code: { type: String, required: true, maxlength: 40 },
    /** Which call failed, for example `createCampaign`. */
    operation: { type: String, required: true, maxlength: 40 },
    /** Short reason; never a token, a response body or personal data. */
    message: { type: String, maxlength: 300 },
  },
  { _id: false },
);

/**
 * Adspherio's own manager account on one channel (M15, plan 17 S1, S4): Meta Business Manager or
 * the Google Ads manager (MCC). One document per channel. Tokens are encrypted with
 * `encryptField` (DATA_ENCRYPTION_KEY) and are never logged or sent to the browser.
 */
const socialConnectionSchema = new Schema(
  {
    channel: { type: String, enum: Object.values(SocialChannel), required: true },
    status: {
      type: String,
      enum: Object.values(SocialConnectionStatus),
      required: true,
      default: SocialConnectionStatus.NotConnected,
    },
    accessTokenEnc: { type: String, maxlength: 4_000 },
    refreshTokenEnc: { type: String, maxlength: 4_000 },
    tokenExpiresAt: { type: Date },
    scopes: { type: [String], default: [] },
    /** Business Manager id (Meta) or manager customer id (Google), and its name. */
    managerAccount: {
      type: new Schema(
        {
          id: { type: String, required: true, maxlength: 100 },
          name: { type: String, required: true, maxlength: 200 },
        },
        { _id: false },
      ),
    },
    connectedAt: { type: Date },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    /** OAuth in progress: a hash of the state sent to the channel, who started it and until when. */
    oauth: {
      type: new Schema(
        {
          stateHash: { type: String, required: true },
          adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
          redirectUri: { type: String, required: true, maxlength: 500 },
          expiresAt: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    /** Health page (S4): refreshes, errors and rate-limit use. */
    health: {
      type: new Schema(
        {
          lastRefreshAt: { type: Date },
          /** The last 20 errors, newest last. */
          errors: { type: [errorSchema], default: [] },
          /** Rate-limit use the channel last reported, 0–100. */
          usagePercent: { type: Number, min: 0, max: 100 },
          /** Times a call was rate limited (the last 50), for the 24-hour count. */
          rateLimitedAt: { type: [{ type: Date }], default: [] },
          lastSyncAt: { type: Date },
          lastSpendPullAt: { type: Date },
          /** When admins were last told about a connection problem (one alert a day). */
          alertedAt: { type: Date },
        },
        { _id: false },
      ),
      required: true,
      default: () => ({}),
    },
  },
  { collection: 'socialConnections', timestamps: true },
);

socialConnectionSchema.index({ channel: 1 }, { unique: true });

export type SocialConnection = InferSchemaType<typeof socialConnectionSchema> & {
  _id: Types.ObjectId;
};
export const SocialConnectionModel = model('SocialConnection', socialConnectionSchema);
