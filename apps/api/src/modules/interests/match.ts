/**
 * Page topic → interests (INT-01, plan 14 I3). Pure and in memory: no network, no AI. The texts
 * come from the tag (title, meta description, meta keywords), are used here and dropped; they are
 * never stored or logged (I6).
 */
import { INTERESTS, type InterestSlug } from '@adspherio/shared';

import { INTEREST_KEYWORDS } from './keywords';

export interface PageTexts {
  title?: string | undefined;
  description?: string | undefined;
  keywords?: string | undefined;
}

/** Field weights (I3): a title hit alone is enough; a description needs three. */
const WEIGHTS = { title: 3, keywords: 2, description: 1 } as const;
export const MIN_SCORE = 3;
export const MAX_MATCHES = 3;

const NUKTA = /़/g;
const CHANDRABINDU = /ँ/g;
/** Runs of anything that is not a letter, a combining mark (Devanagari vowel signs) or a digit. */
const SEPARATORS = /[^\p{L}\p{M}\p{N}]+/u;

/**
 * NFC, lower case, nukta dropped (फ़ = फ) and chandrabindu written as anusvara (ँ = ं), so the
 * common spelling variants of Hindi words meet. Applied to the dictionary and to page text alike.
 */
export function normalise(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(NUKTA, '').replace(CHANDRABINDU, 'ं');
}

export function tokenise(text: string): string[] {
  return normalise(text).split(SEPARATORS).filter(Boolean);
}

/** Dictionary entry (one word, or two joined by a space) → the interests it stands for. */
function buildIndex(): Map<string, InterestSlug[]> {
  const index = new Map<string, InterestSlug[]>();
  for (const { slug } of INTERESTS) {
    for (const entry of INTEREST_KEYWORDS[slug]) {
      const key = tokenise(entry).join(' ');
      if (!key) continue;
      const list = index.get(key) ?? [];
      if (!list.includes(slug)) list.push(slug);
      index.set(key, list);
    }
  }
  return index;
}

const INDEX = buildIndex();
const ORDER = new Map(INTERESTS.map((interest, position) => [interest.slug, position]));
const ASCII_WORD = /^[a-z]+$/;

/** A single word, or its English singular (-s, -es, -ies → -y) when only that is listed. */
function lookupWord(word: string): InterestSlug[] | undefined {
  const exact = INDEX.get(word);
  if (exact || word.length < 4 || !ASCII_WORD.test(word)) return exact;
  if (word.endsWith('ies')) return INDEX.get(`${word.slice(0, -3)}y`);
  if (!word.endsWith('s')) return undefined;
  return (
    INDEX.get(word.slice(0, -1)) ?? (word.endsWith('es') ? INDEX.get(word.slice(0, -2)) : undefined)
  );
}

/** Interest → number of distinct dictionary entries found in one text. */
function hitsIn(text: string | undefined): Map<InterestSlug, number> {
  const hits = new Map<InterestSlug, number>();
  if (!text) return hits;
  const tokens = tokenise(text);
  const seen = new Set<string>();
  const add = (key: string, interests: InterestSlug[] | undefined) => {
    if (!interests || seen.has(key)) return;
    seen.add(key);
    for (const interest of interests) hits.set(interest, (hits.get(interest) ?? 0) + 1);
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i]!;
    add(word, lookupWord(word));
    const next = tokens[i + 1];
    if (next) {
      const phrase = `${word} ${next}`;
      add(phrase, INDEX.get(phrase));
    }
  }
  return hits;
}

/**
 * The page's interests, best first: score = title hits × 3 + keyword hits × 2 + description
 * hits × 1 (each dictionary entry counted once per field); an interest counts at a score of 3 or
 * more; at most 3 are kept. Ties keep the order of INTERESTS. Empty when nothing matched.
 */
export function matchInterests(texts: PageTexts): InterestSlug[] {
  const scores = new Map<InterestSlug, number>();
  for (const field of ['title', 'keywords', 'description'] as const) {
    for (const [interest, count] of hitsIn(texts[field]))
      scores.set(interest, (scores.get(interest) ?? 0) + count * WEIGHTS[field]);
  }
  return [...scores.entries()]
    .filter(([, score]) => score >= MIN_SCORE)
    .sort((a, b) => b[1] - a[1] || ORDER.get(a[0])! - ORDER.get(b[0])!)
    .slice(0, MAX_MATCHES)
    .map(([interest]) => interest);
}

/** Tests: the normalised dictionary keys of each interest. */
export function dictionaryKeys(): Map<string, InterestSlug[]> {
  return new Map(INDEX);
}
