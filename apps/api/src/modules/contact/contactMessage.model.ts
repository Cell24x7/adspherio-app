import { CONTACT_MESSAGE_STATUSES, CONTACT_ROLES, CONTACT_TOPICS } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

/**
 * A message from the contact form on adspherio.com (plan 08). Kept until an admin deletes it; the
 * raw IP is never stored, only its keyed hash.
 */
const contactMessageSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    /** E.164, for example +919876543210. */
    phone: { type: String, trim: true, maxlength: 16 },
    role: { type: String, enum: CONTACT_ROLES, required: true },
    topic: { type: String, enum: CONTACT_TOPICS, required: true },
    message: { type: String, required: true, maxlength: 2_000 },
    /** Keyed hash of the sender's IP (lib/crypto hashIp). */
    ipHash: { type: String, required: true },
    userAgent: { type: String, maxlength: 500 },
    status: { type: String, enum: CONTACT_MESSAGE_STATUSES, required: true, default: 'new' },
    handledAt: { type: Date },
    handledBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'contactMessages', timestamps: true },
);

contactMessageSchema.index({ status: 1, createdAt: -1 });
contactMessageSchema.index({ createdAt: -1 });

export type ContactMessage = InferSchemaType<typeof contactMessageSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
};
export const ContactMessageModel = model('ContactMessage', contactMessageSchema);
