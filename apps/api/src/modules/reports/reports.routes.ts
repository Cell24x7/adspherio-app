import { Role, reportExportQuerySchema, reportQuerySchema } from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { getQueue, QUEUE, SYSTEM_JOB } from '@/jobs/queues';
import { notFound } from '@/lib/errors';
import { ok } from '@/lib/http';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import { EXPORT_ID } from './export.storage';
import {
  EXPORT_NOW_ROWS,
  buildFile,
  collectRows,
  exportFileName,
  getSignedUrlFor,
} from './export.service';
import { runReport, type ReportScope } from './reports.service';

const listSchemas = { query: reportQuerySchema };
const exportSchemas = { query: reportExportQuerySchema };
const downloadSchemas = { params: z.strictObject({ exportId: z.string().regex(EXPORT_ID) }) };

const scopeOf = (req: Parameters<RequestHandler>[0]): ReportScope => {
  const auth = authOf(req);
  return { role: auth.role, userId: auth.userId };
};

/** /api/v1/reports (RPT-01, RPT-06): every role, scoped to what they own. */
export const reportsRouter: Router = Router();
reportsRouter.use(authorize({ roles: [Role.Admin, Role.Advertiser, Role.Publisher] }));

reportsRouter.get('/', validate(listSchemas), (async (req, res) => {
  const { query } = valid(req, listSchemas);
  res.setHeader('Cache-Control', 'private, max-age=30');
  ok(res, await runReport(query, scopeOf(req)));
}) as RequestHandler);

reportsRouter.get('/export', validate(exportSchemas), (async (req, res) => {
  const { query } = valid(req, exportSchemas);
  const scope = scopeOf(req);
  const { format, ...report } = query;
  const first = await runReport({ ...report, page: 1, limit: 1 }, scope);
  if (first.meta.total > EXPORT_NOW_ROWS) {
    // Big export (R8): made in the background, announced by a notification.
    await getQueue(QUEUE.system).add(SYSTEM_JOB.reportsExport, { scope, query: report, format });
    res.status(202).json({ success: true, data: { queued: true, rows: first.meta.total } });
    return;
  }
  const { rows } = await collectRows(report, scope, EXPORT_NOW_ROWS);
  const file = await buildFile(rows, scope.role, format);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${exportFileName(report, format)}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.body);
}) as RequestHandler);

/** A fresh 5-minute link to one of the user's own background exports. */
reportsRouter.get('/exports/:exportId', validate(downloadSchemas), (async (req, res) => {
  const { params } = valid(req, downloadSchemas);
  const url = await getSignedUrlFor(authOf(req).userId, params.exportId);
  if (!url) throw notFound('This export has expired. Please export the report again');
  ok(res, { url });
}) as RequestHandler);
