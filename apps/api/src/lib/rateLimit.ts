/**
 * Redis-backed rate limits (decision L6, SEC-01). Each limiter counts points per key in a time
 * window. If Redis is down, requests are allowed (logged), so an outage does not lock users out.
 */
import type { RequestHandler } from 'express';
import {
  RateLimiterMemory,
  RateLimiterRedis,
  RateLimiterRes,
  type RateLimiterAbstract,
} from 'rate-limiter-flexible';

import { env } from '@/config/env';
import { rateLimited } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';

export interface LimitRule {
  /** Name in Redis keys, for example `login_ip`. */
  name: string;
  points: number;
  durationSeconds: number;
}

/** Every limit in one place, so they are easy to review and tune. */
export const LIMITS = {
  loginPerIp: { name: 'login_ip', points: 20, durationSeconds: 15 * 60 },
  loginPerEmail: { name: 'login_email', points: 10, durationSeconds: 15 * 60 },
  signupPerIp: { name: 'signup_ip', points: 10, durationSeconds: 60 * 60 },
  emailLinkPerEmailMinute: { name: 'email_link_min', points: 1, durationSeconds: 60 },
  emailLinkPerEmailHour: { name: 'email_link_hour', points: 5, durationSeconds: 60 * 60 },
  emailLinkPerIp: { name: 'email_link_ip', points: 20, durationSeconds: 60 * 60 },
  twoFactorPerUser: { name: 'twofa_user', points: 10, durationSeconds: 15 * 60 },
  tokenRedeemPerIp: { name: 'token_redeem_ip', points: 30, durationSeconds: 15 * 60 },
  refreshPerIp: { name: 'refresh_ip', points: 120, durationSeconds: 15 * 60 },
  apiPerUser: { name: 'api_user', points: 600, durationSeconds: 60 },
  /** Location typeahead (GEO-01): one search per keystroke. */
  geoSearchPerUser: { name: 'geo_search_user', points: 240, durationSeconds: 60 },
  /** Ad tag event batches (TRK-01): over the limit, events are dropped, never billed. */
  adEventsPerIp: { name: 'ad_events_ip', points: 600, durationSeconds: 60 },
  /** Contact form on adspherio.com (plan 08). */
  contactPerIp: { name: 'contact_ip', points: 5, durationSeconds: 60 * 60 },
  /** Conversion calls (CNV-02): per visitor IP and per goal. Over the limit they are dropped. */
  conversionsPerIp: { name: 'conv_ip', points: 30, durationSeconds: 60 },
  conversionsPerGoal: { name: 'conv_goal', points: 3_000, durationSeconds: 60 },
  /** Signed postbacks: per sending IP first, then per goal once the signature is good. */
  postbacksPerIp: { name: 'conv_pb_ip', points: 600, durationSeconds: 60 },
  postbacksPerGoal: { name: 'conv_pb_goal', points: 3_000, durationSeconds: 60 },
  /** Confirm and unsubscribe links from report emails (RPX-04). */
  reportLinksPerIp: { name: 'report_link_ip', points: 20, durationSeconds: 60 * 60 },
  /** Saving scheduled reports (RPX-04): create and update, per user. */
  reportSchedulesPerUser: { name: 'report_schedule_user', points: 30, durationSeconds: 60 * 60 },
  /**
   * Confirmation emails of scheduled reports: per address (from all senders) and per sending user.
   * Over a limit the schedule is saved, but that address gets no email now.
   */
  reportConfirmPerAddress: { name: 'report_confirm_to', points: 3, durationSeconds: 24 * 60 * 60 },
  reportConfirmPerUser: { name: 'report_confirm_user', points: 20, durationSeconds: 24 * 60 * 60 },
  /** Store lookups when publishers add or refresh apps (plan 15 F10), per publisher. */
  storeLookupPerUser: { name: 'store_lookup_user', points: 20, durationSeconds: 60 * 60 },
  /** SDK init calls (plan 15 F10): once per app start and hourly, per IP. */
  appInitPerIp: { name: 'app_init_ip', points: 60, durationSeconds: 60 },
  /** SDK event batches per install (F10), on top of `adEventsPerIp`. */
  appEventsPerInstall: { name: 'app_events_install', points: 300, durationSeconds: 60 },
  /** A/B test changes (start, edit, pause, resume, stop, apply), per user (plan 13, review L7). */
  experimentActionsPerUser: {
    name: 'experiment_action_user',
    points: 60,
    durationSeconds: 60 * 60,
  },
} as const satisfies Record<string, LimitRule>;

const limiters = new Map<string, RateLimiterAbstract>();
/** Tests use in-memory counters unless a test asks for Redis. */
let storeKind: 'memory' | 'redis' = env.APP_ENV === 'test' ? 'memory' : 'redis';

function limiterFor(rule: LimitRule): RateLimiterAbstract {
  let limiter = limiters.get(rule.name);
  if (!limiter) {
    limiter =
      storeKind === 'memory'
        ? new RateLimiterMemory({
            keyPrefix: rule.name,
            points: rule.points,
            duration: rule.durationSeconds,
          })
        : new RateLimiterRedis({
            storeClient: getRedis(),
            keyPrefix: `rl:${rule.name}`,
            points: rule.points,
            duration: rule.durationSeconds,
            // Fail open: if Redis does not answer, allow the request.
            insuranceLimiter: new RateLimiterMemory({
              points: rule.points,
              duration: rule.durationSeconds,
            }),
          });
    limiters.set(rule.name, limiter);
  }
  return limiter;
}

/** Uses one point; throws a 429 AppError (with Retry-After) when the limit is reached. */
export async function consume(rule: LimitRule, key: string, message?: string): Promise<void> {
  try {
    await limiterFor(rule).consume(key);
  } catch (error) {
    if (error instanceof RateLimiterRes) {
      throw rateLimited(message, error.msBeforeNext / 1_000);
    }
    logger.warn({ err: error, limit: rule.name }, 'rate limiter failed, allowing request');
  }
}

/**
 * Uses one point and says whether it was allowed (no error). Fails open like `consume`: if the
 * store does not answer, the answer is true.
 */
export async function tryConsume(rule: LimitRule, key: string): Promise<boolean> {
  try {
    await limiterFor(rule).consume(key);
    return true;
  } catch (error) {
    if (error instanceof RateLimiterRes) return false;
    logger.warn({ err: error, limit: rule.name }, 'rate limiter failed, allowing request');
    return true;
  }
}

/** Gives one point back (for example when a second limit refused the same action). */
export async function refund(rule: LimitRule, key: string): Promise<void> {
  try {
    await limiterFor(rule).reward(key, 1);
  } catch (error) {
    logger.warn({ err: error, limit: rule.name }, 'rate limiter refund failed');
  }
}

/** Clears a key (for example the per-email login counter after a successful login). */
export async function resetLimit(rule: LimitRule, key: string): Promise<void> {
  try {
    await limiterFor(rule).delete(key);
  } catch (error) {
    logger.warn({ err: error, limit: rule.name }, 'rate limiter reset failed');
  }
}

/** Middleware: one point per request, keyed by `key(req)` (default: client IP). */
export function rateLimit(
  rule: LimitRule,
  key: (req: Parameters<RequestHandler>[0]) => string = (req) => req.ip ?? 'unknown',
): RequestHandler {
  return (req, _res, next) => {
    consume(rule, key(req)).then(() => next(), next);
  };
}

/** Test helper: points used so far for a key in the current window (0 when none). */
export async function pointsUsed(rule: LimitRule, key: string): Promise<number> {
  return (await limiterFor(rule).get(key))?.consumedPoints ?? 0;
}

/** Test helper: forget every limiter, and choose memory or Redis counters for the next ones. */
export function resetAllLimitersForTests(kind: 'memory' | 'redis' = 'memory'): void {
  limiters.clear();
  storeKind = kind;
}
