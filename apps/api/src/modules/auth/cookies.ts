import type { CookieOptions, Request, Response } from 'express';

import { env } from '@/config/env';

/** Refresh-token cookie (decision L2): only sent to /api/v1/auth, never readable by scripts. */
export const REFRESH_COOKIE = 'adsp_rt';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.AUTH_COOKIE_SECURE,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
  };
}

export function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(REFRESH_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
}

export function readRefreshCookie(req: Request): string | undefined {
  const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  return typeof value === 'string' && value.length > 20 ? value : undefined;
}
