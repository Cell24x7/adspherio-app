import { AiFeature, AiResult } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/** How long the usage log is kept (plan 16 A8). */
export const AI_USAGE_TTL_DAYS = 180;

/**
 * One AI request (plan 16 A8): who, which feature, tokens, cost and result. Holds no prompt,
 * answer or personal data. `costUsdMicros` is whole US-dollar micros (1 cent = 10,000).
 * `day` and `month` are the IST day and month, for the admin totals and the monthly budget.
 * Deleted by MongoDB after 180 days.
 */
const aiUsageSchema = new Schema(
  {
    at: { type: Date, required: true },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    /** The advertiser (ad text, targeting) or the ad's advertiser (review). */
    accountId: { type: Schema.Types.ObjectId, ref: 'User' },
    role: { type: String, enum: ['advertiser', 'admin', 'system'], required: true },
    feature: { type: String, enum: Object.values(AiFeature), required: true },
    model: { type: String, required: true, maxlength: 80 },
    testMode: { type: Boolean, required: true },
    result: { type: String, enum: Object.values(AiResult), required: true },
    inputTokens: { type: Number, required: true, min: 0, default: 0 },
    outputTokens: { type: Number, required: true, min: 0, default: 0 },
    cacheReadTokens: { type: Number, required: true, min: 0, default: 0 },
    cacheWriteTokens: { type: Number, required: true, min: 0, default: 0 },
    costUsdMicros: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: { validator: Number.isInteger, message: 'whole micros only' },
    },
    latencyMs: { type: Number, required: true, min: 0, default: 0 },
    /** True when a server-side fallback model answered. */
    fallback: { type: Boolean },
    /** Why the result is not `ok` (a fixed code, never model or user text). */
    reason: { type: String, maxlength: 60 },
    /** Prompt version, to compare results after a prompt change. */
    promptVersion: { type: String, maxlength: 40 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'aiUsage', versionKey: false },
);

aiUsageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
aiUsageSchema.index({ day: 1, feature: 1 });
aiUsageSchema.index({ month: 1 });
aiUsageSchema.index({ accountId: 1, at: -1 });
// One account's spend this month (the account share, plan 16 security fixes M3).
aiUsageSchema.index({ accountId: 1, month: 1 });

export type AiUsage = InferSchemaType<typeof aiUsageSchema> & { _id: Types.ObjectId };
export const AiUsageModel = model('AiUsage', aiUsageSchema);
