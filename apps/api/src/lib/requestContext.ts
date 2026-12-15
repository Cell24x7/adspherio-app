import type { Role } from '@adspherio/shared';
import type { Request } from 'express';
import { UAParser } from 'ua-parser-js';

import { hashIp } from '@/lib/crypto';

/** Who made a request, for audit logs, sessions and security emails. Raw IPs are never kept. */
export interface RequestContext {
  actorId?: string;
  actorRole: Role | 'system';
  /** True for the super admin (AUTH-06): some limits only they may raise. */
  isSuperAdmin?: boolean;
  ip: string;
  ipHash: string;
  userAgent: string;
  requestId?: string;
}

export function requestContext(req: Request): RequestContext {
  const ip = req.ip ?? 'unknown';
  const userAgent = (req.headers['user-agent'] ?? '').slice(0, 500);
  return {
    ...(req.auth ? { actorId: req.auth.userId } : {}),
    actorRole: req.auth?.role ?? 'system',
    ...(req.auth?.isSuperAdmin ? { isSuperAdmin: true } : {}),
    ip,
    ipHash: hashIp(ip),
    userAgent,
    requestId: req.res?.locals.requestId,
  };
}

/** Context for jobs and scripts. */
export const SYSTEM_CONTEXT: RequestContext = {
  actorRole: 'system',
  ip: 'system',
  ipHash: 'system',
  userAgent: 'system',
};

/** "Chrome on Windows", "Safari on iOS"… (decision L9). */
export function deviceLabel(userAgent: string): string {
  if (!userAgent) return 'Unknown device';
  const { browser, os } = UAParser(userAgent);
  const browserName = browser.name ?? 'Unknown browser';
  return os.name ? `${browserName} on ${os.name}` : browserName;
}
