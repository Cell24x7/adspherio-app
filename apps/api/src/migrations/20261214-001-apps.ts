import type { Collection, Document } from 'mongodb';

import type { Migration } from '@/db/migrator';

/** The old full unique index on `sites`, replaced by the partial one for websites (plan 15 P4). */
const OLD_DOMAIN_INDEX = 'publisherId_1_domain_1';

/** The `sites` indexes of plan 15 P4, as the site model declares them. */
const INDEXES = [
  {
    keys: { publisherId: 1, domain: 1 },
    name: 'publisherId_1_domain_1_web',
    unique: true,
    partialFilterExpression: { kind: 'web' },
  },
  {
    keys: { publisherId: 1, 'app.platform': 1, 'app.storeId': 1 },
    name: 'publisherId_1_app.platform_1_app.storeId_1_app',
    unique: true,
    partialFilterExpression: { kind: 'app' },
  },
  {
    keys: { 'app.platform': 1, 'app.storeId': 1 },
    name: 'app.platform_1_app.storeId_1',
    partialFilterExpression: { kind: 'app' },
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

/**
 * Publisher apps (M13, plan 15 P1, P4): every site saved before is a website (`kind: 'web'`), the
 * unique `{publisherId, domain}` index becomes partial for websites (apps have no domain until the
 * store lists one, and two apps of one publisher may share a developer domain), and apps get their
 * own unique `{publisherId, app.platform, app.storeId}`. The new indexes have their own names and
 * are built before the old one is dropped. Campaigns need no backfill: a missing
 * `placement.channels` means websites only (R18). Units, events and settings need none either.
 */
export const apps: Migration = {
  name: '20261214-001-apps',
  async up({ db }) {
    const sites = db.collection('sites');
    await sites.updateMany({ kind: { $exists: false } }, { $set: { kind: 'web' } });
    const names = await indexNames(sites);
    for (const index of INDEXES)
      if (!names.includes(index.name))
        await sites.createIndex(index.keys, {
          name: index.name,
          partialFilterExpression: index.partialFilterExpression,
          ...('unique' in index ? { unique: index.unique } : {}),
        });
    if ((await indexNames(sites)).includes(OLD_DOMAIN_INDEX))
      await sites.dropIndex(OLD_DOMAIN_INDEX);
  },
  async down({ db }) {
    // Assumes the code is rolled back too and that no app was added (an app has no domain, so
    // the old full index could not be built): apps must be removed by hand first.
    const sites = db.collection('sites');
    if (!(await indexNames(sites)).includes(OLD_DOMAIN_INDEX))
      await sites.createIndex(
        { publisherId: 1, domain: 1 },
        { name: OLD_DOMAIN_INDEX, unique: true },
      );
    const names = await indexNames(sites);
    for (const index of INDEXES) if (names.includes(index.name)) await sites.dropIndex(index.name);
    await sites.updateMany({ kind: 'web' }, { $unset: { kind: 1 } });
  },
};
