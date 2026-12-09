import {
  Role,
  contactMessageListQuerySchema,
  contactMessageRequestSchema,
  objectIdSchema,
} from '@adspherio/shared';
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { env } from '@/config/env';
import { ok } from '@/lib/http';
import { LIMITS, rateLimit } from '@/lib/rateLimit';
import { requestContext } from '@/lib/requestContext';
import { authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as service from './contact.service';

const contactSchemas = { body: contactMessageRequestSchema };
const listSchemas = { query: contactMessageListQuerySchema };
const idParams = { params: z.strictObject({ id: objectIdSchema }) };

/** A form post (no JavaScript) is answered with a redirect; a fetch with JSON. */
const isFormPost = (req: express.Request) =>
  typeof req.is('application/x-www-form-urlencoded') === 'string';

function answer(req: express.Request, res: express.Response): void {
  if (isFormPost(req)) {
    res.redirect(303, `${env.PUBLIC_SITE_URL}/contact/thanks`);
    return;
  }
  res.status(201).json({ success: true });
}

/** Turns a form post into the JSON shape before validation. */
const normaliseFormPost: RequestHandler = (req, _res, next) => {
  if (isFormPost(req) && req.body && typeof req.body === 'object') {
    req.body = service.normaliseFormPost({ ...(req.body as Record<string, unknown>) });
  }
  next();
};

/** Spam trap filled: answer like a success, keep and send nothing. */
const honeypot: RequestHandler = (req, res, next) => {
  if (service.isHoneypotFilled(req.body)) {
    answer(req, res);
    return;
  }
  next();
};

/**
 * POST /api/v1/public/contact (plan 08, website plan C2): the contact form on adspherio.com.
 * No login. CORS for the website is set in app.ts.
 */
export const publicContactRouter: Router = Router();
publicContactRouter.post(
  '/contact',
  express.urlencoded({ extended: false, limit: '20kb', parameterLimit: 20 }),
  rateLimit(LIMITS.contactPerIp),
  normaliseFormPost,
  honeypot,
  validate(contactSchemas),
  (async (req, res) => {
    const { body } = valid(req, contactSchemas);
    await service.submitContactMessage(body, requestContext(req));
    answer(req, res);
  }) as RequestHandler,
);

/** /api/v1/admin/contact-messages: admins with 2FA. Every change is audit-logged. */
export const adminContactRouter: Router = Router();
adminContactRouter.use(authorize({ roles: [Role.Admin] }));
adminContactRouter.get('/', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, meta } = await service.listContactMessages(query);
  ok(res, items, meta);
}) as RequestHandler);
adminContactRouter.post('/:id/handled', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  ok(res, await service.markContactMessageHandled(params.id, requestContext(req)));
}) as RequestHandler);
adminContactRouter.delete('/:id', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  await service.deleteContactMessage(params.id, requestContext(req));
  res.status(204).end();
}) as RequestHandler);
