/**
 * Page interests cached per URL for 24 hours (INT-01, plan 14 I5, S5), written only once
 * visitors agree (security review M2). Redis holds
 * - `int:pg:<siteId>:<sha256(host + path)>` → the matched slugs, comma-separated, for 24 hours
 *   (`SET … EX 86400 NX`, first writer wins). A page that matched nothing is never stored.
 * - `int:pv:<siteId>:<same hash>`: the votes before that, a hash of visitor IP hash (16
 *   characters) → the slugs that visitor's page texts matched, at most 20 visitors, for 24 hours
 *   from the first vote. When 3 different visitors' texts give the same slugs, they are stored
 *   as the page's value and the votes deleted. Until then each request uses its own match only.
 * - `int:pgn:<siteId>:<IST date>`: pages that started voting today. Above 2,000 a site's new
 *   pages are matched in memory only, so no site can fill Redis (it runs with `noeviction`).
 * A small in-process LRU (5,000 pages, 5 minutes) saves the Redis read for busy pages; it holds
 * only stored values, never a single request's match.
 *
 * Only the matched slugs are kept. The page's title, description and keywords are never written
 * to Redis or a log, the URL only as part of a hash and the IP only as its keyed hash (I6, I13).
 */
import { createHash } from 'node:crypto';

import { istDayKey, isInterestSlug, type InterestSlug } from '@adspherio/shared';
import type { Redis } from 'ioredis';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';

import { matchInterests, type PageTexts } from './match';

export const PAGE_CACHE_TTL_SECONDS = 86_400;
/** Different visitors whose texts must give the same slugs before a page's value is stored. */
export const PAGE_VOTES_NEEDED = 3;
/** Visitors kept per page while voting. */
export const PAGE_VOTERS_MAX = 20;
/** Pages per site per IST day that may start voting (each makes at most two Redis keys). */
export const NEW_PAGES_PER_SITE_PER_DAY = 2_000;
const NEW_PAGES_TTL_SECONDS = 2 * 86_400;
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

const pageHash = (pageUrl: string | undefined): string | null => {
  const address = cleanPageAddress(pageUrl);
  return address === null ? null : createHash('sha256').update(address).digest('hex');
};

/** `int:pg:<siteId>:<sha256 hex of the cleaned host and path>`, or null without a usable URL. */
export function pageCacheKey(siteId: string, pageUrl: string | undefined): string | null {
  const hash = pageHash(pageUrl);
  return hash === null ? null : `int:pg:${siteId}:${hash}`;
}

/** `int:pv:<siteId>:<same hash>`: the votes before a page's value is stored (review M2). */
export function pageVotesKey(siteId: string, pageUrl: string | undefined): string | null {
  const hash = pageHash(pageUrl);
  return hash === null ? null : `int:pv:${siteId}:${hash}`;
}

/** `int:pgn:<siteId>:<IST date>`: pages of the site that started voting that day. */
export const newPagesKey = (siteId: string, now: Date) => `int:pgn:${siteId}:${istDayKey(now)}`;

/**
 * One vote, atomically (review M2). KEYS: the page's value, its votes, the site's new pages
 * today. ARGV: voter, slugs, votes needed, TTL, new pages allowed, voters kept, counter TTL.
 * Returns 1 when the value was stored now, 0 when it was only counted, -1 when the site has
 * started too many pages today (nothing written).
 */
const VOTE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
local fresh = redis.call('EXISTS', KEYS[2]) == 0
if fresh then
  local started = redis.call('INCR', KEYS[3])
  if started == 1 then redis.call('EXPIRE', KEYS[3], tonumber(ARGV[7])) end
  if started > tonumber(ARGV[5]) then return -1 end
end
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 or redis.call('HLEN', KEYS[2]) < tonumber(ARGV[6]) then
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
end
if fresh then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4])) end
local agree = 0
for _, value in ipairs(redis.call('HVALS', KEYS[2])) do
  if value == ARGV[2] then agree = agree + 1 end
end
if agree < tonumber(ARGV[3]) then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[4]), 'NX')
redis.call('DEL', KEYS[2])
return 1
`;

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
   * (S5). Others (VAST) only read.
   */
  write: boolean;
  /** The visitor's keyed IP hash: a writing request votes with it (review M2). */
  voter?: string;
  redis?: Redis;
  now?: number;
}

/**
 * The page's matched interests (best first; empty = none): from the LRU, else Redis, else matched
 * now from the texts. A writing request votes for its match; the page's value is stored for 24
 * hours once 3 different visitors agree (review M2), and until then each request uses its own
 * match. Redis errors fall back to matching in memory.
 */
export async function pageMatches(
  siteId: string,
  pageUrl: string | undefined,
  texts: PageTexts,
  options: PageMatchOptions,
): Promise<InterestSlug[]> {
  const key = pageCacheKey(siteId, pageUrl);
  const votesKey = pageVotesKey(siteId, pageUrl);
  if (key === null || votesKey === null) return matchInterests(texts);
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
    // Nothing known and nothing to learn from (an older tag): nothing to vote for.
    if (!hasText(texts)) return [];
    const matched = matchInterests(texts);
    // A page that matched nothing is never stored (review M2): it could hide a page's topics.
    if (!options.write || !options.voter || matched.length === 0) return matched;
    const voted = (await redis.eval(
      VOTE_SCRIPT,
      3,
      key,
      votesKey,
      newPagesKey(siteId, new Date(now)),
      options.voter.slice(0, 16),
      encode(matched),
      PAGE_VOTES_NEEDED,
      PAGE_CACHE_TTL_SECONDS,
      NEW_PAGES_PER_SITE_PER_DAY,
      PAGE_VOTERS_MAX,
      NEW_PAGES_TTL_SECONDS,
    )) as number;
    if (voted === 1) lruSet(key, matched, now);
    return matched;
  } catch (error) {
    // Never the texts or the URL in the log.
    logger.warn({ err: error }, 'page interest cache unavailable');
    return matchInterests(texts);
  }
}
