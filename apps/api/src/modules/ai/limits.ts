/**
 * AI limits (plan 16 A7 and the security review fixes): the admin switch, the platform's monthly
 * budget, each account's share of it (`aiAccountMonthlyShareBps`, for every feature: its own
 * requests and the review notes on its ads), a daily cap on an account's requests
 * (`aiDailyRequestsPerAccount`) and a separate daily cap on the review notes made for its ads
 * (`aiDailyReviewsPerAccount`).
 *
 * Redis keeps `ai:day:<accountId>:<IST date>` (requests today) and
 * `ai:review:<accountId>:<IST date>` (review notes today), 2 days TTL; without Redis the usage
 * log is counted instead.
 */
import {
  AiFeature,
  USD_MICROS_PER_CENT,
  endOfIstDay,
  endOfIstMonth,
  istDayKey,
  type BusinessSettings,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { forbidden, rateLimited } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';
import { getSettings } from '@/modules/settings/settings.service';

import { AiUsageModel } from './aiUsage.model';
import { isTestMode } from './client';
import { accountMonthSpend, monthSpend, recordUsage, type UsageRow } from './usage';

const DAILY_KEY_TTL_SECONDS = 2 * 86_400;

export const dailyKey = (accountId: string, day: string) => `ai:day:${accountId}:${day}`;
export const dailyReviewKey = (accountId: string, day: string) => `ai:review:${accountId}:${day}`;

const secondsUntil = (end: Date, now: Date) =>
  Math.max(1, Math.ceil((end.getTime() + 1 - now.getTime()) / 1_000));

/** Rows counted today in the usage log (when Redis is down): requests, or review notes. */
async function countedToday(accountId: string, now: Date, reviews: boolean): Promise<number> {
  return AiUsageModel.countDocuments({
    accountId: new Types.ObjectId(accountId),
    day: istDayKey(now),
    feature: reviews ? AiFeature.Review : trusted({ $ne: AiFeature.Review }),
    result: trusted({ $ne: 'limited' }),
  });
}

/** AI requests the account made today (IST). */
export async function usedToday(accountId: string, now = new Date()): Promise<number> {
  try {
    const value = await getRedis().get(dailyKey(accountId, istDayKey(now)));
    return value === null ? 0 : Number(value);
  } catch {
    return countedToday(accountId, now, false);
  }
}

async function countToday(accountId: string, now: Date, reviews: boolean): Promise<number> {
  const day = istDayKey(now);
  const key = reviews ? dailyReviewKey(accountId, day) : dailyKey(accountId, day);
  try {
    const redis = getRedis();
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, DAILY_KEY_TTL_SECONDS);
    return count;
  } catch (error) {
    logger.warn({ err: error }, 'AI daily cap: Redis unavailable, counting the usage log');
    return (await countedToday(accountId, now, reviews)) + 1;
  }
}

/** True when the platform has spent its monthly AI budget. */
export async function budgetReached(now = new Date()): Promise<boolean> {
  const business = await getSettings('business');
  return (await monthSpend(now)) >= business.aiMonthlyBudgetUsdCents * USD_MICROS_PER_CENT;
}

/** The most one account may spend this month, in US-dollar micros (its share of the budget). */
export function accountMonthlyCapMicros(business: BusinessSettings): number {
  return Math.floor(
    (business.aiMonthlyBudgetUsdCents * USD_MICROS_PER_CENT * business.aiAccountMonthlyShareBps) /
      10_000,
  );
}

/** True when the account has used its share of this month's budget. */
export async function accountShareReached(
  accountId: string,
  business: BusinessSettings,
  now = new Date(),
): Promise<boolean> {
  return (await accountMonthSpend(accountId, now)) >= accountMonthlyCapMicros(business);
}

/** Logs a request that a limit stopped (no tokens, no cost). */
function recordLimited(
  accountId: string,
  role: UsageRow['role'],
  feature: AiFeature,
  reason: string,
  now: Date,
): Promise<void> {
  return recordUsage(
    {
      accountId,
      role,
      feature,
      model: env.AI_MODEL,
      testMode: isTestMode(),
      result: 'limited',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsdMicros: 0,
      latencyMs: 0,
      reason,
    },
    now,
  );
}

/**
 * Lets one advertiser request through, or throws: 403 while the switch is off, 429 when the
 * monthly budget, the account's share of it or the account's daily cap is reached (all logged
 * as `limited`).
 */
export async function admitRequest(
  accountId: string,
  feature: AiFeature,
  now = new Date(),
): Promise<void> {
  const business = await getSettings('business');
  if (!business.aiEnabled) throw forbidden('AI suggestions are switched off right now.');
  if (await budgetReached(now)) {
    await recordLimited(accountId, 'advertiser', feature, 'monthly_budget', now);
    throw rateLimited(
      'AI suggestions have reached this month’s limit. Everything still works without them.',
      secondsUntil(endOfIstMonth(now), now),
    );
  }
  if (await accountShareReached(accountId, business, now)) {
    await recordLimited(accountId, 'advertiser', feature, 'account_monthly_share', now);
    throw rateLimited(
      'Your account has used this month’s AI suggestions. They are back next month; everything else works as usual.',
      secondsUntil(endOfIstMonth(now), now),
    );
  }
  const count = await countToday(accountId, now, false);
  if (count > business.aiDailyRequestsPerAccount) {
    await recordLimited(accountId, 'advertiser', feature, 'daily_cap', now);
    throw rateLimited(
      `You have used today’s ${String(business.aiDailyRequestsPerAccount)} AI suggestions. Try again tomorrow.`,
      secondsUntil(endOfIstDay(now), now),
    );
  }
}

/**
 * Whether a review note may be made for an ad of this account now: null when it may, else the
 * limit that stops it (logged as `limited`). Counts the note against the daily review cap.
 */
export async function admitReview(
  accountId: string,
  now = new Date(),
): Promise<'monthly_budget' | 'account_monthly_share' | 'daily_review_cap' | null> {
  const business = await getSettings('business');
  let reason: 'monthly_budget' | 'account_monthly_share' | 'daily_review_cap' | null = null;
  if (await budgetReached(now)) reason = 'monthly_budget';
  else if (await accountShareReached(accountId, business, now)) reason = 'account_monthly_share';
  else if ((await countToday(accountId, now, true)) > business.aiDailyReviewsPerAccount)
    reason = 'daily_review_cap';
  if (reason) await recordLimited(accountId, 'system', AiFeature.Review, reason, now);
  return reason;
}
