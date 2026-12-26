/**
 * Every migration, in order (DB-03). Add new ones at the end; `pnpm db:migrate:create <name>`
 * writes the file and the line here. Never edit or reorder a migration that has run anywhere.
 */
import type { Migration } from '@/db/migrator';

import { seedCategories } from './20261207-001-seed-categories';
import { seedSettings } from './20261207-002-seed-settings';
import { seedGeo } from './20261207-003-seed-geo';
import { publisherSellerIds } from './20261208-001-publisher-seller-ids';
import { capConversionValue } from './20261212-001-cap-conversion-value';
import { experiments } from './20261212-002-experiments';
import { partialEventIndexes } from './20261212-003-partial-event-indexes';
import { interests } from './20261213-001-interests';
import { nativeCssRecheck } from './20261213-002-native-css-recheck';
import { apps } from './20261214-001-apps';
import { socialAds } from './20261215-001-social-ads';
import { autoAds } from './20261226-001-auto-ads';

export const MIGRATIONS: readonly Migration[] = [
  seedCategories,
  seedSettings,
  seedGeo,
  publisherSellerIds,
  capConversionValue,
  experiments,
  partialEventIndexes,
  interests,
  nativeCssRecheck,
  apps,
  socialAds,
  autoAds,
];
