import { Role, financeListQuerySchema } from '@adspherio/shared';
import { Router, type RequestHandler, type Response } from 'express';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { audit } from '@/modules/audit/audit.service';

import * as finance from './finance.service';

const listSchemas = { query: financeListQuerySchema };

const sendCsv = (res: Response, csv: string, name: string) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(csv);
};

/** /api/v1/admin/finance (ADM-07): payments, ledger and reconciliation, with CSV exports. */
export const adminFinanceRouter: Router = Router();
adminFinanceRouter.use(authorize({ roles: [Role.Admin] }));

adminFinanceRouter.get('/payments', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, meta } = await finance.listPayments(query);
  if (query.format === 'csv') {
    await audit(requestContext(req), {
      action: 'finance.export',
      targetType: 'payments',
      note: `${String(items.length)} rows`,
    });
    sendCsv(res, finance.paymentsCsv(items), 'adspherio-payments.csv');
    return;
  }
  ok(res, items, meta);
}) as RequestHandler);

adminFinanceRouter.get('/ledger', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, meta } = await finance.listLedger(query);
  if (query.format === 'csv') {
    await audit(requestContext(req), {
      action: 'finance.export',
      targetType: 'ledger',
      note: `${String(items.length)} rows`,
    });
    sendCsv(res, finance.ledgerCsv(items), 'adspherio-ledger.csv');
    return;
  }
  ok(res, items, meta);
}) as RequestHandler);

adminFinanceRouter.get('/reconciliations', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  const { items, meta } = await finance.listReconciliations(query);
  ok(res, items, meta);
}) as RequestHandler);
