import {
  anonymiseUserRequestSchema,
  emailSendingRequestSchema,
  Role,
  addAdminNoteRequestSchema,
  adminUserListQuerySchema,
  auditLogQuerySchema,
  invoiceQuerySchema,
  walletAdjustmentRequestSchema,
  inviteAdminRequestSchema,
  objectIdSchema,
  rejectUserRequestSchema,
  suspendUserRequestSchema,
  houseAdsCreditRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';
import { listAuditLogs } from '@/modules/audit/auditLog.service';
import { downloadUrl, listInvoices } from '@/modules/billing/billing.service';
import {
  getEmailSending,
  removeEmailSending,
  saveEmailSending,
  sendEmailSendingTest,
} from '@/modules/email/emailSending.service';
import { openHouseAds } from '@/modules/auth/auth.controller';
import { addHouseCredit, getHouseAdsInfo } from '@/modules/house/house.service';
import { addPlacementListRoutes } from '@/modules/placements/placement.routes';
import { adjustWallet } from '@/modules/wallet/wallet.service';

import * as users from './adminUsers.service';
import { anonymiseUser } from './anonymise.service';

const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const listSchemas = { query: adminUserListQuerySchema };
const exportSchemas = { query: adminUserListQuerySchema.omit({ page: true, limit: true }) };
const rejectSchemas = { ...idParams, body: rejectUserRequestSchema };
const suspendSchemas = { ...idParams, body: suspendUserRequestSchema };
const anonymiseSchemas = { ...idParams, body: anonymiseUserRequestSchema };
const noteSchemas = { ...idParams, body: addAdminNoteRequestSchema };
const inviteSchemas = { body: inviteAdminRequestSchema };
const auditSchemas = { query: auditLogQuerySchema };
const adjustSchemas = { ...idParams, body: walletAdjustmentRequestSchema };
const invoiceListSchemas = {
  query: invoiceQuerySchema.extend({ advertiserId: objectIdSchema.optional() }),
};

const handler = (fn: RequestHandler) => fn;
const done =
  (status = 204): RequestHandler =>
  (_req, res) => {
    res.status(status).end();
  };

/**
 * /api/v1/admin: admins only, with 2FA on (AUTH-05, AUTH-04). Team management: super admin only.
 * Every action writes an audit log row (ADM-08).
 */
export const adminRouter: Router = Router();
adminRouter.use(authorize({ roles: [Role.Admin] }));

// --- ADM-02: users ---
adminRouter.get(
  '/users',
  validate(listSchemas),
  handler(async (req, res) => {
    const { query } = valid(req, listSchemas);
    const { items, meta } = await users.listUsers(query);
    ok(res, items, meta);
  }),
);
adminRouter.get(
  '/users/export',
  validate(exportSchemas),
  handler(async (req, res) => {
    const { query } = valid(req, exportSchemas);
    const csv = await users.exportUsersCsv(query, requestContext(req));
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="adspherio-${query.role}s-${date}.csv"`,
    );
    res.send(csv);
  }),
);
adminRouter.get(
  '/users/:id',
  validate(idParams),
  handler(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, await users.getUserDetail(params.id));
  }),
);
adminRouter.post(
  '/users/:id/approve',
  validate(idParams),
  handler(async (req, res, next) => {
    await users.approveUser(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/reject',
  validate(rejectSchemas),
  handler(async (req, res, next) => {
    const { params, body } = valid(req, rejectSchemas);
    await users.rejectUser(params.id, body, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/suspend',
  validate(suspendSchemas),
  handler(async (req, res, next) => {
    const { params, body } = valid(req, suspendSchemas);
    await users.suspendUser(params.id, body.reason, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/reactivate',
  validate(idParams),
  handler(async (req, res, next) => {
    await users.reactivateUser(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/resend-verification',
  validate(idParams),
  handler(async (req, res, next) => {
    await users.resendVerification(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/reset-2fa',
  validate(idParams),
  handler(async (req, res, next) => {
    await users.resetTwoFactor(
      valid(req, idParams).params.id,
      requestContext(req),
      authOf(req).isSuperAdmin,
    );
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/users/:id/notes',
  validate(noteSchemas),
  handler(async (req, res) => {
    const { params, body } = valid(req, noteSchemas);
    created(res, await users.addNote(params.id, body.text, requestContext(req)));
  }),
);

// --- AUTH-06: admin team (super admin only) ---
const superAdmin = authorize({ roles: [Role.Admin], superAdmin: true });
adminRouter.post(
  '/team/invite',
  superAdmin,
  validate(inviteSchemas),
  handler(async (req, res) => {
    const { body } = valid(req, inviteSchemas);
    created(res, await users.inviteAdmin(body, requestContext(req)));
  }),
);
adminRouter.post(
  '/team/:id/resend-invite',
  superAdmin,
  validate(idParams),
  handler(async (req, res, next) => {
    await users.resendInvite(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/team/:id/disable',
  superAdmin,
  validate(idParams),
  handler(async (req, res, next) => {
    await users.disableAdmin(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/team/:id/enable',
  superAdmin,
  validate(idParams),
  handler(async (req, res, next) => {
    await users.enableAdmin(valid(req, idParams).params.id, requestContext(req));
    done()(req, res, next);
  }),
);

// --- Email sending through MailFlow (read: admins; change and test: super admin only) ---
adminRouter.get(
  '/email-sending',
  handler(async (_req, res) => {
    ok(res, await getEmailSending());
  }),
);
adminRouter.put(
  '/email-sending',
  superAdmin,
  validate({ body: emailSendingRequestSchema }),
  handler(async (req, res) => {
    const { body } = valid(req, { body: emailSendingRequestSchema });
    ok(res, await saveEmailSending(body, requestContext(req)));
  }),
);
adminRouter.delete(
  '/email-sending',
  superAdmin,
  handler(async (req, res, next) => {
    await removeEmailSending(requestContext(req));
    done()(req, res, next);
  }),
);
adminRouter.post(
  '/email-sending/test',
  superAdmin,
  handler(async (req, res) => {
    ok(res, await sendEmailSendingTest(requestContext(req)));
  }),
);

// --- House ads: the super admin's own campaigns, run from the built-in house account ---
const houseCreditSchemas = { body: houseAdsCreditRequestSchema };
adminRouter.get(
  '/house-ads',
  superAdmin,
  handler(async (_req, res) => {
    ok(res, await getHouseAdsInfo());
  }),
);
adminRouter.post('/house-ads/open', superAdmin, openHouseAds);
adminRouter.post(
  '/house-ads/credit',
  superAdmin,
  validate(houseCreditSchemas),
  handler(async (req, res) => {
    const { body } = valid(req, houseCreditSchemas);
    const key = req.get('Idempotency-Key');
    ok(
      res,
      await addHouseCredit(
        body,
        requestContext(req),
        key && /^[\w-]{8,64}$/.test(key) ? key : undefined,
      ),
    );
  }),
);

// --- SEC-02: remove a closed account's personal data (super admin only) ---
adminRouter.post(
  '/users/:id/anonymise',
  superAdmin,
  validate(anonymiseSchemas),
  handler(async (req, res) => {
    const { params, body } = valid(req, anonymiseSchemas);
    ok(res, await anonymiseUser(params.id, body.reason, requestContext(req)));
  }),
);

// --- Placement rules (plan 18): campaigns with rules; the rest is under /campaigns and /sites ---
addPlacementListRoutes(adminRouter);

// --- ADM-08: audit log ---
adminRouter.get(
  '/audit-logs',
  validate(auditSchemas),
  handler(async (req, res) => {
    const { query } = valid(req, auditSchemas);
    const { items, meta } = await listAuditLogs(query);
    ok(res, items, meta);
  }),
);

// --- WAL-07: wallet adjustments ---
adminRouter.post(
  '/users/:id/wallet/adjust',
  validate(adjustSchemas),
  handler(async (req, res) => {
    const { params, body } = valid(req, adjustSchemas);
    const key = req.get('Idempotency-Key');
    ok(
      res,
      await adjustWallet(
        params.id,
        body,
        requestContext(req),
        key && /^[\w-]{8,64}$/.test(key) ? key : undefined,
      ),
    );
  }),
);

// --- ADM-07 (part, for WAL-04): invoices ---
adminRouter.get(
  '/invoices',
  validate(invoiceListSchemas),
  handler(async (req, res) => {
    const { query } = valid(req, invoiceListSchemas);
    const { items, meta } = await listInvoices(query);
    ok(res, items, meta);
  }),
);
adminRouter.get(
  '/invoices/:id/download',
  validate(idParams),
  handler(async (req, res) => {
    const { params } = valid(req, idParams);
    ok(res, await downloadUrl('invoice', params.id));
  }),
);
