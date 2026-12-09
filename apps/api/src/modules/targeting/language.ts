/**
 * Visitor language (TGT-02, plan 06 A16): the browser language sent by the tag, then the
 * Accept-Language header, reduced to the languages campaigns can target.
 */
import { TARGETING_LANGUAGES } from '@adspherio/shared';

const SUPPORTED = new Set<string>(TARGETING_LANGUAGES.map((language) => language.code));

/** Supported language codes in order of preference, without repeats. */
export function parseLanguages(
  tagLanguages: string | string[] | undefined,
  acceptLanguage: string | undefined,
): string[] {
  const fromTag = (
    Array.isArray(tagLanguages) ? tagLanguages : tagLanguages ? [tagLanguages] : []
  ).map((tag) => ({ tag, q: 2 }));
  const fromHeader = (acceptLanguage ?? '')
    .split(',')
    .slice(0, 20)
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const qParam = params.find((param) => param.trim().startsWith('q='));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      // Keep header order for equal q values.
      return { tag, q: (Number.isFinite(q) ? q : 0) - index / 1000 };
    });
  const ordered = [...fromTag, ...fromHeader]
    .filter((entry) => entry.q > 0)
    .sort((a, b) => b.q - a.q);
  const codes: string[] = [];
  for (const { tag } of ordered) {
    const base = tag.trim().toLowerCase().split(/[-_]/)[0] ?? '';
    if (SUPPORTED.has(base) && !codes.includes(base)) codes.push(base);
  }
  return codes;
}

/** Campaign choice check: an empty list means every language. */
export function matchesLanguages(
  campaignLanguages: readonly string[],
  visitor: readonly string[],
): boolean {
  return campaignLanguages.length === 0 || visitor.some((code) => campaignLanguages.includes(code));
}
