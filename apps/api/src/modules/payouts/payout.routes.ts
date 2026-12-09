import {
  Role,
  buildPageMeta,
  objectIdSchema,
  payoutBatchCreateSchema,
  payoutFailedSchema,
  payoutHoldSchema,
  payoutListQuerySchema,
  payoutPaidSchema,
  payoutRejectSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { publisherBalances } from '@/modules/earnings/earnings.service';

import * as payouts from './payout.service';
import { monthlyStatementPdf, payoutStatementPdf } from './statements';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const monthParams = { params: z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/) }) };
const fyParams = { params: z.strictObject({ fy: z.string().regex(/^\d{4}-\d{2}$/) }) };
const listSchemas = { query: payoutListQuerySchema };
const holdSchemas = { ...idParams, body: payoutHoldSchema };
const rejectSchemas = { ...idParams, body: payoutRejectSchema };
const paidSchemas = { ...idParams, body: payoutPaidSchema };
const failedSchemas = { ...idParams, body: payoutFailedSchema };
const batchSchemas = { body: payoutBatchCreateSchema };

const sendFile = (
  res: Response,
  file: { body: Buffer | string; fileName: string },
  type: string,
) => {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.body);
};

/** /api/v1/publisher/payouts (PAY-01, PAY-05): balances, history and statements. */
export const publisherPayoutsRouter: Router = Router();
publisherPayoutsRouter.use(authorize({ roles: [Role.Publisher] }));
publisherPayoutsRouter.get('/balances', (async (req, res) => {
  ok(res, await publisherBalances(authOf(req).userId));
}) as RequestHandler);
publisherPayoutsRouter.get('/', (async (req, res) => {
  const { items, total } = await payouts.listPayouts({
    page: 1,
    limit: 100,
    publisherId: authOf(req).userId,
  });
  ok(res, items, buildPageMeta(1, 100, total));
}) as RequestHandler);
publisherPayoutsRouter.get('/:id/statement', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  sendFile(res, await payoutStatementPdf(params.id, authOf(req).userId), 'application/pdf');
}) as RequestHandler);
publisherPayoutsRouter.get('/statements/:month', validate(monthParams), (async (req, res) => {
  const { params } = valid(req, monthParams);
  sendFile(res, await monthlyStatementPdf(authOf(req).userId, params.month), 'application/pdf');
}) as RequestHandler);
publisherPayoutsRouter.get('/tds/:fy', validate(fyParams), (async (req, res) => {
  const { params } = valid(req, fyParams);
  const csv = await payouts.tdsSummaryCsv(authOf(req).userId, params.fy);
  sendFile(
    res,
    { body: csv, fileName: `adspherio-tds-FY${params.fy}.csv` },
    'text/csv; charset=utf-8',
  );
}) as RequestHandler);

/** /api/v1/admin/payouts (PAY-04, ADM-07): the payout queue. Every action is audit logged. */
export const adminPayoutsRouter: Router = Router();
adminPayoutsRouter.use(authorize({ roles: [Role.Admin] }));
adminPayoutsRouter.get('/', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, total } = await payouts.listPayouts(query);
  ok(res, items, buildPageMeta(query.page, query.limit, total));
}) as RequestHandler);
adminPayoutsRouter.get('/batches', (async (_req, res) => {
  ok(res, await payouts.listBatches());
}) as RequestHandler);
adminPayoutsRouter.post('/batches', validate(batchSchemas), (async (req, res) => {
  const { body } = valid(req, batchSchemas);
  ok(res, await payouts.createMonthlyPayouts(body.month, requestContext(req)));
}) as RequestHandler);
adminPayoutsRouter.post('/batches/:month/bank-file', validate(monthParams), (async (req, res) => {
  const { params } = valid(req, monthParams);
  const file = await payouts.exportBankFile(params.month, requestContext(req));
  sendFile(
    res,
    { body: file.csv, fileName: `adspherio-payouts-${params.month}.csv` },
    'text/csv; charset=utf-8',
  );
}) as RequestHandler);
adminPayoutsRouter.get('/:id/statement', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  sendFile(res, await payoutStatementPdf(params.id), 'application/pdf');
}) as RequestHandler);
adminPayoutsRouter.post('/:id/approve', validate(idParams), (async (req, res) => {
  const { params } = valid(req, idParams);
  ok(res, await payouts.approvePayout(params.id, requestContext(req)));
}) as RequestHandler);
adminPayoutsRouter.post('/:id/hold', validate(holdSchemas), (async (req, res) => {
  const { params, body } = valid(req, holdSchemas);
  ok(res, await payouts.holdPayout(params.id, body.reason, requestContext(req)));
}) as RequestHandler);
adminPayoutsRouter.post('/:id/reject', validate(rejectSchemas), (async (req, res) => {
  const { params, body } = valid(req, rejectSchemas);
  ok(res, await payouts.rejectPayout(params.id, body.reason, requestContext(req)));
}) as RequestHandler);
adminPayoutsRouter.post('/:id/paid', validate(paidSchemas), (async (req, res) => {
  const { params, body } = valid(req, paidSchemas);
  ok(
    res,
    await payouts.markPaid(
      params.id,
      body.utr,
      body.paidAt ? new Date(body.paidAt) : new Date(),
      requestContext(req),
    ),
  );
}) as RequestHandler);
adminPayoutsRouter.post('/:id/failed', validate(failedSchemas), (async (req, res) => {
  const { params, body } = valid(req, failedSchemas);
  ok(res, await payouts.markFailed(params.id, body.reason, requestContext(req)));
}) as RequestHandler);
