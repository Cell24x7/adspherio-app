import { notificationListQuerySchema, objectIdSchema } from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { ALL_ROLES, authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as service from './notification.service';

const listSchemas = { query: notificationListQuerySchema };
const idSchemas = { params: z.strictObject({ id: objectIdSchema }) };

const list: RequestHandler = async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, meta } = await service.listNotifications(authOf(req).userId, query);
  ok(res, items, meta);
};

const count: RequestHandler = async (req, res) => {
  ok(res, { unread: await service.unreadCount(authOf(req).userId) });
};

const read: RequestHandler = async (req, res) => {
  const { params } = valid(req, idSchemas);
  await service.markRead(authOf(req).userId, params.id);
  res.status(204).end();
};

const readAll: RequestHandler = async (req, res) => {
  ok(res, { updated: await service.markAllRead(authOf(req).userId) });
};

/** /api/v1/notifications (NTF-02): own notifications only, any role and status. */
export const notificationsRouter: Router = Router();
notificationsRouter.use(authorize({ roles: ALL_ROLES, active: false }));
notificationsRouter.get('/', validate(listSchemas), list);
notificationsRouter.get('/unread-count', count);
notificationsRouter.post('/read-all', readAll);
notificationsRouter.post('/:id/read', validate(idSchemas), read);
