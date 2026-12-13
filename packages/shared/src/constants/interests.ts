/**
 * Interests for targeting (INT-01, plan 14 I1, I2). A fixed list in code, not editable in admin,
 * so campaigns and reports stay comparable over time. An interest belongs to a page (its site's
 * categories and its topic), never to a person (I13).
 */

export const INTERESTS = [
  { slug: 'news', name: 'News', hindiName: 'समाचार' },
  { slug: 'sports', name: 'Sports', hindiName: 'खेल' },
  { slug: 'fashion', name: 'Fashion', hindiName: 'फ़ैशन' },
  { slug: 'beauty', name: 'Beauty', hindiName: 'सौंदर्य' },
  { slug: 'technology', name: 'Technology', hindiName: 'टेक्नोलॉजी' },
  { slug: 'gadgets', name: 'Gadgets', hindiName: 'गैजेट्स' },
  { slug: 'gaming', name: 'Gaming', hindiName: 'गेमिंग' },
  { slug: 'food', name: 'Food', hindiName: 'खाना-पीना' },
  { slug: 'travel', name: 'Travel', hindiName: 'यात्रा' },
  { slug: 'automobile', name: 'Automobile', hindiName: 'ऑटोमोबाइल' },
  { slug: 'finance', name: 'Finance', hindiName: 'वित्त' },
  { slug: 'business', name: 'Business', hindiName: 'व्यापार' },
  { slug: 'education', name: 'Education', hindiName: 'शिक्षा' },
  { slug: 'jobs', name: 'Jobs', hindiName: 'नौकरियाँ' },
  { slug: 'real-estate', name: 'Real Estate', hindiName: 'रियल एस्टेट' },
  { slug: 'health-fitness', name: 'Health & Fitness', hindiName: 'सेहत और फ़िटनेस' },
  { slug: 'entertainment', name: 'Entertainment', hindiName: 'मनोरंजन' },
  { slug: 'music', name: 'Music', hindiName: 'संगीत' },
  { slug: 'spirituality', name: 'Spirituality', hindiName: 'अध्यात्म' },
  { slug: 'parenting', name: 'Parenting', hindiName: 'पालन-पोषण' },
  { slug: 'home-living', name: 'Home & Living', hindiName: 'घर और रहन-सहन' },
  { slug: 'shopping', name: 'Shopping', hindiName: 'ख़रीदारी' },
  { slug: 'lifestyle', name: 'Lifestyle', hindiName: 'लाइफ़स्टाइल' },
  { slug: 'science', name: 'Science', hindiName: 'विज्ञान' },
  { slug: 'agriculture', name: 'Agriculture', hindiName: 'खेती-किसानी' },
] as const;

export type InterestSlug = (typeof INTERESTS)[number]['slug'];

export const INTEREST_SLUGS = INTERESTS.map((interest) => interest.slug) as [
  InterestSlug,
  ...InterestSlug[],
];

/** The interest stored on events and report rows when a page matched none ("Not matched"). */
export const INTEREST_NONE = 'none';
export type EventInterest = InterestSlug | typeof INTEREST_NONE;
export const INTEREST_NONE_LABEL = 'Not matched';

/** Most interests a site or ad unit can be given by hand, and a page can have (I4, I7). */
export const MAX_SITE_INTERESTS = 5;
export const MAX_PAGE_INTERESTS = 5;
/** Most interests a campaign can target (I8). */
export const MAX_CAMPAIGN_INTERESTS = 10;

const SLUG_SET: ReadonlySet<string> = new Set(INTEREST_SLUGS);
export const isInterestSlug = (value: unknown): value is InterestSlug =>
  typeof value === 'string' && SLUG_SET.has(value);

/**
 * Seeded site categories → interest (I2). `other` and the sensitive categories map to nothing,
 * except health-medicine, which the plan maps to health-fitness. Categories added later in admin
 * map to nothing until this map is updated.
 */
export const CATEGORY_INTERESTS: Readonly<Partial<Record<string, InterestSlug>>> = {
  news: 'news',
  games: 'gaming',
  education: 'education',
  technology: 'technology',
  sports: 'sports',
  fashion: 'fashion',
  food: 'food',
  finance: 'finance',
  entertainment: 'entertainment',
  travel: 'travel',
  automobile: 'automobile',
  'real-estate': 'real-estate',
  jobs: 'jobs',
  shopping: 'shopping',
  lifestyle: 'lifestyle',
  business: 'business',
  'kids-family': 'parenting',
  music: 'music',
  'movies-tv': 'entertainment',
  'health-medicine': 'health-fitness',
};

/** The interests of a site's categories, primary first, without repeats. */
export function interestsOfCategories(
  categories: readonly (string | null | undefined)[],
): InterestSlug[] {
  const out: InterestSlug[] = [];
  for (const category of categories) {
    const interest = category ? CATEGORY_INTERESTS[category] : undefined;
    if (interest && !out.includes(interest)) out.push(interest);
  }
  return out;
}

/** Name for a report row key: an interest's name, or "Not matched" for `none`. */
export function interestLabel(slug: string): string {
  if (slug === INTEREST_NONE) return INTEREST_NONE_LABEL;
  return INTERESTS.find((interest) => interest.slug === slug)?.name ?? slug;
}
