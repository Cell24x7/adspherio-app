import {
  buildPageMeta,
  endOfIstDay,
  startOfIstDay,
  type AuditLogItem,
  type PageMeta,
} from '@adspherio/shared';
import { Types, trusted, type QueryFilter } from 'mongoose';

import { AuditLogModel, type AuditLog } from './auditLog.model';

export interface AuditLogFilter {
  page: number;
  limit: number;
  actorId?: string | undefined;
  targetId?: string | undefined;
  targetType?: string | undefined;
  action?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Audit log screen (ADM-08): newest first, with filters. Read only. */
export async function listAuditLogs(
  filter: AuditLogFilter,
): Promise<{ items: AuditLogItem[]; meta: PageMeta }> {
  const query: QueryFilter<AuditLog> = {};
  if (filter.actorId) query.actorId = new Types.ObjectId(filter.actorId);
  if (filter.targetId) query.targetId = new Types.ObjectId(filter.targetId);
  if (filter.targetType) query.targetType = filter.targetType;
  // `user.` lists every user action; a full name matches one action.
  if (filter.action)
    query.action = trusted({ $regex: new RegExp(`^${escapeRegex(filter.action)}`) });
  if (filter.from || filter.to) {
    query.createdAt = trusted({
      ...(filter.from ? { $gte: startOfIstDay(new Date(`${filter.from}T12:00:00+05:30`)) } : {}),
      ...(filter.to ? { $lte: endOfIstDay(new Date(`${filter.to}T12:00:00+05:30`)) } : {}),
    });
  }
  const [rows, total] = await Promise.all([
    AuditLogModel.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .populate<{ actorId: { _id: Types.ObjectId; name: string; email: string } | null }>(
        'actorId',
        'name email',
      )
      .lean(),
    AuditLogModel.countDocuments(query),
  ]);
  return {
    items: rows.map((row) => ({
      id: row._id.toString(),
      action: row.action,
      actor: row.actorId
        ? { id: row.actorId._id.toString(), name: row.actorId.name, email: row.actorId.email }
        : null,
      actorRole: row.actorRole,
      targetType: row.targetType,
      targetId: row.targetId?.toString() ?? null,
      changes: row.changes ? { before: row.changes.before, after: row.changes.after } : null,
      note: row.note ?? null,
      requestId: row.requestId ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}
