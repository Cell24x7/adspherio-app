import type { Migration } from '@/db/migrator';

/** The indexes this migration makes on `statsInterestDaily`, by name. */
const INDEXES = [
  {
    keys: { date: 1, adId: 1, adUnitId: 1, interest: 1 },
    name: 'date_1_adId_1_adUnitId_1_interest_1',
    unique: true,
  },
  { keys: { advertiserId: 1, date: -1 }, name: 'advertiserId_1_date_-1' },
  { keys: { campaignId: 1, date: -1 }, name: 'campaignId_1_date_-1' },
  { keys: { publisherId: 1, date: -1 }, name: 'publisherId_1_date_-1' },
  { keys: { siteId: 1, date: -1 }, name: 'siteId_1_date_-1' },
  { keys: { adUnitId: 1, date: -1 }, name: 'adUnitId_1_date_-1' },
] as const;

/**
 * Interest targeting (INT-01, INT-02, plan 14 I7–I11): the indexes of the new per-interest daily
 * rollup `statsInterestDaily`, made here explicitly so production gets them in a known step. The
 * new `interests` lists on sites, ad units and campaign targeting and `interest` on events need no
 * backfill: a missing list means "empty" (automatic, or every page) and a missing event interest is
 * rolled up as `none`. Nothing on `events` is indexed: reports read the rollup.
 */
export const interests: Migration = {
  name: '20261213-001-interests',
  async up({ db }) {
    const stats = db.collection('statsInterestDaily');
    for (const index of INDEXES)
      await stats.createIndex(index.keys, {
        name: index.name,
        ...('unique' in index ? { unique: index.unique } : {}),
      });
  },
  async down({ db }) {
    // Assumes the code is rolled back too (the current model declares these indexes). The rows
    // are kept; only the indexes go.
    const stats = db.collection('statsInterestDaily');
    const names = await stats
      .indexes()
      .then((list) => list.map((index) => index.name ?? ''))
      // No collection yet: nothing to drop.
      .catch(() => [] as string[]);
    for (const index of INDEXES) if (names.includes(index.name)) await stats.dropIndex(index.name);
  },
};
