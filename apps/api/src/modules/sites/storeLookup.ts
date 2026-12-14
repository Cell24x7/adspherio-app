/**
 * Store lookups for publisher apps (APP-01, plan 15 P5, P7–P9, P12, P13).
 * - iOS: the iTunes Lookup JSON (country `in`, then `us`). When it lists no seller website, the
 *   developer website link is read from the `apps.apple.com` page.
 * - Android: the Google Play page, read only when a publisher adds an app or presses "Refresh",
 *   never on a schedule (P13).
 * Every call goes through `safeFetch` (SSRF-safe, size and time limits). Store text is untrusted:
 * it is cut, stripped of control characters and never used as HTML. The icon is downloaded and
 * re-encoded to a 128×128 PNG in our storage, never hotlinked.
 * Locally, `STORE_LOOKUP_DEV_ORIGIN` sends every call to fixture pages (like SITE_CHECK_DEV_ORIGIN).
 */
import { randomBytes } from 'node:crypto';

import {
  AppPlatform,
  AppStoreStatus,
  categoryForStoreGenre,
  domainSchema,
  isChildrenGenre,
  storeUrlOf,
  type StoreRef,
} from '@adspherio/shared';
import sharp from 'sharp';

import { env } from '@/config/env';
import { reencodeImage } from '@/lib/images';
import { logger } from '@/lib/logger';
import { SafeFetchError, safeFetch, type SafeResponse } from '@/lib/safeFetch';
import { publicUrl, putObject } from '@/lib/storage';

export interface StoreFetchOptions {
  maxBytes?: number;
  accept?: string;
}

/** Network calls of the lookups (tests replace them with fixtures). */
export interface StoreLookupDeps {
  fetch: (url: string, options?: StoreFetchOptions) => Promise<SafeResponse>;
}

/** APP_ENV=local only: the real URL's path and query, fetched from a local fixture server. */
async function fetchFromDevOrigin(url: string, origin: string): Promise<SafeResponse> {
  const target = new URL(url);
  const res = await fetch(new URL(`${target.pathname}${target.search}`, origin), {
    headers: { 'X-Adspherio-Store': target.hostname },
    redirect: 'manual',
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    url,
    headers: { 'content-type': res.headers.get('content-type') ?? '' },
    body: bytes.toString('utf8'),
    bytes,
  };
}

const defaultDeps: StoreLookupDeps = {
  fetch: (url, options = {}) =>
    env.STORE_LOOKUP_DEV_ORIGIN
      ? fetchFromDevOrigin(url, env.STORE_LOOKUP_DEV_ORIGIN)
      : safeFetch(url, {
          maxBytes: options.maxBytes ?? 512 * 1024,
          ...(options.accept ? { accept: options.accept } : {}),
        }),
};
let deps: StoreLookupDeps = defaultDeps;

/** Tests: replace the network calls (null = the real ones). */
export function setStoreLookupDepsForTests(next: Partial<StoreLookupDeps> | null): void {
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

/** What a store says about an app. */
export interface StoreListing {
  ref: StoreRef;
  storeUrl: string;
  status: AppStoreStatus;
  name: string | null;
  bundleId: string | null;
  /** The store's icon URL: downloaded and re-encoded, never shown as it is. */
  iconSourceUrl: string | null;
  developerName: string | null;
  developerUrl: string | null;
  /** Where app-ads.txt is looked for (P7), from `developerUrl` only. */
  developerDomain: string | null;
  genre: string | null;
  suggestedCategory: string | null;
  /** The store files it under a children's genre (P8). */
  forChildren: boolean;
}

// ---------------------------------------------------------------------------------------------
// Untrusted text
// ---------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/** HTML entities in store page text → characters. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (whole, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X'))
      return String.fromCodePoint(Number.parseInt(code.slice(2), 16) || 32);
    if (code.startsWith('#')) return String.fromCodePoint(Number(code.slice(1)) || 32);
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/**
 * Store text, safe to keep: no tags or control characters, spaces folded, cut to `max`. Entities
 * are decoded first, so an encoded tag (`&lt;script&gt;`) is removed too.
 */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = decodeEntities(value)
    .replace(/<[^>]*>/g, ' ')
    // eslint-disable-next-line no-control-regex -- control characters are removed
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, max) : null;
}

/** An http(s) URL from the store, or null. */
export function cleanUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(decodeEntities(value.trim()));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Developer domain (P7, IAB app-ads.txt 1.0)
// ---------------------------------------------------------------------------------------------

/** Two-part public suffixes that stop the walk up to the parent domain. */
const TWO_PART_SUFFIXES = new Set([
  'co.in',
  'net.in',
  'org.in',
  'firm.in',
  'gen.in',
  'ind.in',
  'ac.in',
  'edu.in',
  'gov.in',
  'res.in',
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'co.kr',
  'co.za',
  'co.id',
  'com.br',
  'com.cn',
  'com.hk',
  'com.mx',
  'com.my',
  'com.sg',
  'com.tr',
  'com.tw',
  'com.bd',
  'com.pk',
  'com.np',
  'com.lk',
]);

/**
 * A link to an app store (Apple, Google Play) rather than a developer's own website: store pages
 * link to themselves, and such a domain must never become the developer domain (review L2).
 */
export function isStoreUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return /(^|\.)(apple\.com|itunes\.com|google\.com|android\.com|goo\.gl|g\.co)$/.test(
      new URL(url).hostname.toLowerCase().replace(/\.$/, ''),
    );
  } catch {
    return false;
  }
}

/** The developer domain of a store's developer URL: its host without `www.` or `m.`. */
export function developerDomainOf(developerUrl: string | null): string | null {
  if (!developerUrl) return null;
  let host: string;
  try {
    host = new URL(developerUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  host = host.replace(/^(www|m)\./, '');
  // App stores are not a developer's own website.
  if (isStoreUrl(developerUrl)) return null;
  const parsed = domainSchema.safeParse(host);
  return parsed.success ? parsed.data : null;
}

/**
 * Where app-ads.txt is looked for (IAB app-ads.txt 1.0): the developer domain, then its parent
 * when it has three or more labels and the parent is not a public suffix like `co.in`.
 */
export function appAdsTxtDomains(domain: string): string[] {
  const labels = domain.split('.');
  if (labels.length < 3) return [domain];
  const parent = labels.slice(1).join('.');
  if (TWO_PART_SUFFIXES.has(parent)) return [domain];
  return [domain, parent];
}

// ---------------------------------------------------------------------------------------------
// iOS: iTunes Lookup (and the App Store page for the developer website)
// ---------------------------------------------------------------------------------------------

interface ItunesResult {
  trackName?: unknown;
  bundleId?: unknown;
  artworkUrl512?: unknown;
  artworkUrl100?: unknown;
  primaryGenreName?: unknown;
  genres?: unknown;
  sellerName?: unknown;
  artistName?: unknown;
  sellerUrl?: unknown;
}

/** The developer website link of an App Store page ("Developer Website"), or null. */
export function appStoreDeveloperUrl(html: string): string | null {
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]{0,300}?)<\/a>/gi)) {
    const text = cleanText(match[2], 100) ?? '';
    if (!/developer website/i.test(text)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? '')?.[1];
    const url = cleanUrl(href);
    // A link back to the store is not the developer website: keep looking (review L2).
    if (url && !isStoreUrl(url)) return url;
  }
  return null;
}

async function lookupIos(ref: StoreRef): Promise<StoreListing> {
  const storeUrl = storeUrlOf(ref);
  const base = emptyListing(ref, storeUrl);
  let reached = false;
  let result: ItunesResult | undefined;
  let country = 'in';
  for (const code of ['in', 'us']) {
    try {
      const res = await deps.fetch(
        `https://itunes.apple.com/lookup?id=${encodeURIComponent(ref.storeId)}&country=${code}`,
        { accept: 'application/json' },
      );
      if (res.status < 200 || res.status >= 300) continue;
      reached = true;
      const json = JSON.parse(res.body) as { resultCount?: unknown; results?: unknown };
      const first = Array.isArray(json.results) ? (json.results[0] as ItunesResult) : undefined;
      if (first) {
        result = first;
        country = code;
        break;
      }
    } catch (error) {
      logger.debug({ err: error, storeId: ref.storeId }, 'itunes lookup failed');
    }
  }
  if (!result)
    return { ...base, status: reached ? AppStoreStatus.NotFound : AppStoreStatus.Unknown };

  // iTunes' sellerUrl first; the App Store page only when it is missing or a store link.
  let developerUrl = cleanUrl(result.sellerUrl);
  if (isStoreUrl(developerUrl)) developerUrl = null;
  if (!developerUrl) {
    try {
      const page = await deps.fetch(`https://apps.apple.com/${country}/app/id${ref.storeId}`, {
        maxBytes: 2 * 1024 * 1024,
      });
      if (page.status >= 200 && page.status < 300) developerUrl = appStoreDeveloperUrl(page.body);
    } catch (error) {
      logger.debug({ err: error, storeId: ref.storeId }, 'app store page failed');
    }
  }
  const genres = [
    cleanText(result.primaryGenreName, 100),
    ...(Array.isArray(result.genres) ? result.genres.map((genre) => cleanText(genre, 100)) : []),
  ].filter((genre): genre is string => Boolean(genre));
  const genre = genres[0] ?? null;
  return {
    ...base,
    status: AppStoreStatus.Live,
    name: cleanText(result.trackName, 100),
    bundleId: cleanBundle(result.bundleId),
    iconSourceUrl: cleanUrl(result.artworkUrl512) ?? cleanUrl(result.artworkUrl100),
    developerName: cleanText(result.sellerName, 200) ?? cleanText(result.artistName, 200),
    developerUrl,
    developerDomain: developerDomainOf(developerUrl),
    genre,
    suggestedCategory: categoryForStoreGenre(genre),
    forChildren: genres.some(isChildrenGenre),
  };
}

const cleanBundle = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,255}$/.test(value) ? value : null;

// ---------------------------------------------------------------------------------------------
// Android: the Google Play page
// ---------------------------------------------------------------------------------------------

interface PlayFacts {
  name: string | null;
  icon: string | null;
  genre: string | null;
  genreText: string | null;
  developerName: string | null;
  developerUrl: string | null;
}

/** Reads the name, icon, genre and developer website from a Google Play page (or nulls). */
export function parsePlayPage(html: string): PlayFacts {
  const facts: PlayFacts = {
    name: null,
    icon: null,
    genre: null,
    genreText: null,
    developerName: null,
    developerUrl: null,
  };
  // 1. Structured data (schema.org SoftwareApplication).
  for (const match of html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      const data = JSON.parse(match[1] ?? '') as Record<string, unknown>;
      const type = typeof data['@type'] === 'string' ? data['@type'] : '';
      if (!/Application/.test(type)) continue;
      facts.name ??= cleanText(data.name, 100);
      facts.icon ??= cleanUrl(data.image);
      facts.genre ??=
        typeof data.applicationCategory === 'string'
          ? cleanText(data.applicationCategory, 100)
          : null;
      const author = data.author as { name?: unknown; url?: unknown } | undefined;
      facts.developerName ??= cleanText(author?.name, 200);
      const authorUrl = cleanUrl(author?.url);
      if (authorUrl && !isStoreUrl(authorUrl)) facts.developerUrl ??= authorUrl;
    } catch {
      // not JSON: try the next block
    }
  }
  // 2. Meta tags and links.
  const meta = (property: string) =>
    new RegExp(
      `<meta[^>]+(?:property|name|itemprop)=["']${property}["'][^>]*content=["']([^"']*)["']`,
      'i',
    ).exec(html)?.[1] ??
    new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${property}["']`,
      'i',
    ).exec(html)?.[1];
  facts.name ??= cleanText(meta('og:title')?.replace(/\s+-\s+Apps on Google Play\s*$/i, ''), 100);
  facts.icon ??= cleanUrl(meta('og:image'));
  const category = /href=["'][^"']*\/store\/apps\/category\/([A-Z_]{2,40})["']/.exec(html)?.[1];
  facts.genre ??= category ?? null;
  const genreText = /itemprop=["']genre["'][^>]*>([^<]{1,100})</i.exec(html)?.[1];
  facts.genreText = cleanText(genreText, 100);
  // 3. The developer website in "App support": a link whose text is "Website" (only without one
  // in the structured data). Store links are skipped and the scan goes on (review L2).
  if (!facts.developerUrl)
    for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi)) {
      const text = cleanText(match[2], 200) ?? '';
      if (!/^(website|visit website)\b/i.test(text)) continue;
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? '')?.[1];
      const url = cleanUrl(href);
      if (url && !isStoreUrl(url)) {
        facts.developerUrl = url;
        break;
      }
    }
  return facts;
}

async function lookupAndroid(ref: StoreRef): Promise<StoreListing> {
  const storeUrl = storeUrlOf(ref);
  const base = { ...emptyListing(ref, storeUrl), bundleId: ref.storeId };
  let page: SafeResponse;
  try {
    page = await deps.fetch(
      `https://play.google.com/store/apps/details?id=${encodeURIComponent(ref.storeId)}&hl=en&gl=IN`,
      { maxBytes: 4 * 1024 * 1024 },
    );
  } catch (error) {
    logger.debug(
      { err: error instanceof SafeFetchError ? error.reason : error },
      'play page failed',
    );
    return { ...base, status: AppStoreStatus.Unknown };
  }
  if (page.status === 404) return { ...base, status: AppStoreStatus.NotFound };
  if (page.status < 200 || page.status >= 300) return { ...base, status: AppStoreStatus.Unknown };
  const facts = parsePlayPage(page.body);
  // Play changed its page and nothing could be read: the publisher types the name (P9).
  if (!facts.name) return { ...base, status: AppStoreStatus.Unknown };
  const genres = [facts.genre, facts.genreText].filter((genre): genre is string => Boolean(genre));
  return {
    ...base,
    status: AppStoreStatus.Live,
    name: facts.name,
    iconSourceUrl: facts.icon,
    developerName: facts.developerName,
    developerUrl: facts.developerUrl,
    developerDomain: developerDomainOf(facts.developerUrl),
    genre: facts.genre ?? facts.genreText,
    suggestedCategory: categoryForStoreGenre(facts.genre) ?? categoryForStoreGenre(facts.genreText),
    forChildren: genres.some(isChildrenGenre),
  };
}

function emptyListing(ref: StoreRef, storeUrl: string): StoreListing {
  return {
    ref,
    storeUrl,
    status: AppStoreStatus.Unknown,
    name: null,
    bundleId: null,
    iconSourceUrl: null,
    developerName: null,
    developerUrl: null,
    developerDomain: null,
    genre: null,
    suggestedCategory: null,
    forChildren: false,
  };
}

/** Looks an app up in its store. Never throws for store problems: they give `unknown`. */
export async function lookupStore(ref: StoreRef): Promise<StoreListing> {
  return ref.platform === AppPlatform.Ios ? lookupIos(ref) : lookupAndroid(ref);
}

// ---------------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------------

const ICON_SIZE = 128;
const ICON_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif']);

/** Downloads a store icon and makes our 128×128 PNG of it (metadata dropped), or null. */
export async function fetchIcon(sourceUrl: string | null): Promise<Buffer | null> {
  if (!sourceUrl) return null;
  try {
    const res = await deps.fetch(sourceUrl, {
      maxBytes: 2 * 1024 * 1024,
      accept: 'image/png,image/jpeg,image/webp,image/*;q=0.8',
    });
    if (res.status < 200 || res.status >= 300 || !res.bytes?.length) return null;
    const meta = await sharp(res.bytes, { limitInputPixels: 25_000_000 }).metadata();
    if (!meta.format || !ICON_FORMATS.has(meta.format)) return null;
    const png = await sharp(res.bytes, { limitInputPixels: 25_000_000 })
      .resize(ICON_SIZE, ICON_SIZE, { fit: 'cover' })
      .png()
      .toBuffer();
    return await reencodeImage(png, 'image/png');
  } catch (error) {
    logger.debug({ err: error }, 'store icon not read');
    return null;
  }
}

/** Stores an icon made by `fetchIcon` under `apps/icons/<yyyy>/<mm>/` (public bucket). */
export async function storeIcon(
  png: Buffer,
  now = new Date(),
): Promise<{ key: string; url: string }> {
  const month = `${String(now.getUTCFullYear())}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const key = `apps/icons/${month}/${randomBytes(12).toString('base64url')}.png`;
  await putObject('public', key, png, 'image/png');
  return { key, url: publicUrl(key) };
}
