import type { Collection, Document } from 'mongodb';

import type { Migration } from '@/db/migrator';

/** The partial experiment index on events, and the sparse one an earlier version of this made. */
const EVENTS_INDEX = 'experimentId_1_experimentEpoch_1_type_1_partial';
const OLD_SPARSE_EVENTS_INDEX = 'experimentId_1_experimentEpoch_1_type_1';

async function dropIndexIfPresent(collection: Collection<Document>, name: string): Promise<void> {
  const names = await collection
    .indexes()
    .then((indexes) => indexes.map((index) => index.name))
    // No collection yet: nothing to drop.
    .catch(() => [] as (string | undefined)[]);
  if (names.includes(name)) await collection.dropIndex(name);
}

/**
 * A/B testing (ABT-01, plan 13 D1, D2, D7, D11):
 * - the indexes of `experiments` (one open experiment per campaign: a partial unique index),
 *   `experimentStatsDaily` and the partial experiment index on `events` (only events of an
 *   experiment; a sparse compound index would hold every event, as each has `type`), made here
 *   explicitly so the large events collection gets its index in a known step. A sparse index of
 *   the same keys from an earlier version of this migration (local databases) is dropped
 * - `pausedBy` on ads that are already paused: `admin` under an admin hold, else `advertiser`
 */
export const experiments: Migration = {
  name: '20261212-002-experiments',
  async up({ db }) {
    const experimentsCollection = db.collection('experiments');
    await experimentsCollection.createIndex({ campaignId: 1, status: 1 });
    await experimentsCollection.createIndex({ advertiserId: 1, createdAt: -1 });
    await experimentsCollection.createIndex({ status: 1, startedAt: 1 });
    await experimentsCollection.createIndex(
      { campaignId: 1 },
      {
        unique: true,
        name: 'campaignId_open_unique',
        partialFilterExpression: { status: { $in: ['running', 'paused'] } },
      },
    );
    const stats = db.collection('experimentStatsDaily');
    await stats.createIndex(
      { date: 1, experimentId: 1, epoch: 1, adId: 1, siteId: 1 },
      { unique: true },
    );
    await stats.createIndex({ experimentId: 1, epoch: 1 });
    await stats.createIndex({ siteId: 1, date: 1 });
    const events = db.collection('events');
    await dropIndexIfPresent(events, OLD_SPARSE_EVENTS_INDEX);
    await events.createIndex(
      { experimentId: 1, experimentEpoch: 1, type: 1 },
      { name: EVENTS_INDEX, partialFilterExpression: { experimentId: { $exists: true } } },
    );

    const ads = db.collection('ads');
    await ads.updateMany(
      { status: 'paused', pausedBy: { $exists: false }, 'adminHold.action': 'pause' },
      { $set: { pausedBy: 'admin' } },
    );
    await ads.updateMany(
      { status: 'paused', pausedBy: { $exists: false } },
      { $set: { pausedBy: 'advertiser' } },
    );
  },
  async down({ db }) {
    // Assumes the code is rolled back too: the current models declare these indexes and read
    // `pausedBy`, and the hourly experiment job would keep running on the data that stays.
    // Experiment data is kept; only the events index (the costly one) and the backfill go.
    await dropIndexIfPresent(db.collection('events'), EVENTS_INDEX);
    await dropIndexIfPresent(db.collection('events'), OLD_SPARSE_EVENTS_INDEX);
    await db
      .collection('ads')
      .updateMany({ pausedBy: { $in: ['admin', 'advertiser'] } }, { $unset: { pausedBy: '' } });
  },
};
