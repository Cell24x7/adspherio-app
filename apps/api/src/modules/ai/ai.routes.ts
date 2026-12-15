/**
 * AI assistant routes (M14, plan 16):
 * - /api/v1/advertiser/ai: status, ad text writer (AIA-02), targeting suggestions (AIA-03)
 * - /api/v1/admin/ai: switch and limits, usage and spend, review agreement (A7, A8, A11)
 */
import {
  Role,
  aiAdTextRequestSchema,
  aiAgreementQuerySchema,
  aiSettingsRequestSchema,
  aiTargetingRequestSchema,
  aiUsageQuerySchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { authOf, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as admin from './admin.service';
import { writeAdText } from './adText.service';
import { suggestTargeting } from './targeting.service';

const h = (fn: RequestHandler) => fn;

const adTextSchemas = { body: aiAdTextRequestSchema };
const targetingSchemas = { body: aiTargetingRequestSchema };

export const advertiserAiRouter: Router = Router();
advertiserAiRouter.use(authorize({ roles: [Role.Advertiser] }));
advertiserAiRouter.get(
  '/status',
  h(async (req, res) => {
    ok(res, await admin.aiStatus(authOf(req).userId));
  }),
);
advertiserAiRouter.post(
  '/ad-text',
  validate(adTextSchemas),
  h(async (req, res) => {
    const { body } = valid(req, adTextSchemas);
    ok(res, await writeAdText(authOf(req).userId, body));
  }),
);
advertiserAiRouter.post(
  '/targeting',
  validate(targetingSchemas),
  h(async (req, res) => {
    const { body } = valid(req, targetingSchemas);
    ok(res, await suggestTargeting(authOf(req).userId, body));
  }),
);

const settingsSchemas = { body: aiSettingsRequestSchema };
const usageSchemas = { query: aiUsageQuerySchema };
const agreementSchemas = { query: aiAgreementQuerySchema };

export const adminAiRouter: Router = Router();
adminAiRouter.use(authorize({ roles: [Role.Admin] }));
adminAiRouter.get(
  '/settings',
  h(async (req, res) => {
    ok(res, await admin.getAiSettings(authOf(req).isSuperAdmin));
  }),
);
adminAiRouter.put(
  '/settings',
  validate(settingsSchemas),
  h(async (req, res) => {
    const { body } = valid(req, settingsSchemas);
    ok(res, await admin.updateAiSettings(body, requestContext(req)));
  }),
);
adminAiRouter.get(
  '/usage',
  validate(usageSchemas),
  h(async (req, res) => {
    const { query } = valid(req, usageSchemas);
    ok(res, await admin.usageReport(query));
  }),
);
adminAiRouter.get(
  '/agreement',
  validate(agreementSchemas),
  h(async (req, res) => {
    const { query } = valid(req, agreementSchemas);
    ok(res, await admin.agreementReport(query.weeks));
  }),
);
