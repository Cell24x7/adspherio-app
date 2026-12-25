import { Router } from 'express';

import { ALL_ROLES, authorize } from '@/middleware/auth';
import { requireCsrfHeaders } from '@/middleware/csrf';
import { validate } from '@/middleware/validate';

import * as controller from './auth.controller';
import * as schemas from './auth.schemas';

/**
 * /api/v1/auth. Public (no login): signup, verify, login, refresh, logout, password reset.
 * Logged in, any role and status: logout-all, change password.
 */
export function createAuthRouter(allowedOrigins: ReadonlySet<string>): Router {
  const router = Router();
  const csrf = requireCsrfHeaders(allowedOrigins);
  const loggedIn = authorize({ roles: ALL_ROLES, active: false });

  router.post('/signup', validate(schemas.signupSchemas), controller.signup);
  router.post('/verify-email', validate(schemas.verifyEmailSchemas), controller.verifyEmail);
  router.post(
    '/resend-verification',
    validate(schemas.resendVerificationSchemas),
    controller.resendVerification,
  );
  router.post('/login', validate(schemas.loginSchemas), controller.login);
  router.post('/login/2fa', validate(schemas.twoFactorLoginSchemas), controller.loginTwoFactor);
  router.post('/refresh', csrf, controller.refresh);
  router.post('/logout', csrf, controller.logout);
  router.post('/logout-all', loggedIn, controller.logoutAll);
  router.post('/back-to-admin', loggedIn, controller.backToAdmin);
  router.post(
    '/forgot-password',
    validate(schemas.forgotPasswordSchemas),
    controller.forgotPassword,
  );
  router.post('/reset-password', validate(schemas.resetPasswordSchemas), controller.resetPassword);
  router.post(
    '/change-password',
    loggedIn,
    validate(schemas.changePasswordSchemas),
    controller.changePassword,
  );
  router.post('/accept-invite', validate(schemas.acceptInviteSchemas), controller.acceptInvite);
  router.post(
    '/confirm-email-change',
    validate(schemas.confirmEmailChangeSchemas),
    controller.confirmEmail,
  );
  return router;
}
