/**
 * Frequency cap (TGT-04, plan 06 A18): at most N impressions per person per day or week, per
 * campaign. The person is the first-party id the tag stores, or a hash of IP + user agent.
 * Counters live in Redis and expire on their own. The id is approximate: browsers limit storage.
 * The window starts at the person's first impression (a fixed window, not a sliding one).
 */
import { createHash } from 'node:crypto';

import type { Redis } from 'ioredis';

import { getRedis } from '@/lib/redis';

export interface FrequencyCap {
  count: number;
  periodHours: number;
}

const key = (campaignId: string, person: string) => `fc:${campaignId}:${person}`;

/** Stable, private person key: never the raw id or IP. */
export function personKey(firstPartyId: string | undefined, ip: string, userAgent: string): string {
  const source =
    firstPartyId && /^[A-Za-z0-9_-]{8,64}$/.test(firstPartyId)
      ? `id:${firstPartyId}`
      : `ipua:${ip}|${userAgent}`;
  return createHash('sha256').update(source).digest('base64url').slice(0, 22);
}

/**
 * Person key of an app install (plan 15 R7): the same shape as `personKey`, from the app and the
 * SDK's random install id, so frequency caps and A/B splits work unchanged. The install id itself
 * is never stored.
 */
export function appPersonKey(siteId: string, install: string): string {
  return createHash('sha256')
    .update(`inst:${siteId}:${install.toLowerCase()}`)
    .digest('base64url')
    .slice(0, 22);
}

/** True when this person may see the campaign again. No cap = always. */
export async function capAllows(
  campaignId: string,
  person: string,
  cap: FrequencyCap | null | undefined,
  redis: Redis = getRedis(),
): Promise<boolean> {
  if (!cap) return true;
  const seen = Number((await redis.get(key(campaignId, person))) ?? 0);
  return seen < cap.count;
}

/** Counts one impression. The counter expires `periodHours` after the first one. */
export async function recordCapImpression(
  campaignId: string,
  person: string,
  cap: FrequencyCap | null | undefined,
  redis: Redis = getRedis(),
): Promise<number> {
  if (!cap) return 0;
  const k = key(campaignId, person);
  const [[, count]] = (await redis
    .multi()
    .incr(k)
    .expire(k, cap.periodHours * 3600, 'NX')
    .exec()) as [[Error | null, number], [Error | null, number]];
  return count;
}
