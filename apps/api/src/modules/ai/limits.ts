/**
 * AI limits (plan 16 A7): the admin switch, the platform's monthly budget and a daily cap per
 * account. Redis keeps `ai:day:<accountId>:<IST date>` (requests today, 2 days TTL); without
 * Redis the usage log is counted instead.
 */
import {
  USD_MICROS_PER_CENT,
  endOfIstDay,
  endOfIstMonth,
  istDayKey,
  type AiFeature,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { forbidden, rateLimited } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';
import { getSettings } from '@/modules/settings/settings.service';

import { AiUsageModel } from './aiUsage.model';
import { isTestMode } from './client';
import { monthSpend, recordUsage } from './usage';

const DAILY_KEY_TTL_SECONDS = 2 * 86_400;

export const dailyKey = (accountId: string, day: string) => `ai:day:${accountId}:${day}`;

const secondsUntil = (end: Date, now: Date) =>
  Math.max(1, Math.ceil((end.getTime() + 1 - now.getTime()) / 1_000));

/** Requests counted today in the usage log (when Redis is down). */
async function countedToday(accountId: string, now: Date): Promise<number> {
  return AiUsageModel.countDocuments({
    accountId: new Types.ObjectId(accountId),
    day: istDayKey(now),
    result: trusted({ $ne: 'limited' }),
  });
}

/** AI requests the account made today (IST). */
export async function usedToday(accountId: string, now = new Date()): Promise<number> {
  try {
    const value = await getRedis().get(dailyKey(accountId, istDayKey(now)));
    return value === null ? 0 : Number(value);
  } catch {
    return countedToday(accountId, now);
  }
}

async function countRequest(accountId: string, now: Date): Promise<number> {
  const key = dailyKey(accountId, istDayKey(now));
  try {
    const redis = getRedis();
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, DAILY_KEY_TTL_SECONDS);
    return count;
  } catch (error) {
    logger.warn({ err: error }, 'AI daily cap: Redis unavailable, counting the usage log');
    return (await countedToday(accountId, now)) + 1;
  }
}

/** True when the platform has spent its monthly AI budget. */
export async function budgetReached(now = new Date()): Promise<boolean> {
  const business = await getSettings('business');
  return (await monthSpend(now)) >= business.aiMonthlyBudgetUsdCents * USD_MICROS_PER_CENT;
}

/**
 * Lets one advertiser request through, or throws: 403 while the switch is off, 429 when the
 * monthly budget or the account's daily cap is reached (both logged as `limited`).
 */
export async function admitRequest(
  accountId: string,
  feature: AiFeature,
  now = new Date(),
): Promise<void> {
  const business = await getSettings('business');
  if (!business.aiEnabled) throw forbidden('AI suggestions are switched off right now.');
  const limited = (reason: string) =>
    recordUsage(
      {
        accountId,
        role: 'advertiser',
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
  if (await budgetReached(now)) {
    await limited('monthly_budget');
    throw rateLimited(
      'AI suggestions have reached this month’s limit. You can still write the ad yourself.',
      secondsUntil(endOfIstMonth(now), now),
    );
  }
  const count = await countRequest(accountId, now);
  if (count > business.aiDailyRequestsPerAccount) {
    await limited('daily_cap');
    throw rateLimited(
      `You have used today’s ${String(business.aiDailyRequestsPerAccount)} AI suggestions. Try again tomorrow.`,
      secondsUntil(endOfIstDay(now), now),
    );
  }
}
