import {
  Role,
  advertiserProfileRequestSchema,
  publisherProfileRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as service from './profile.service';

const advertiserSchemas = { body: advertiserProfileRequestSchema };
const publisherSchemas = { body: publisherProfileRequestSchema };

/** /api/v1/advertiser/profile (ACC-01). Any status: the profile is filled in before approval. */
export const advertiserProfileRouter: Router = Router();
advertiserProfileRouter.use(authorize({ roles: [Role.Advertiser], active: false }));
advertiserProfileRouter.get('/', (async (req, res) => {
  ok(res, await service.getAdvertiserProfile(authOf(req).userId));
}) as RequestHandler);
advertiserProfileRouter.put('/', validate(advertiserSchemas), (async (req, res) => {
  const { body } = valid(req, advertiserSchemas);
  ok(res, await service.saveAdvertiserProfile(authOf(req).userId, body, requestContext(req)));
}) as RequestHandler);
advertiserProfileRouter.post('/submit', (async (req, res) => {
  await service.submitForApproval(authOf(req).userId, 'advertiser', requestContext(req));
  res.status(204).end();
}) as RequestHandler);

/** /api/v1/publisher/profile (ACC-02). */
export const publisherProfileRouter: Router = Router();
publisherProfileRouter.use(authorize({ roles: [Role.Publisher], active: false }));
publisherProfileRouter.get('/', (async (req, res) => {
  ok(res, await service.getPublisherProfile(authOf(req).userId));
}) as RequestHandler);
publisherProfileRouter.put('/', validate(publisherSchemas), (async (req, res) => {
  const { body } = valid(req, publisherSchemas);
  ok(res, await service.savePublisherProfile(authOf(req).userId, body, requestContext(req)));
}) as RequestHandler);
publisherProfileRouter.post('/submit', (async (req, res) => {
  await service.submitForApproval(authOf(req).userId, 'publisher', requestContext(req));
  res.status(204).end();
}) as RequestHandler);
