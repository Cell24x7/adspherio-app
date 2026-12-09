import { Role } from '@adspherio/shared';
import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { makeImmutable } from '@/db/fields';

/**
 * Who did what (ADM-08). Never edited or deleted (decision E4). `action` is a dotted name such as
 * `user.approve` or `wallet.adjust`. `changes` holds only the changed fields, never secrets.
 */
const auditLogSchema = new Schema(
  {
    /** Empty for system actions (jobs). */
    actorId: { type: Schema.Types.ObjectId, ref: 'User' },
    actorRole: { type: String, enum: [...Object.values(Role), 'system'], required: true },
    action: { type: String, required: true, maxlength: 80 },
    targetType: { type: String, required: true, maxlength: 40 },
    targetId: { type: Schema.Types.ObjectId },
    changes: {
      type: new Schema(
        {
          before: { type: Schema.Types.Mixed },
          after: { type: Schema.Types.Mixed },
        },
        { _id: false },
      ),
    },
    note: { type: String, maxlength: 2_000 },
    ipHash: { type: String },
    userAgent: { type: String, maxlength: 500 },
    requestId: { type: String, maxlength: 100 },
  },
  { collection: 'auditLogs', timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });
makeImmutable(auditLogSchema, 'auditLogs');

export type AuditLog = InferSchemaType<typeof auditLogSchema> & { _id: Types.ObjectId };
export const AuditLogModel = model('AuditLog', auditLogSchema);
