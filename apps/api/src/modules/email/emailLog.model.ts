import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const EMAIL_STATUSES = ['queued', 'sent', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/**
 * One row per email. The body is NEVER stored (privacy and size): the template name is enough to
 * know what was sent. The first model; DB-01 adds the rest.
 */
const emailLogSchema = new Schema(
  {
    template: { type: String, required: true },
    to: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true },
    status: { type: String, enum: EMAIL_STATUSES, required: true, default: 'queued' },
    providerMessageId: { type: String },
    /** Last error message (no secrets, max 500 characters). */
    error: { type: String, maxlength: 500 },
    attempts: { type: Number, required: true, default: 0, min: 0 },
    relatedType: { type: String },
    relatedId: { type: Schema.Types.ObjectId },
    sentAt: { type: Date },
  },
  { collection: 'emailLogs', timestamps: { createdAt: true, updatedAt: false } },
);

emailLogSchema.index({ to: 1, createdAt: -1 });

export type EmailLog = InferSchemaType<typeof emailLogSchema> & { _id: Types.ObjectId };
export const EmailLogModel = model('EmailLog', emailLogSchema);
