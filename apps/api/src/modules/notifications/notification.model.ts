import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const NOTIFICATION_LEVELS = ['info', 'success', 'warning', 'error'] as const;

/**
 * In-app notifications (NTF-02). `type` is a dotted name such as `wallet.low_balance`; the list
 * of types lives in the NTF module. Deleted by MongoDB after `expiresAt` (default 180 days).
 */
const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, required: true, maxlength: 60 },
    level: { type: String, enum: NOTIFICATION_LEVELS, required: true, default: 'info' },
    title: { type: String, required: true, maxlength: 150 },
    body: { type: String, maxlength: 1_000 },
    /** Path inside the web app, for example `/advertiser/wallet`. */
    link: { type: String, maxlength: 500 },
    relatedType: { type: String, maxlength: 40 },
    relatedId: { type: Schema.Types.ObjectId },
    readAt: { type: Date },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 180 * 24 * 60 * 60 * 1_000),
    },
  },
  { collection: 'notifications', timestamps: { createdAt: true, updatedAt: false } },
);

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type Notification = InferSchemaType<typeof notificationSchema> & { _id: Types.ObjectId };
export const NotificationModel = model('Notification', notificationSchema);
