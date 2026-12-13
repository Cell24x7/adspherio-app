/**
 * Interests in the web app (INT-01, INT-02, plan 14 I1, I7, I8): the options of the interest
 * pickers and readable lists. An interest belongs to a page, never to a person.
 */
import {
  INTERESTS,
  interestLabel,
  interestsOfCategories,
  type CampaignLimits,
} from '@adspherio/shared';

import type { ComboboxOption } from '@/components/ui/combobox';

/** The 25 interests, English name first and the Hindi name as the second line. */
export const INTEREST_OPTIONS: ComboboxOption[] = INTERESTS.map((interest) => ({
  value: interest.slug,
  label: interest.name,
  description: interest.hindiName,
  descriptionLang: 'hi',
  keywords: [interest.hindiName],
}));

/** "Sports, Food" (or `empty` for no interests). */
export function interestNames(slugs: readonly string[], empty = ''): string {
  return slugs.length ? slugs.map(interestLabel).join(', ') : empty;
}

/** What "automatic" means for a site today: the interests of its main and second topic. */
export function automaticInterestNames(site: {
  primaryCategory: string | null;
  secondaryCategory: string | null;
}): string {
  return interestNames(interestsOfCategories([site.primaryCategory, site.secondaryCategory]));
}

/**
 * Whether advertisers may add interests (setting `interestTargetingEnabled`, plan 14 S7), from
 * `/advertiser/campaigns/limits`. While the limits load, the field counts as on (the API refuses a
 * new list while the switch is off, and that error shows on the step).
 */
export function interestTargetingOn(limits: CampaignLimits | undefined): boolean {
  return limits?.interestTargetingEnabled ?? true;
}
