import {
  Role,
  buildPageMeta,
  objectIdSchema,
  refundApproveSchema,
  refundCompleteSchema,
  refundListQuerySchema,
  refundRejectSchema,
  refundRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as refunds from './refund.service';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const requestSchemas = { body: refundRequestSchema };
const listSchemas = { query: refundListQuerySchema };
const approveSchemas = { ...idParams, body: refundApproveSchema };
const rejectSchemas = { ...idParams, body: refundRejectSchema };
const completeSchemas = { ...idParams, body: refundCompleteSchema };

/** /api/v1/advertiser/refunds (WAL-06): the advertiser's own refunds. */
export const advertiserRefundsRouter: Router = Router();
advertiserRefundsRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserRefundsRouter.get('/', (async (req, res) => {
  const { items, total } = await refunds.listRefunds({
    page: 1,
    limit: 50,
    advertiserId: authOf(req).userId,
  });
  ok(res, items, buildPageMeta(1, 50, total));
}) as RequestHandler);
advertiserRefundsRouter.post('/', validate(requestSchemas), (async (req, res) => {
  const { body } = valid(req, requestSchemas);
  created(res, await refunds.requestRefund(authOf(req).userId, body, requestContext(req)));
}) as RequestHandler);

/** /api/v1/admin/refunds (WAL-06, ADM-07): review and pay refunds. Audit logged. */
export const adminRefundsRouter: Router = Router();
adminRefundsRouter.use(authorize({ roles: [Role.Admin] }));
adminRefundsRouter.get('/', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, total } = await refunds.listRefunds(query);
  ok(res, items, buildPageMeta(query.page, query.limit, total));
}) as RequestHandler);
adminRefundsRouter.post('/:id/approve', validate(approveSchemas), (async (req, res) => {
  const { params, body } = valid(req, approveSchemas);
  ok(res, await refunds.approveRefund(params.id, body.method, requestContext(req)));
}) as RequestHandler);
adminRefundsRouter.post('/:id/reject', validate(rejectSchemas), (async (req, res) => {
  const { params, body } = valid(req, rejectSchemas);
  ok(res, await refunds.rejectRefund(params.id, body.reason, requestContext(req)));
}) as RequestHandler);
adminRefundsRouter.post('/:id/complete', validate(completeSchemas), (async (req, res) => {
  const { params, body } = valid(req, completeSchemas);
  ok(res, await refunds.completeManualRefund(params.id, body.reference, requestContext(req)));
}) as RequestHandler);
adminRefundsRouter.post('/:id/refresh', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  ok(res, await refunds.refreshRefund(params.id, requestContext(req)));
}) as RequestHandler);
