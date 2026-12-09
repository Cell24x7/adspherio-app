/** Seed list of ad and site categories. Sensitive ones are blocked by default for publishers. */
export interface CategorySeed {
  readonly slug: string;
  readonly name: string;
  readonly sensitive: boolean;
}

export const CATEGORY_SEED = [
  { slug: 'news', name: 'News', sensitive: false },
  { slug: 'games', name: 'Games', sensitive: false },
  { slug: 'education', name: 'Education', sensitive: false },
  { slug: 'technology', name: 'Technology', sensitive: false },
  { slug: 'sports', name: 'Sports', sensitive: false },
  { slug: 'fashion', name: 'Fashion', sensitive: false },
  { slug: 'food', name: 'Food', sensitive: false },
  { slug: 'finance', name: 'Finance', sensitive: false },
  { slug: 'entertainment', name: 'Entertainment', sensitive: false },
  { slug: 'travel', name: 'Travel', sensitive: false },
  { slug: 'automobile', name: 'Automobile', sensitive: false },
  { slug: 'real-estate', name: 'Real Estate', sensitive: false },
  { slug: 'jobs', name: 'Jobs', sensitive: false },
  { slug: 'shopping', name: 'Shopping', sensitive: false },
  { slug: 'lifestyle', name: 'Lifestyle', sensitive: false },
  { slug: 'business', name: 'Business', sensitive: false },
  { slug: 'kids-family', name: 'Kids & Family', sensitive: false },
  { slug: 'music', name: 'Music', sensitive: false },
  { slug: 'movies-tv', name: 'Movies & TV', sensitive: false },
  { slug: 'other', name: 'Other', sensitive: false },
  { slug: 'alcohol', name: 'Alcohol', sensitive: true },
  { slug: 'gambling', name: 'Gambling', sensitive: true },
  { slug: 'dating', name: 'Dating', sensitive: true },
  { slug: 'political', name: 'Political', sensitive: true },
  { slug: 'crypto', name: 'Crypto', sensitive: true },
  { slug: 'health-medicine', name: 'Health & Medicine', sensitive: true },
] as const satisfies readonly CategorySeed[];
