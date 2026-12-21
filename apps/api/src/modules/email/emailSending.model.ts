import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * How emails are sent, set by the super admin in Platform settings (one document, `_id: 'mailflow'`).
 * The MailFlow API key is stored encrypted (DATA_ENCRYPTION_KEY) and never sent to the browser.
 * No document: the server's own email setup (EMAIL_PROVIDER) is used.
 */
const emailSendingSchema = new Schema(
  {
    _id: { type: String, enum: ['mailflow'], required: true },
    apiUrl: { type: String, required: true },
    apiKeyEncrypted: { type: String, required: true },
    keyLast4: { type: String, required: true },
    fromName: { type: String, required: true },
    fromEmail: { type: String, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { collection: 'emailSending', timestamps: true },
);

export type EmailSending = InferSchemaType<typeof emailSendingSchema>;
export const EmailSendingModel = model('EmailSending', emailSendingSchema);
