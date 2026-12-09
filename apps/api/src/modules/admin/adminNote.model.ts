import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { makeImmutable } from '@/db/fields';

/** Admin notes on a user (ADM-02, decision L13). Never edited: add a new note to correct one. */
const adminNoteSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true, trim: true, maxlength: 5_000 },
  },
  { collection: 'adminNotes', timestamps: { createdAt: true, updatedAt: false } },
);

adminNoteSchema.index({ userId: 1, createdAt: -1 });
makeImmutable(adminNoteSchema, 'adminNotes');

export type AdminNote = InferSchemaType<typeof adminNoteSchema> & { _id: Types.ObjectId };
export const AdminNoteModel = model('AdminNote', adminNoteSchema);
