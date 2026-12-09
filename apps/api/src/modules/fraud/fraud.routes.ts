import {
  Role,
  blocklistCreateSchema,
  blocklistQuerySchema,
  blocklistUpdateSchema,
  buildPageMeta,
  earningsHoldSchema,
  fraudAlertUpdateSchema,
  fraudOverviewQuerySchema,
  objectIdSchema,
  reversalRequestSchema,
  type BlocklistItem,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { trusted, type Types } from 'mongoose';
import { z } from 'zod';

import { badRequest, conflict, notFound } from '@/lib/errors';
import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { audit } from '@/modules/audit/audit.service';
import { cidrRange, ipKey } from '@/modules/serving/ipRanges';

import { BlocklistModel, type Blocklist } from './blocklist.model';
import { reverseSiteTraffic } from './fraud.service';
import { fraudOverview, setEarningsHold, updateAlert } from './fraudOverview.service';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const listSchemas = { query: blocklistQuerySchema };
const createSchemas = { body: blocklistCreateSchema };
const updateSchemas = { ...idParams, body: blocklistUpdateSchema };
const reversalSchemas = { body: reversalRequestSchema };

type Row = Omit<Blocklist, 'createdBy'> & {
  createdAt: Date;
  createdBy?: { name: string; email: string } | Types.ObjectId | null;
};

const toItem = (row: Row): BlocklistItem => ({
  id: row._id.toString(),
  type: row.type,
  value: row.value,
  reason: row.reason,
  active: row.active,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  createdBy:
    row.createdBy && 'email' in row.createdBy
      ? { name: row.createdBy.name, email: row.createdBy.email }
      : null,
  createdAt: row.createdAt.toISOString(),
});

/** Exact checks the shared schema cannot do: real IPs and CIDRs, single IPs as /32 or /128. */
function normalise(type: string, value: string): string {
  const v = value.trim().toLowerCase();
  if (type === 'ip') {
    const key = ipKey(v);
    if (!key)
      throw badRequest('Enter a valid IP address', [{ path: 'value', message: 'Invalid IP' }]);
    return `${v}/${key.family === 4 ? '32' : '128'}`;
  }
  if (type === 'ip_range') {
    if (!cidrRange(v))
      throw badRequest('Enter a valid range', [{ path: 'value', message: 'Invalid range' }]);
    return v;
  }
  return v;
}

/** /api/v1/admin/fraud: blocklist (FRD-02) and reversals (FRD-05). Admins with 2FA. */
export const adminFraudRouter: Router = Router();
adminFraudRouter.use(authorize({ roles: [Role.Admin] }));

adminFraudRouter.get('/blocklist', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const filter: Record<string, unknown> = {};
  if (query.type) filter.type = query.type;
  if (query.active) filter.active = query.active === 'true';
  if (query.source === 'manual') filter.reason = trusted({ $not: /^datacenter:/ });
  if (query.source === 'datacenter') filter.reason = trusted({ $regex: /^datacenter:/ });
  if (query.q) {
    const escaped = query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.value = trusted({ $regex: escaped, $options: 'i' });
  }
  const [rows, total] = await Promise.all([
    BlocklistModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .populate('createdBy', 'name email')
      .lean<Row[]>(),
    BlocklistModel.countDocuments(filter),
  ]);
  ok(res, rows.map(toItem), buildPageMeta(query.page, query.limit, total));
}) as RequestHandler);

adminFraudRouter.post('/blocklist', validate(createSchemas), (async (req, res) => {
  const { body } = valid(req, createSchemas);
  const ctx = requestContext(req);
  const value = normalise(body.type, body.value);
  try {
    const row = await BlocklistModel.create({
      type: body.type === 'ip' ? 'ip' : body.type,
      value,
      reason: body.reason,
      active: true,
      ...(body.expiresAt ? { expiresAt: new Date(body.expiresAt) } : {}),
      ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
    });
    await audit(ctx, {
      action: 'blocklist.add',
      targetType: 'blocklist',
      targetId: row._id,
      after: { type: row.type, value: row.value },
      note: body.reason,
    });
    await row.populate('createdBy', 'name email');
    created(res, toItem(row.toObject() as Row));
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw conflict('This rule already exists');
    throw error;
  }
}) as RequestHandler);

adminFraudRouter.patch('/blocklist/:id', validate(updateSchemas), (async (req, res) => {
  const { params, body } = valid(req, updateSchemas);
  const row = await BlocklistModel.findById(params.id);
  if (!row) throw notFound('Rule not found');
  const before = row.active;
  row.active = body.active;
  await row.save();
  await audit(requestContext(req), {
    action: body.active ? 'blocklist.enable' : 'blocklist.disable',
    targetType: 'blocklist',
    targetId: row._id,
    before: { active: before },
    after: { active: body.active },
  });
  ok(res, toItem(row.toObject() as Row));
}) as RequestHandler);

adminFraudRouter.post('/reversals', validate(reversalSchemas), (async (req, res) => {
  const { body } = valid(req, reversalSchemas);
  ok(
    res,
    await reverseSiteTraffic(
      {
        siteId: body.siteId,
        from: new Date(body.from),
        to: new Date(body.to),
        reason: body.reason,
      },
      requestContext(req),
    ),
  );
}) as RequestHandler);

// --- FRD-06: fraud dashboard ---

const overviewSchemas = { query: fraudOverviewQuerySchema };
const alertSchemas = { ...idParams, body: fraudAlertUpdateSchema };
const holdSchemas = { ...idParams, body: earningsHoldSchema };

adminFraudRouter.get('/overview', validate(overviewSchemas), (async (req, res) => {
  const { query } = valid(req, overviewSchemas);
  ok(res, await fraudOverview(query.days));
}) as RequestHandler);

adminFraudRouter.post('/alerts/:id', validate(alertSchemas), (async (req, res) => {
  const { params, body } = valid(req, alertSchemas);
  await updateAlert(params.id, body.status, body.note, requestContext(req));
  res.status(204).end();
}) as RequestHandler);

/** Hold or release a publisher's earnings (`:id` = publisher user id). */
adminFraudRouter.post('/publishers/:id/earnings-hold', validate(holdSchemas), (async (req, res) => {
  const { params, body } = valid(req, holdSchemas);
  await setEarningsHold(params.id, body.hold, body.reason, requestContext(req));
  res.status(204).end();
}) as RequestHandler);
