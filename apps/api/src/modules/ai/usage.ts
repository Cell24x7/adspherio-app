/**
 * AI usage log and the AI spend per IST month: the platform's, and each account's (plan 16 A7,
 * A8).
 *
 * Redis keeps `ai:month:<IST YYYY-MM>` (the platform) and `ai:month:<IST YYYY-MM>:<accountId>`
 * (one account): the month's cost in US-dollar micros. They are a cache of the `aiUsage` rows,
 * the source of truth:
 * - a missing total is rebuilt from the rows (Redis flushed or restarted), so a budget check
 *   never starts again from zero;
 * - a new row's cost is added in one Lua script, only to a total that exists (a missing one is
 *   rebuilt with the row in it);
 * - a rebuilt total lives 5 minutes (`REBUILT_TTL_SECONDS`), then it is rebuilt again. A row
 *   written while a total was being rebuilt (after the rows were added up, before the total was
 *   stored) is in the next rebuild: a total is never short for more than 5 minutes.
 */
import { istDayKey, istMonthKey, type AiFeature, type AiResult } from '@adspherio/shared';
import type { Redis } from 'ioredis';
import { Types, type Model } from 'mongoose';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';

import { AI_USAGE_TTL_DAYS, AiUsageModel } from './aiUsage.model';
import type { TokenUsage } from './pricing';

const DAY_MS = 86_400_000;
export const REBUILT_TTL_SECONDS = 300;

export const monthSpendKey = (month: string) => `ai:month:${month}`;
export const accountMonthSpendKey = (accountId: string, month: string) =>
  `ai:month:${month}:${accountId}`;

/** Adds ARGV[1] to every total in KEYS that exists; missing ones are left to be rebuilt. */
const ADD_TO_EXISTING = `
for _, key in ipairs(KEYS) do
  if redis.call('exists', key) == 1 then redis.call('incrby', key, ARGV[1]) end
end
return 0`;

export interface UsageRow extends TokenUsage {
  accountId: string | Types.ObjectId | null;
  role: 'advertiser' | 'admin' | 'system';
  feature: AiFeature;
  model: string;
  testMode: boolean;
  result: AiResult;
  costUsdMicros: number;
  latencyMs: number;
  fallback?: boolean;
  reason?: string;
  promptVersion?: string;
}

/** A month's spend from the usage rows (the source of truth). */
async function spendFromDb(month: string, accountId: string | null): Promise<number> {
  const [row] = await (AiUsageModel as unknown as Model<never>).aggregate<{ total: number }>([
    { $match: { month, ...(accountId ? { accountId: new Types.ObjectId(accountId) } : {}) } },
    { $group: { _id: null, total: { $sum: '$costUsdMicros' } } },
  ]);
  return row?.total ?? 0;
}

async function cachedSpend(
  key: string,
  month: string,
  accountId: string | null,
  redis: Redis,
): Promise<number> {
  try {
    const cached = await redis.get(key);
    if (cached !== null) return Number(cached);
  } catch (error) {
    logger.warn({ err: error }, 'AI month spend: Redis unavailable, reading the usage log');
    return spendFromDb(month, accountId);
  }
  const total = await spendFromDb(month, accountId);
  try {
    await redis.set(key, String(total), 'EX', REBUILT_TTL_SECONDS, 'NX');
  } catch {
    // The next read rebuilds it.
  }
  return total;
}

/** This IST month's AI spend of the platform, in US-dollar micros. */
export async function monthSpend(now = new Date(), redis: Redis = getRedis()): Promise<number> {
  const month = istMonthKey(now);
  return cachedSpend(monthSpendKey(month), month, null, redis);
}

/** This IST month's AI spend of one account (its requests and its ads' review notes). */
export async function accountMonthSpend(
  accountId: string,
  now = new Date(),
  redis: Redis = getRedis(),
): Promise<number> {
  const month = istMonthKey(now);
  return cachedSpend(accountMonthSpendKey(accountId, month), month, accountId, redis);
}

/** Writes one usage row and adds its cost to the month's total. Never throws. */
export async function recordUsage(row: UsageRow, now = new Date()): Promise<void> {
  try {
    await AiUsageModel.create({
      at: now,
      day: istDayKey(now),
      month: istMonthKey(now),
      ...(row.accountId ? { accountId: new Types.ObjectId(String(row.accountId)) } : {}),
      role: row.role,
      feature: row.feature,
      model: row.model,
      testMode: row.testMode,
      result: row.result,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheReadTokens: row.cacheReadTokens,
      cacheWriteTokens: row.cacheWriteTokens,
      costUsdMicros: row.costUsdMicros,
      latencyMs: row.latencyMs,
      ...(row.fallback ? { fallback: true } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.promptVersion ? { promptVersion: row.promptVersion } : {}),
      expiresAt: new Date(now.getTime() + AI_USAGE_TTL_DAYS * DAY_MS),
    });
  } catch (error) {
    logger.error({ err: error, feature: row.feature }, 'AI usage row could not be written');
    return;
  }
  if (row.costUsdMicros <= 0) return;
  const month = istMonthKey(now);
  const keys = [
    monthSpendKey(month),
    ...(row.accountId ? [accountMonthSpendKey(String(row.accountId), month)] : []),
  ];
  try {
    await getRedis().eval(ADD_TO_EXISTING, keys.length, ...keys, String(row.costUsdMicros));
  } catch (error) {
    logger.warn({ err: error }, 'AI month spend: Redis unavailable, the next read rebuilds it');
  }
}
