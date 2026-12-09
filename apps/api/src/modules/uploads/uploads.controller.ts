import { Role, type UploadPurpose } from '@adspherio/shared';
import type { RequestHandler } from 'express';

import type { AppEnv } from '@/app';
import { badRequest, forbidden } from '@/lib/errors';
import { ok } from '@/lib/http';
import { authOf } from '@/middleware/auth';
import { valid } from '@/middleware/validate';

import { confirmSchemas, presignSchemas } from './uploads.schemas';
import { parseTmpKey } from './uploads.rules';
import * as uploadsService from './uploads.service';

/** Which roles may upload each kind of file (AUTH-05). `dev_test` works only locally and in tests. */
export const PURPOSE_ROLES: Record<UploadPurpose, readonly Role[]> = {
  creative_image: [Role.Advertiser],
  creative_video: [Role.Advertiser],
  kyc_document: [Role.Publisher],
  dev_test: [Role.Admin, Role.Advertiser, Role.Publisher],
};

function checkPurpose(purpose: UploadPurpose, role: Role, appEnv: AppEnv): void {
  if (purpose === 'dev_test' && appEnv !== 'local' && appEnv !== 'test') {
    throw badRequest('This upload type is only for local testing');
  }
  if (!PURPOSE_ROLES[purpose].includes(role))
    throw forbidden('You cannot upload this kind of file');
}

export const presign =
  (appEnv: AppEnv): RequestHandler =>
  async (req, res) => {
    const { body } = valid(req, presignSchemas);
    const auth = authOf(req);
    checkPurpose(body.purpose, auth.role, appEnv);
    ok(res, await uploadsService.presign(body, auth.userId));
  };

export const confirm =
  (appEnv: AppEnv): RequestHandler =>
  async (req, res) => {
    const { body } = valid(req, confirmSchemas);
    const auth = authOf(req);
    const parsed = parseTmpKey(body.key);
    if (parsed) checkPurpose(parsed.purpose, auth.role, appEnv);
    ok(res, await uploadsService.confirm(body.key, auth.userId));
  };
