import type { Collection, Document } from 'mongodb';

import type { Migration } from '@/db/migrator';

/**
 * Sparse compound indexes on `events` replaced by partial ones (security review M2). A sparse
 * compound index skips a document only when it has none of the indexed fields, and every event
 * has `type` and `at`, so `{ clickId, type }` and `{ invalidReason, at }` held every event. The
 * partial ones hold only events with a click id, or with an invalid reason. Every query that used
 * them names the field with a value or `$exists: true`, so it can still use them:
 * - a conversion finds its click: `{ clickId: <id>, type: 'click' }`
 * - a reversal marks the conversions of its clicks: `{ type, clickId: { $in }, ... }`
 * - the fraud overview: `{ at, invalidReason: { $exists: true }, ipHash: ... }`
 * The new indexes have their own names, so start-up index creation and this migration never clash
 * with the old ones; each new one is built before the old one is dropped. The experiment index
 * (20261212-002) is made partial there; a database that ran the older 002 gets it fixed here.
 */
const REPLACED = [
  {
    keys: { clickId: 1, type: 1 },
    old: 'clickId_1_type_1',
    name: 'clickId_1_type_1_partial',
    partialFilterExpression: { clickId: { $exists: true } },
  },
  {
    keys: { invalidReason: 1, at: -1 },
    old: 'invalidReason_1_at_-1',
    name: 'invalidReason_1_at_-1_partial',
    partialFilterExpression: { invalidReason: { $exists: true } },
  },
  {
    keys: { experimentId: 1, experimentEpoch: 1, type: 1 },
    old: 'experimentId_1_experimentEpoch_1_type_1',
    name: 'experimentId_1_experimentEpoch_1_type_1_partial',
    partialFilterExpression: { experimentId: { $exists: true } },
  },
] as const;

async function indexNames(collection: Collection<Document>): Promise<string[]> {
  return (
    collection
      .indexes()
      .then((indexes) => indexes.map((index) => index.name ?? ''))
      // No collection yet: no indexes.
      .catch(() => [])
  );
}

export const partialEventIndexes: Migration = {
  name: '20261212-003-partial-event-indexes',
  async up({ db }) {
    const events = db.collection('events');
    for (const index of REPLACED) {
      await events.createIndex(index.keys, {
        name: index.name,
        partialFilterExpression: index.partialFilterExpression,
      });
      if ((await indexNames(events)).includes(index.old)) await events.dropIndex(index.old);
    }
  },
  async down({ db }) {
    // Assumes the code is rolled back too: the current event model declares the partial indexes.
    // The experiment index belongs to 20261212-002 and stays partial.
    const events = db.collection('events');
    for (const index of REPLACED.slice(0, 2)) {
      await events.createIndex(index.keys, { name: index.old, sparse: true });
      if ((await indexNames(events)).includes(index.name)) await events.dropIndex(index.name);
    }
  },
};
