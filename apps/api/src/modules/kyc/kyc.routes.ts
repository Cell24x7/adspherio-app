import {
  IFSC_PATTERN,
  Role,
  buildPageMeta,
  kycListQuerySchema,
  kycRejectSchema,
  kycSubmitSchema,
  objectIdSchema,
  payoutMethodSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as kyc from './kyc.service';

const submitSchemas = { body: kycSubmitSchema };
const methodSchemas = { body: payoutMethodSchema };
const ifscSchemas = {
  params: z.strictObject({ ifsc: z.string().trim().toUpperCase().regex(IFSC_PATTERN) }),
};
const userParams = { params: z.strictObject({ userId: objectIdSchema }) };
const listSchemas = { query: kycListQuerySchema };
const rejectSchemas = { ...userParams, body: kycRejectSchema };
const documentSchemas = {
  params: z.strictObject({
    userId: objectIdSchema,
    type: z.enum(['pan_card', 'cancelled_cheque', 'gst_certificate', 'other']),
  }),
};

/** /api/v1/publisher/kyc (PAY-02, PAY-03). */
export const publisherKycRouter: Router = Router();
publisherKycRouter.use(authorize({ roles: [Role.Publisher] }));
publisherKycRouter.get('/', (async (req, res) => {
  ok(res, await kyc.getKyc(authOf(req).userId));
}) as RequestHandler);
publisherKycRouter.put('/', validate(submitSchemas), (async (req, res) => {
  const { body } = valid(req, submitSchemas);
  ok(res, await kyc.submitKyc(authOf(req).userId, body, requestContext(req)));
}) as RequestHandler);
publisherKycRouter.patch('/method', validate(methodSchemas), (async (req, res) => {
  const { body } = valid(req, methodSchemas);
  ok(res, await kyc.setPayoutMethod(authOf(req).userId, body.preferredMethod, requestContext(req)));
}) as RequestHandler);
publisherKycRouter.get('/ifsc/:ifsc', validate(ifscSchemas), (async (req, res) => {
  const { params } = valid(req, ifscSchemas);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  ok(res, await kyc.lookupIfsc(params.ifsc));
}) as RequestHandler);

/** /api/v1/admin/kyc (PAY-02, ADM-07): the review queue. Every view and decision is audit logged. */
export const adminKycRouter: Router = Router();
adminKycRouter.use(authorize({ roles: [Role.Admin] }));
adminKycRouter.get('/', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, total } = await kyc.listKyc(query);
  ok(res, items, buildPageMeta(query.page, query.limit, total));
}) as RequestHandler);
adminKycRouter.get('/:userId', validate(userParams), (async (req, res) => {
  const { params } = valid(req, userParams);
  ok(res, await kyc.adminKyc(params.userId));
}) as RequestHandler);
adminKycRouter.get('/:userId/documents/:type', validate(documentSchemas), (async (req, res) => {
  const { params } = valid(req, documentSchemas);
  ok(res, { url: await kyc.kycDocumentUrl(params.userId, params.type, requestContext(req)) });
}) as RequestHandler);
adminKycRouter.post('/:userId/reveal-pan', validate(userParams), (async (req, res) => {
  const { params } = valid(req, userParams);
  ok(res, { pan: await kyc.revealPan(params.userId, requestContext(req)) });
}) as RequestHandler);
adminKycRouter.post('/:userId/approve', validate(userParams), (async (req, res) => {
  const { params } = valid(req, userParams);
  ok(res, await kyc.decideKyc(params.userId, { approve: true }, requestContext(req)));
}) as RequestHandler);
adminKycRouter.post('/:userId/reject', validate(rejectSchemas), (async (req, res) => {
  const { params, body } = valid(req, rejectSchemas);
  ok(
    res,
    await kyc.decideKyc(
      params.userId,
      { approve: false, reason: body.reason },
      requestContext(req),
    ),
  );
}) as RequestHandler);
