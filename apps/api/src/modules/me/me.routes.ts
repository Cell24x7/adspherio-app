import {
  changeEmailRequestSchema,
  regenerateBackupCodesRequestSchema,
  twoFactorConfirmRequestSchema,
  twoFactorDisableRequestSchema,
  objectIdSchema,
  updateMeRequestSchema,
  updateNotificationPrefsRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { ALL_ROLES, authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { getMe } from '@/modules/auth/auth.service';
import * as twoFactor from '@/modules/auth/twoFactor.service';
import { listPreferences, updatePreferences } from '@/modules/notifications/notification.service';

import * as meService from './me.service';

const updateSchemas = { body: updateMeRequestSchema };
const emailSchemas = { body: changeEmailRequestSchema };
const sessionParams = { params: z.strictObject({ id: objectIdSchema }) };
const prefsSchemas = { body: updateNotificationPrefsRequestSchema };
const confirm2faSchemas = { body: twoFactorConfirmRequestSchema };
const disable2faSchemas = { body: twoFactorDisableRequestSchema };
const backupSchemas = { body: regenerateBackupCodesRequestSchema };

const setup2faHandler: RequestHandler = async (req, res) => {
  ok(res, await twoFactor.startSetup(authOf(req).userId));
};

const confirm2faHandler: RequestHandler = async (req, res) => {
  const { body } = valid(req, confirm2faSchemas);
  ok(res, {
    backupCodes: await twoFactor.confirmSetup(authOf(req).userId, body.code, requestContext(req)),
  });
};

const disable2faHandler: RequestHandler = async (req, res) => {
  const { body } = valid(req, disable2faSchemas);
  await twoFactor.disable(authOf(req).userId, body, requestContext(req));
  res.status(204).end();
};

const backupCodesHandler: RequestHandler = async (req, res) => {
  const { body } = valid(req, backupSchemas);
  ok(res, {
    backupCodes: await twoFactor.regenerateBackupCodes(
      authOf(req).userId,
      body.code,
      requestContext(req),
    ),
  });
};

const getMeHandler: RequestHandler = async (req, res) => ok(res, await getMe(authOf(req).userId));

const updateMeHandler: RequestHandler = async (req, res) => {
  const { body } = valid(req, updateSchemas);
  ok(res, await meService.updateMe(authOf(req).userId, body, requestContext(req)));
};

const changeEmailHandler: RequestHandler = async (req, res) => {
  const { body } = valid(req, emailSchemas);
  await meService.requestEmailChange(authOf(req).userId, body, requestContext(req));
  res
    .status(202)
    .json({ success: true, data: { message: 'Check the new inbox for a confirmation link.' } });
};

const cancelEmailHandler: RequestHandler = async (req, res) => {
  await meService.cancelEmailChange(authOf(req).userId, requestContext(req));
  res.status(204).end();
};

const sessionsHandler: RequestHandler = async (req, res) => {
  const auth = authOf(req);
  ok(res, await meService.listSessions(auth.userId, auth.sessionId));
};

const revokeSessionHandler: RequestHandler = async (req, res) => {
  const { params } = valid(req, sessionParams);
  await meService.revokeSession(authOf(req).userId, params.id, requestContext(req));
  res.status(204).end();
};

const prefsHandler: RequestHandler = async (req, res) => {
  const auth = authOf(req);
  ok(res, await listPreferences(auth.userId, auth.role));
};

const updatePrefsHandler: RequestHandler = async (req, res) => {
  const auth = authOf(req);
  const { body } = valid(req, prefsSchemas);
  await updatePreferences(auth.userId, body.prefs);
  ok(res, await listPreferences(auth.userId, auth.role));
};

/**
 * /api/v1/me: any role and any status (pending users can fix their details).
 * GET /me also works for admins who have not set up 2FA yet (the web app needs it to redirect).
 */
export const meRouter: Router = Router();
const beforeTwoFactor = authorize({ roles: ALL_ROLES, active: false, allowWithoutTwoFactor: true });
meRouter.get('/', beforeTwoFactor, getMeHandler);
// 2FA setup must work for admins who do not have it yet (AUTH-04).
meRouter.post('/2fa/setup', beforeTwoFactor, setup2faHandler);
meRouter.post('/2fa/confirm', beforeTwoFactor, validate(confirm2faSchemas), confirm2faHandler);
meRouter.use(authorize({ roles: ALL_ROLES, active: false }));
meRouter.patch('/', validate(updateSchemas), updateMeHandler);
meRouter.post('/email', validate(emailSchemas), changeEmailHandler);
meRouter.delete('/email', cancelEmailHandler);
meRouter.get('/summary', (async (req, res) => {
  const auth = authOf(req);
  ok(res, await meService.getSummary(auth.userId, auth.role));
}) as RequestHandler);
meRouter.get('/sessions', sessionsHandler);
meRouter.delete('/sessions/:id', validate(sessionParams), revokeSessionHandler);
meRouter.get('/notification-preferences', prefsHandler);
meRouter.put('/notification-preferences', validate(prefsSchemas), updatePrefsHandler);
meRouter.post('/2fa/disable', validate(disable2faSchemas), disable2faHandler);
meRouter.post('/2fa/backup-codes', validate(backupSchemas), backupCodesHandler);
