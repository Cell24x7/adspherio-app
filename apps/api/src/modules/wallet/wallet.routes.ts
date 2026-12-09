import {
  Role,
  createTopupRequestSchema,
  invoiceQuerySchema,
  ledgerQuerySchema,
  lowBalanceAlertRequestSchema,
  objectIdSchema,
  verifyPaymentRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { downloadUrl, listInvoices } from '@/modules/billing/billing.service';
import * as payments from '@/modules/payments/payments.service';

import * as wallet from './wallet.service';

const ledgerSchemas = { query: ledgerQuerySchema };
const exportSchemas = { query: ledgerQuerySchema.omit({ page: true, limit: true }) };
const alertSchemas = { body: lowBalanceAlertRequestSchema };
const topupSchemas = { body: createTopupRequestSchema };
const verifySchemas = { body: verifyPaymentRequestSchema };
const orderParams = {
  params: z.strictObject({ orderId: z.string().regex(/^order_[A-Za-z0-9_-]{5,60}$/) }),
};
const testSchemas = {
  ...orderParams,
  body: z.strictObject({ outcome: z.enum(['success', 'fail']) }),
};
const invoiceListSchemas = { query: invoiceQuerySchema };
const idParams = { params: z.strictObject({ id: objectIdSchema }) };

const h = (fn: RequestHandler) => fn;

/** /api/v1/advertiser/wallet (WAL-02, WAL-03, WAL-04): active advertisers, own wallet only. */
export const walletRouter: Router = Router();
walletRouter.use(authorize({ roles: [Role.Advertiser] }));

walletRouter.get(
  '/',
  h(async (req, res) => ok(res, await wallet.walletSummary(authOf(req).userId))),
);
walletRouter.get(
  '/transactions',
  validate(ledgerSchemas),
  h(async (req, res) => {
    const { query } = valid(req, ledgerSchemas);
    const { items, meta } = await wallet.listLedger(authOf(req).userId, query);
    ok(res, items, meta);
  }),
);
walletRouter.get(
  '/transactions/export',
  validate(exportSchemas),
  h(async (req, res) => {
    const { query } = valid(req, exportSchemas);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="adspherio-transactions-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.send(await wallet.ledgerCsv(authOf(req).userId, query));
  }),
);
walletRouter.put(
  '/alert',
  validate(alertSchemas),
  h(async (req, res) => {
    const { body } = valid(req, alertSchemas);
    ok(
      res,
      await wallet.setLowBalanceAlert(
        authOf(req).userId,
        body.lowBalanceAlertPaise,
        requestContext(req),
      ),
    );
  }),
);

walletRouter.post(
  '/topups/quote',
  validate(topupSchemas),
  h(async (req, res) => {
    const { body } = valid(req, topupSchemas);
    const {
      supplierGstCode: _s,
      customerGstCode: _c,
      ...quote
    } = await payments.quoteTopup(authOf(req).userId, body.creditPaise);
    ok(res, quote);
  }),
);
walletRouter.post(
  '/topups',
  validate(topupSchemas),
  h(async (req, res) => {
    const { body } = valid(req, topupSchemas);
    created(
      res,
      await payments.createTopup(authOf(req).userId, body.creditPaise, requestContext(req)),
    );
  }),
);
walletRouter.post(
  '/topups/verify',
  validate(verifySchemas),
  h(async (req, res) => {
    const { body } = valid(req, verifySchemas);
    ok(res, await payments.verifyCheckout(authOf(req).userId, body, requestContext(req)));
  }),
);
walletRouter.get(
  '/topups/:orderId',
  validate(orderParams),
  h(async (req, res) => {
    const { params } = valid(req, orderParams);
    ok(res, await payments.getOrder(authOf(req).userId, params.orderId));
  }),
);
walletRouter.post(
  '/topups/:orderId/test-complete',
  validate(testSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, testSchemas);
    ok(
      res,
      await payments.completeTestPayment(
        authOf(req).userId,
        params.orderId,
        body.outcome,
        requestContext(req),
      ),
    );
  }),
);

walletRouter.get(
  '/invoices',
  validate(invoiceListSchemas),
  h(async (req, res) => {
    const { query } = valid(req, invoiceListSchemas);
    const { items, meta } = await listInvoices({ ...query, advertiserId: authOf(req).userId });
    ok(res, items, meta);
  }),
);
walletRouter.get(
  '/invoices/:id/download',
  validate(idParams),
  h(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, await downloadUrl('invoice', params.id, authOf(req).userId));
  }),
);
