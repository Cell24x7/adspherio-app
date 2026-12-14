/**
 * Landing page text for the AI (plan 16 A5): fetched server-side with `safeFetch` (SSRF-safe:
 * public addresses only, every redirect checked, 10 s, size limit), the main text extracted
 * (title, meta description, headings, first paragraphs), emails and phone numbers removed, at
 * most 6,000 characters. Cached 24 hours in Redis by URL hash: `ai:lp:<sha256(url)>`. A page that
 * cannot be read is not cached; the feature then works without it.
 */
import { createHash } from 'node:crypto';

import { logger } from '@/lib/logger';
import { getRedis } from '@/lib/redis';
import { SafeFetchError, safeFetch, type SafeFetchOptions } from '@/lib/safeFetch';

import { redactContacts } from './policy';

export const LANDING_TEXT_MAX = 6_000;
export const LANDING_CACHE_TTL_SECONDS = 86_400;
const MAX_BYTES = 512 * 1024;

export const landingCacheKey = (url: string) =>
  `ai:lp:${createHash('sha256').update(url).digest('hex')}`;

let fetchOptions: SafeFetchOptions = {};
/** Tests: let safeFetch reach a local test server. */
export function setLandingFetchOptionsForTests(options: SafeFetchOptions): void {
  fetchOptions = options;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rupee: '₹',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const value =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isInteger(value) && value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : '';
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const plain = (html: string) =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

function metaContent(html: string, name: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (key !== name) continue;
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (content) return plain(content);
  }
  return null;
}

/** The page's title, description, headings and first paragraphs, as plain text lines. */
export function extractPageText(html: string, max = LANDING_TEXT_MAX): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const lines: string[] = [];
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1];
  if (title && plain(title)) lines.push(`Title: ${plain(title)}`);
  const description = metaContent(body, 'description') ?? metaContent(body, 'og:description');
  if (description) lines.push(`Description: ${description}`);
  const headings = [...body.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]\s*>/gi)]
    .map((match) => plain(match[1] ?? ''))
    .filter((text) => text.length >= 2)
    .slice(0, 15);
  if (headings.length) lines.push(`Headings: ${headings.join(' | ')}`);
  const paragraphs = [...body.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
    .map((match) => plain(match[2] ?? ''))
    .filter((text) => text.length >= 20)
    .slice(0, 30);
  for (const paragraph of paragraphs) lines.push(paragraph);
  const text = redactContacts(lines.join('\n'));
  return [...text].slice(0, max).join('');
}

/**
 * The landing page's text, from the cache or fetched now. Null when the page cannot be read
 * (blocked address, error status, not HTML, no text). Never throws.
 */
export async function landingPageText(url: string): Promise<string | null> {
  const key = landingCacheKey(url);
  try {
    const cached = await getRedis().get(key);
    if (cached !== null) return cached;
  } catch (error) {
    logger.warn({ err: error }, 'landing page cache unavailable');
  }
  let text: string | null = null;
  try {
    const response = await safeFetch(url, { maxBytes: MAX_BYTES, ...fetchOptions });
    const type = String(response.headers['content-type'] ?? 'text/html').toLowerCase();
    if (
      response.status >= 200 &&
      response.status < 300 &&
      (type.includes('text/html') || type.includes('text/plain') || type.includes('xhtml'))
    )
      text = extractPageText(response.body) || null;
  } catch (error) {
    // The reason only: never the URL (it can carry personal data in its query).
    logger.info(
      { reason: error instanceof SafeFetchError ? error.reason : 'unknown' },
      'landing page not read for AI',
    );
    return null;
  }
  if (text === null) return null;
  try {
    await getRedis().set(key, text, 'EX', LANDING_CACHE_TTL_SECONDS);
  } catch {
    // Works without the cache.
  }
  return text;
}
