/**
 * Audit log writer (ADM-08, decision L11). Call it for every admin action and every money change.
 * Only changed fields are stored; secret-looking values are replaced.
 */
import type { Types } from 'mongoose';

import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';

import { AuditLogModel } from './auditLog.model';

const SECRET_KEY = /password|token|secret|hash|enc$|otp|backup|cookie|authorization/i;
export const REDACTED = '[redacted]';

type Plain = Record<string, unknown>;

function isPlainObject(value: unknown): value is Plain {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    value.constructor?.name !== 'ObjectId'
  );
}

/** Deep copy with secret-looking keys replaced by "[redacted]". */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_KEY.test(key) ? REDACTED : redact(item, depth + 1),
      ]),
    );
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Top-level fields that differ between before and after (both redacted). */
export function diffChanges(
  before: Plain | null | undefined,
  after: Plain | null | undefined,
): { before?: Plain; after?: Plain } {
  if (!before || !after) {
    return {
      ...(before ? { before: redact(before) as Plain } : {}),
      ...(after ? { after: redact(after) as Plain } : {}),
    };
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changedBefore: Plain = {};
  const changedAfter: Plain = {};
  for (const key of keys) {
    if (same(before[key], after[key])) continue;
    changedBefore[key] = before[key];
    changedAfter[key] = after[key];
  }
  return { before: redact(changedBefore) as Plain, after: redact(changedAfter) as Plain };
}

export interface AuditInput {
  /** Dotted name, for example `user.approve`, `wallet.adjust`. */
  action: string;
  targetType: string;
  targetId?: Types.ObjectId | string;
  before?: Plain | null;
  after?: Plain | null;
  note?: string;
}

/** Writes one audit row. Failures are logged and re-thrown: an action must not go unrecorded. */
export async function audit(ctx: RequestContext, input: AuditInput): Promise<void> {
  const changes = diffChanges(input.before, input.after);
  try {
    await AuditLogModel.create({
      ...(ctx.actorId ? { actorId: ctx.actorId } : {}),
      actorRole: ctx.actorRole,
      action: input.action,
      targetType: input.targetType,
      ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(changes.before || changes.after ? { changes } : {}),
      ...(input.note ? { note: input.note } : {}),
      ipHash: ctx.ipHash,
      userAgent: ctx.userAgent,
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
    });
  } catch (error) {
    logger.error({ err: error, action: input.action }, 'audit log write failed');
    throw error;
  }
}
