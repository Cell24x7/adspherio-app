import type { Migration } from '@/db/migrator';
import { ensureDefaultAutoSlots } from '@/modules/autoAds/autoAds.service';

/**
 * Auto ads (plan 19): every website already verified (waiting for approval or approved) gets the
 * default auto spaces, so the site script it already has starts placing ads by itself. Websites
 * verified later get them on verification. Apps are left alone.
 */
export const autoAds: Migration = {
  name: '20261226-001-auto-ads',
  async up({ db }) {
    const sites = db.collection('sites').find(
      {
        status: { $in: ['pending_approval', 'approved'] },
        kind: { $ne: 'app' },
        'autoAds.setupAt': { $exists: false },
      },
      { projection: { _id: 1 } },
    );
    for await (const site of sites) await ensureDefaultAutoSlots(site._id);
  },
  async down({ db }) {
    // Assumes the code is rolled back too: the auto spaces are archived (their reports stay).
    await db
      .collection('adUnits')
      .updateMany({ auto: { $exists: true } }, { $set: { status: 'archived' } });
    await db.collection('sites').updateMany({}, { $unset: { autoAds: 1 } });
  },
};
