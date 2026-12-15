import type { Migration } from '@/db/migrator';

/**
 * Instagram, Facebook and Google ads (M15, plan 17 S6): every campaign saved before runs on
 * Adspherio (`channel: 'adspherio'`). The new collections (`socialConnections`,
 * `socialAccounts`, `socialStatsDaily`, `socialFakeObjects`) and the campaign index
 * `{channel, status}` are created by the index step of the migration run; settings need nothing
 * (`socialAdsEnabled` and `socialServiceFeeBps` come from their defaults: off and 15%).
 */
export const socialAds: Migration = {
  name: '20261215-001-social-ads',
  async up({ db }) {
    await db
      .collection('campaigns')
      .updateMany({ channel: { $exists: false } }, { $set: { channel: 'adspherio' } });
  },
  async down({ db }) {
    // Assumes the code is rolled back too and no social campaign was made (they would become
    // Adspherio campaigns without a bid): remove those by hand first.
    await db
      .collection('campaigns')
      .updateMany({ channel: 'adspherio' }, { $unset: { channel: 1 } });
  },
};
