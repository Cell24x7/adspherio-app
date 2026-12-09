import type { Migration } from '@/db/migrator';
import { newSellerId } from '@/lib/ids';

/** Gives every existing publisher profile an ads.txt seller id (PUB-02). New profiles get one on save. */
export const publisherSellerIds: Migration = {
  name: '20261208-001-publisher-seller-ids',
  async up({ db }) {
    const profiles = db.collection('publisherProfiles');
    const missing = await profiles
      .find({ sellerId: { $exists: false } }, { projection: { _id: 1 } })
      .toArray();
    for (const profile of missing) {
      await profiles.updateOne(
        { _id: profile._id, sellerId: { $exists: false } },
        { $set: { sellerId: newSellerId() } },
      );
    }
  },
  async down() {
    // Seller ids may already be in publishers' ads.txt files: never removed.
  },
};
