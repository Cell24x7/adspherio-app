import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * Webhooks already received (WAL-02), so a repeated delivery is skipped. Only ids and the event
 * type are kept, not the payload. Deleted by MongoDB after 90 days.
 */
const webhookEventSchema = new Schema(
  {
    provider: { type: String, enum: ['razorpay'], required: true },
    /** Provider's event id (Razorpay `x-razorpay-event-id`). */
    eventId: { type: String, required: true },
    type: { type: String, required: true, maxlength: 100 },
    processedAt: { type: Date },
    error: { type: String, maxlength: 500 },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1_000),
    },
  },
  { collection: 'webhookEvents', timestamps: { createdAt: true, updatedAt: false } },
);

webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
webhookEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type WebhookEvent = InferSchemaType<typeof webhookEventSchema> & { _id: Types.ObjectId };
export const WebhookEventModel = model('WebhookEvent', webhookEventSchema);
