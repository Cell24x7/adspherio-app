import { Router } from 'express';

import type { AppEnv } from '@/app';
import { ALL_ROLES, authorize } from '@/middleware/auth';
import { validate } from '@/middleware/validate';

import * as controller from './uploads.controller';
import { confirmSchemas, presignSchemas } from './uploads.schemas';

/**
 * Direct-to-storage uploads: presign → browser PUT → confirm (FND-07).
 * Logged-in, active users only; each purpose has its roles (PURPOSE_ROLES), and only the user who
 * asked for the upload can confirm it.
 */
export function createUploadsRouter(appEnv: AppEnv): Router {
  const router = Router();
  router.use(authorize({ roles: ALL_ROLES }));
  router.post('/presign', validate(presignSchemas), controller.presign(appEnv));
  router.post('/confirm', validate(confirmSchemas), controller.confirm(appEnv));
  return router;
}
