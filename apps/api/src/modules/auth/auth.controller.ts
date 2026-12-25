import type { AccessTokenResponse, LoginResponse } from '@adspherio/shared';
import type { RequestHandler, Response } from 'express';

import { ok } from '@/lib/http';
import { requestContext } from '@/lib/requestContext';
import { verifyAccessToken } from '@/lib/tokens';
import { authOf } from '@/middleware/auth';
import { valid } from '@/middleware/validate';
import { acceptInvite as acceptAdminInvite } from '@/modules/admin/adminUsers.service';
import { confirmEmailChange } from '@/modules/me/me.service';

import * as schemas from './auth.schemas';
import * as authService from './auth.service';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './cookies';
import * as twoFactor from './twoFactor.service';

const ACCEPTED_MESSAGE = 'If the details are correct, you will get an email shortly.';

function accepted(res: Response, message = ACCEPTED_MESSAGE): void {
  res.status(202).json({ success: true, data: { message } });
}

function sendTokens(res: Response, tokens: authService.SessionTokens): AccessTokenResponse {
  setRefreshCookie(res, tokens.refreshToken, tokens.refreshExpiresAt);
  return { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt };
}

export const signup: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.signupSchemas);
  await authService.signup(body, requestContext(req));
  accepted(res, 'Check your inbox: we sent you a link to verify your email.');
};

export const verifyEmail: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.verifyEmailSchemas);
  ok(res, await authService.verifyEmail(body.token, requestContext(req)));
};

export const resendVerification: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.resendVerificationSchemas);
  await authService.resendVerification(body.email, requestContext(req));
  accepted(res);
};

export const login: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.loginSchemas);
  const result = await authService.login(body, requestContext(req));
  const data: LoginResponse =
    result.step === 'two_factor'
      ? { step: 'two_factor', challengeToken: result.challengeToken }
      : { step: 'done', ...sendTokens(res, result.tokens), user: result.user };
  ok(res, data);
};

export const refresh: RequestHandler = async (req, res) => {
  const token = readRefreshCookie(req);
  if (!token) {
    clearRefreshCookie(res);
    res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Please log in', requestId: res.locals.requestId },
    });
    return;
  }
  try {
    const tokens = await authService.refresh(token, requestContext(req));
    ok(res, sendTokens(res, tokens));
  } catch (error) {
    clearRefreshCookie(res);
    throw error;
  }
};

/** Works with the cookie, the access token, or both; always clears the cookie. */
export const logout: RequestHandler = async (req, res) => {
  const header = req.headers.authorization;
  const claims = header?.startsWith('Bearer ') ? await verifyAccessToken(header.slice(7)) : null;
  await authService.logout({ refreshToken: readRefreshCookie(req), sessionId: claims?.sessionId });
  clearRefreshCookie(res);
  res.status(204).end();
};

export const logoutAll: RequestHandler = async (req, res) => {
  const auth = authOf(req);
  await authService.revokeAllSessions(auth.userId, 'logout_all');
  clearRefreshCookie(res);
  res.status(204).end();
};

export const forgotPassword: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.forgotPasswordSchemas);
  await authService.forgotPassword(body.email, requestContext(req));
  accepted(res, 'If an account uses this email, we sent a link to reset the password.');
};

export const resetPassword: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.resetPasswordSchemas);
  await authService.resetPassword(body.token, body.password, requestContext(req));
  clearRefreshCookie(res);
  res.status(204).end();
};

export const changePassword: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.changePasswordSchemas);
  const tokens = await authService.changePassword(authOf(req), body, requestContext(req));
  ok(res, sendTokens(res, tokens));
};

/** House ads: the super admin opens the house account (its tokens replace theirs here). */
export const openHouseAds: RequestHandler = async (req, res) => {
  const { openHouseAds: open } = await import('@/modules/house/house.service');
  ok(res, sendTokens(res, await open(authOf(req), requestContext(req))));
};

/** House ads: back from the house account to the super admin's own login. */
export const backToAdmin: RequestHandler = async (req, res) => {
  const tokens = await authService.returnToAdmin(authOf(req).sessionId, requestContext(req));
  ok(res, sendTokens(res, tokens));
};

export const confirmEmail: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.confirmEmailChangeSchemas);
  ok(res, await confirmEmailChange(body.token, requestContext(req)));
};

export const loginTwoFactor: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.twoFactorLoginSchemas);
  const result = await twoFactor.completeLogin(body, requestContext(req));
  const data: LoginResponse = {
    step: 'done',
    ...sendTokens(res, result.tokens),
    user: result.user,
  };
  ok(res, data);
};

export const acceptInvite: RequestHandler = async (req, res) => {
  const { body } = valid(req, schemas.acceptInviteSchemas);
  ok(res, await acceptAdminInvite(body, requestContext(req)));
};
