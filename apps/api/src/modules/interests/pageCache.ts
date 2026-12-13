/**
 * Page interests cached per URL for 24 hours (INT-01, plan 14 I5, S5). Redis holds
 * `int:pg:<siteId>:<sha256(host + path)>` → the matched slugs, comma-separated ('' = matched
 * nothing), written once with `SET … EX 86400 NX` (first writer wins). A small in-process LRU
 * (5,000 pages, 5 minutes) saves the Redis read for busy pages.
 *
 * Only the matched slugs are kept. The page's title, description and keywords are never written
 * to Redis or a log, and the URL only as part of a hash (I6, I13).
 */
import { createHash } from 'node:crypto';

import { isInterestSlug, type InterestSlug } from '@adspherio/shared';
import type { Redis } from 'ioredis';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';

import { matchInterests, type PageTexts } from './match';

export const PAGE_CACHE_TTL_SECONDS = 86_400;
export const LRU_MAX_ENTRIES = 5_000;
export const LRU_TTL_MS = 5 * 60_000;

/**
 * The cleaned page address: host in lower case without `www.` (or a trailing dot), then the path
 * without the query string, hash or trailing slash. Null when the URL is not http(s).
 */
export function cleanPageAddress(pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return `${host}${url.pathname.replace(/\/+$/, '')}`;
}

/** `int:pg:<siteId>:<sha256 hex of the cleaned host and path>`, or null without a usable URL. */
export function pageCacheKey(siteId: string, pageUrl: string | undefined): string | null {
  const address = cleanPageAddress(pageUrl);
  if (address === null) return null;
  return `int:pg:${siteId}:${createHash('sha256').update(address).digest('hex')}`;
}

// --- In-process LRU ---

const lru = new Map<string, { value: InterestSlug[]; expiresAt: number }>();

function lruGet(key: string, now: number): InterestSlug[] | undefined {
  const entry = lru.get(key);
  if (!entry) return undefined;
  lru.delete(key);
  if (entry.expiresAt <= now) return undefined;
  // Most recently used last.
  lru.set(key, entry);
  return entry.value;
}

function lruSet(key: string, value: InterestSlug[], now: number): void {
  lru.delete(key);
  lru.set(key, { value, expiresAt: now + LRU_TTL_MS });
  while (lru.size > LRU_MAX_ENTRIES) {
    const oldest = lru.keys().next().value;
    if (oldest === undefined) break;
    lru.delete(oldest);
  }
}

/** Tests: empty the LRU, and its size. */
export function resetPageCacheForTests(): void {
  lru.clear();
}
export const lruSizeForTests = () => lru.size;

const encode = (interests: readonly InterestSlug[]) => interests.join(',');
/** Anything that is not a known slug is ignored, so a bad value can never reach the server. */
const decode = (value: string): InterestSlug[] => value.split(',').filter(isInterestSlug);
const hasText = (texts: PageTexts) =>
  Boolean(texts.title?.trim() || texts.description?.trim() || texts.keywords?.trim());

export interface PageMatchOptions {
  /**
   * True only for requests that passed the traffic checks, the per-IP limit and the domain check
   * (S5). Others (VAST, later) only read.
   */
  write: boolean;
  redis?: Redis;
  now?: number;
}

/**
 * The page's matched interests (best first; empty = none): from the LRU, else Redis, else matched
 * now from the texts and, when allowed, stored for 24 hours unless another request stored the
 * page first (then that value is used). Redis errors fall back to matching in memory.
 */
export async function pageMatches(
  siteId: string,
  pageUrl: string | undefined,
  texts: PageTexts,
  options: PageMatchOptions,
): Promise<InterestSlug[]> {
  const key = pageCacheKey(siteId, pageUrl);
  if (key === null) return matchInterests(texts);
  const now = options.now ?? Date.now();
  const cached = lruGet(key, now);
  if (cached) return cached;
  const redis = options.redis ?? getRedis();
  try {
    const stored = await redis.get(key);
    if (stored !== null) {
      const value = decode(stored);
      lruSet(key, value, now);
      return value;
    }
    // Nothing known and nothing to learn from (an older tag): not cached, so a later request with
    // the texts can fill it.
    if (!hasText(texts)) return [];
    const matched = matchInterests(texts);
    if (!options.write) return matched;
    const written = await redis.set(key, encode(matched), 'EX', PAGE_CACHE_TTL_SECONDS, 'NX');
    const value = written === null ? decode((await redis.get(key)) ?? encode(matched)) : matched;
    lruSet(key, value, now);
    return value;
  } catch (error) {
    // Never the texts or the URL in the log.
    logger.warn({ err: error }, 'page interest cache unavailable');
    return matchInterests(texts);
  }
}
