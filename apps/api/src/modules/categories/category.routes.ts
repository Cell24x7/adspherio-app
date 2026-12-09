import {
  Role,
  createCategoryRequestSchema,
  objectIdSchema,
  updateCategoryRequestSchema,
} from '@adspherio/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { created, ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { ALL_ROLES, authorize } from '@/middleware/auth';
import { valid, validate } from '@/middleware/validate';

import * as service from './category.service';

const h = (fn: RequestHandler) => fn;
const idParams = { params: z.strictObject({ id: objectIdSchema }) };
const createSchemas = { body: createCategoryRequestSchema };
const updateSchemas = { ...idParams, body: updateCategoryRequestSchema };

/** /api/v1/categories: active categories for forms (any logged-in user). */
export const categoriesRouter: Router = Router();
categoriesRouter.get(
  '/',
  authorize({ roles: ALL_ROLES, active: false }),
  h(async (_req, res) => ok(res, await service.listCategories())),
);

/** /api/v1/admin/categories (ADM-06). */
export const adminCategoriesRouter: Router = Router();
adminCategoriesRouter.use(authorize({ roles: [Role.Admin] }));
adminCategoriesRouter.get(
  '/',
  h(async (_req, res) => ok(res, await service.listCategories({ includeInactive: true }))),
);
adminCategoriesRouter.post(
  '/',
  validate(createSchemas),
  h(async (req, res) => {
    const { body } = valid(req, createSchemas);
    created(res, await service.createCategory(body, requestContext(req)));
  }),
);
adminCategoriesRouter.patch(
  '/:id',
  validate(updateSchemas),
  h(async (req, res) => {
    const { params, body } = valid(req, updateSchemas);
    ok(res, await service.updateCategory(params.id, body, requestContext(req)));
  }),
);
adminCategoriesRouter.delete(
  '/:id',
  validate(idParams),
  h(async (req, res) => {
    await service.deleteCategory(valid(req, idParams).params.id, requestContext(req));
    res.status(204).end();
  }),
);
