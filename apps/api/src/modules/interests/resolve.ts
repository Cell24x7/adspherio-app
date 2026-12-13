/**
 * Which interests a page has (INT-01, plan 14 I4, I10). Pure functions over what the serving
 * snapshot knows about the unit and site and what the page matched.
 */
import {
  CATEGORY_INTERESTS,
  INTEREST_NONE,
  MAX_PAGE_INTERESTS,
  interestsOfCategories,
  type EventInterest,
  type InterestSlug,
} from '@adspherio/shared';

export interface PageInterests {
  /** At most 5. Empty when nothing is known about the page. */
  interests: InterestSlug[];
  /** Recorded on events when no campaign interest decides it (I10). */
  primary: EventInterest;
  /** Where the list came from. */
  source: 'unit' | 'site' | 'page';
}

export interface ResolveInput {
  unitInterests: readonly InterestSlug[];
  siteInterests: readonly InterestSlug[];
  primaryCategory: string;
  secondaryCategory: string | null;
  /** What the page's title, description and keywords matched (best first). */
  pageMatches: readonly InterestSlug[];
}

/** True when the publisher set interests by hand: the page is then not matched or cached. */
export const hasHandSetInterests = (input: Pick<ResolveInput, 'unitInterests' | 'siteInterests'>) =>
  input.unitInterests.length > 0 || input.siteInterests.length > 0;

/**
 * I4: the unit's own list, else the site's own list (hand-set lists win, and their first entry is
 * the primary interest), else the page matches followed by the site categories' interests (at most
 * 5). The automatic primary is the first page match, else the primary category's interest, else
 * `none`.
 */
export function resolveInterests(input: ResolveInput): PageInterests {
  const handSet = input.unitInterests.length > 0 ? input.unitInterests : input.siteInterests;
  if (handSet.length > 0) {
    const interests = handSet.slice(0, MAX_PAGE_INTERESTS);
    return {
      interests,
      primary: interests[0] ?? INTEREST_NONE,
      source: input.unitInterests.length > 0 ? 'unit' : 'site',
    };
  }
  const interests: InterestSlug[] = [];
  for (const interest of [
    ...input.pageMatches,
    ...interestsOfCategories([input.primaryCategory, input.secondaryCategory]),
  ]) {
    if (interests.length >= MAX_PAGE_INTERESTS) break;
    if (!interests.includes(interest)) interests.push(interest);
  }
  return {
    interests,
    primary: input.pageMatches[0] ?? CATEGORY_INTERESTS[input.primaryCategory] ?? INTEREST_NONE,
    source: 'page',
  };
}

/**
 * The interest stored on the impression's events (token `n`, I10): the first of the campaign's
 * interests the page has, else the page's primary interest, else `none`.
 */
export function eventInterest(
  campaignInterests: readonly InterestSlug[],
  page: PageInterests,
): EventInterest {
  return campaignInterests.find((interest) => page.interests.includes(interest)) ?? page.primary;
}
