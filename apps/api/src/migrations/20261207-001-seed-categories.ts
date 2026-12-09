import { CATEGORY_SEED } from '@adspherio/shared';

import type { Migration } from '@/db/migrator';

/** Ad and site categories from SHR-03. Existing rows (maybe edited by an admin) are kept. */
export const seedCategories: Migration = {
  name: '20261207-001-seed-categories',
  async up({ db }) {
    const now = new Date();
    await db.collection('categories').bulkWrite(
      CATEGORY_SEED.map((category, index) => ({
        updateOne: {
          filter: { slug: category.slug },
          update: {
            $setOnInsert: {
              slug: category.slug,
              name: category.name,
              sensitive: category.sensitive,
              active: true,
              sortOrder: (index + 1) * 10,
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
        },
      })),
    );
  },
  async down({ db }) {
    await db
      .collection('categories')
      .deleteMany({ slug: { $in: CATEGORY_SEED.map((c) => c.slug) } });
  },
};
