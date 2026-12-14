/**
 * AI usage log and the platform's monthly AI spend (plan 16 A7, A8).
 *
 * Redis keeps `ai:month:<IST YYYY-MM>`: the month's cost in US-dollar micros. It is a cache of
 * the `aiUsage` rows: when it is missing (Redis flushed or restarted) it is rebuilt from them, so
 * the budget check never starts again from zero.
 */
import { istDayKey, istMonthKey, type AiFeature, type AiResult } from '@adspherio/shared';
import type { Redis } from 'ioredis';
import { Types, type Model } from 'mongoose';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';

import { AI_USAGE_TTL_DAYS, AiUsageModel } from './aiUsage.model';
import type { TokenUsage } from './pricing';

const DAY_MS = 86_400_000;
const MONTH_KEY_TTL_SECONDS = 40 * 86_400;

export const monthSpendKey = (month: string) => `ai:month:${month}`;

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

/** The month's spend from the usage rows (the source of truth). */
async function monthSpendFromDb(month: string): Promise<number> {
  const [row] = await (AiUsageModel as unknown as Model<never>).aggregate<{ total: number }>([
    { $match: { month } },
    { $group: { _id: null, total: { $sum: '$costUsdMicros' } } },
  ]);
  return row?.total ?? 0;
}

/** This IST month's AI spend in US-dollar micros. */
export async function monthSpend(now = new Date(), redis: Redis = getRedis()): Promise<number> {
  const month = istMonthKey(now);
  try {
    const cached = await redis.get(monthSpendKey(month));
    if (cached !== null) return Number(cached);
  } catch (error) {
    logger.warn({ err: error }, 'AI month spend: Redis unavailable, reading the usage log');
    return monthSpendFromDb(month);
  }
  const total = await monthSpendFromDb(month);
  try {
    await redis.set(monthSpendKey(month), String(total), 'EX', MONTH_KEY_TTL_SECONDS, 'NX');
  } catch {
    // The next read rebuilds it.
  }
  return total;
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
  const key = monthSpendKey(istMonthKey(now));
  try {
    const redis = getRedis();
    // Only add to a total that exists; a missing one is rebuilt from the rows (this one included).
    if ((await redis.exists(key)) === 1) await redis.incrby(key, row.costUsdMicros);
  } catch (error) {
    logger.warn({ err: error }, 'AI month spend: Redis unavailable, the next read rebuilds it');
  }
}
