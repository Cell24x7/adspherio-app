/**
 * Landing page text for the AI (plan 16 A5): fetched server-side with `safeFetch` (SSRF-safe:
 * public addresses only, every redirect checked, 10 s, size limit), the main text extracted
 * (title, meta description, headings, first paragraphs; from the first 100 KB of the HTML, in
 * linear time), emails and phone numbers removed, at most 6,000 characters. Cached 24 hours in Redis by URL hash: `ai:lp:<sha256(url)>`. A page that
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
  // Bounded alternatives: every `&` is looked at once, a few characters ahead at most.
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,10});/gi, (whole, code: string) => {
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

/*
 * Everything below runs in time linear in the page size (the page comes from the internet: a
 * regex that backtracks over it would block the event loop). Only the first 100 KB of the HTML
 * are read; tags are found with `/<[^<>]*>/g` (each `<` scans only up to the next `<` or `>`),
 * and blocks such as <script> are skipped with indexOf, never with a lazy `[\s\S]*?` regex.
 */

/** HTML read for the text: the main text of a page is near its top. */
export const LANDING_HTML_MAX = 100 * 1024;
/** Characters kept from one title, heading or paragraph. */
const ITEM_MAX = 1_000;
/** Characters of a tag read for its attributes (meta tags are short). */
const TAG_MAX = 2_000;

const TAG = /<[^<>]*>/g;

const plain = (html: string) => decodeEntities(html.replace(TAG, ' ')).replace(/\s+/g, ' ').trim();

/** ASCII letters in lower case, every other character unchanged (so indexes still match). */
const asciiLower = (text: string) => text.replace(/[A-Z]+/g, (run) => run.toLowerCase());

const SKIPPED_BLOCKS = ['script', 'style', 'noscript', 'svg', 'template', 'iframe'] as const;
const isNameChar = (char: string | undefined) => char !== undefined && /[a-z0-9-]/.test(char);

/**
 * The HTML without comments and without script, style, noscript, svg, template and iframe
 * blocks (each replaced by a space). One pass with indexOf: an unclosed comment or block ends
 * the page there.
 */
export function stripBlocks(html: string): string {
  const lower = asciiLower(html);
  const out: string[] = [];
  let position = 0;
  for (;;) {
    const open = lower.indexOf('<', position);
    if (open === -1) {
      out.push(html.slice(position));
      break;
    }
    let end = -1;
    let skipped = false;
    if (lower.startsWith('<!--', open)) {
      const close = lower.indexOf('-->', open + 4);
      end = close === -1 ? -1 : close + 3;
      skipped = true;
    } else {
      const name = SKIPPED_BLOCKS.find(
        (block) => lower.startsWith(block, open + 1) && !isNameChar(lower[open + 1 + block.length]),
      );
      if (name) {
        const close = lower.indexOf(`</${name}`, open + 1 + name.length);
        const closeEnd = close === -1 ? -1 : lower.indexOf('>', close);
        end = closeEnd === -1 ? -1 : closeEnd + 1;
        skipped = true;
      }
    }
    if (!skipped) {
      out.push(html.slice(position, open + 1));
      position = open + 1;
      continue;
    }
    out.push(html.slice(position, open), ' ');
    if (end === -1) break;
    position = end;
  }
  return out.join('');
}

/** The name of a tag (`<h1 class="x">` → `h1`, `</p>` → `/p`), lower case; null if none. */
function tagName(tag: string): string | null {
  const match = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]{0,15})(?![a-zA-Z0-9])/.exec(tag.slice(0, 40));
  return match ? `${match[1] ?? ''}${match[2]!.toLowerCase()}` : null;
}

/**
 * The plain text of each element named in `names` (closed by its own end tag), in page order.
 * Elements inside a collected element are part of its text (like `<li><p>…</p></li>`). An
 * element that is never closed is left out.
 */
function collectText(body: string, names: ReadonlySet<string>, limit: number): string[] {
  const items: string[] = [];
  let open: { name: string; parts: string[]; size: number } | null = null;
  let last = 0;
  for (const match of body.matchAll(TAG)) {
    if (open && open.size < ITEM_MAX) {
      const text = body.slice(last, Math.min(match.index, last + ITEM_MAX - open.size));
      open.parts.push(text);
      open.size += text.length;
    }
    last = match.index + match[0].length;
    const name = tagName(match[0]);
    if (!name) continue;
    if (open) {
      if (name === `/${open.name}`) {
        items.push(plain(open.parts.join(' ')));
        open = null;
        if (items.length >= limit) break;
      } else if (open.size < ITEM_MAX) open.parts.push(' ');
    } else if (names.has(name)) open = { name, parts: [], size: 0 };
  }
  return items;
}

function metaContent(body: string, wanted: readonly string[]): string | null {
  const found = new Map<string, string>();
  for (const match of body.matchAll(TAG)) {
    if (tagName(match[0]) !== 'meta') continue;
    const tag = match[0].slice(0, TAG_MAX);
    const key = /\b(?:name|property)\s*=\s*["']([^"']{1,100})["']/i.exec(tag)?.[1]?.toLowerCase();
    if (!key || !wanted.includes(key) || found.has(key)) continue;
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (content) found.set(key, plain(content));
  }
  for (const key of wanted) {
    const value = found.get(key);
    if (value) return value;
  }
  return null;
}

/**
 * The page's title, description, headings and first paragraphs, as plain text lines, with
 * emails and phone numbers removed. At most `max` characters, in time linear in the page size
 * (only the first 100 KB of the HTML are read).
 */
export function extractPageText(html: string, max = LANDING_TEXT_MAX): string {
  const body = stripBlocks(html.slice(0, LANDING_HTML_MAX));
  const lines: string[] = [];
  const title = collectText(body, new Set(['title']), 1)[0];
  if (title) lines.push(`Title: ${title}`);
  const description = metaContent(body, ['description', 'og:description']);
  if (description) lines.push(`Description: ${description}`);
  const headings = collectText(body, new Set(['h1', 'h2', 'h3']), 60)
    .filter((text) => text.length >= 2)
    .slice(0, 15);
  if (headings.length) lines.push(`Headings: ${headings.join(' | ')}`);
  const paragraphs = collectText(body, new Set(['p', 'li']), 120)
    .filter((text) => text.length >= 20)
    .slice(0, 30);
  for (const paragraph of paragraphs) lines.push(paragraph);
  // Cut before removing contacts (so that runs on a few thousand characters only), with some
  // room so a number at the edge is still seen whole; then cut to the limit.
  const cut = [...lines.join('\n')].slice(0, max + 100).join('');
  return [...redactContacts(cut)].slice(0, max).join('');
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
