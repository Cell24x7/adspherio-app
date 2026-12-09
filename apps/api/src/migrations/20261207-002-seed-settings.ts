import { BANNER_RULES, DEFAULT_SETTINGS, VIDEO_RULES } from '@adspherio/shared';

import type { Migration } from '@/db/migrator';

/**
 * First version of every settings group (ADM-05). Values marked "confirm with your CA" are
 * placeholders (task file 0.3); invoices are blocked until the company details are filled in.
 */
export const INITIAL_SETTINGS = {
  business: {
    ...DEFAULT_SETTINGS,
    bannerMaxBytes: BANNER_RULES.defaultMaxBytes,
    videoMaxBytes: VIDEO_RULES.defaultMaxBytes,
    videoMaxDurationSeconds: VIDEO_RULES.defaultMaxDurationSeconds,
    skipAfterSeconds: VIDEO_RULES.defaultSkipAfterSeconds,
    /** TDS on publisher payouts: confirm with your CA. Empty = not set. */
    tdsBps: null,
  },
  company: {
    legalName: 'Adspherio',
    tradeName: 'Adspherio',
    /** Registered address and GSTIN: fill in from the admin settings before the first invoice. */
    address: null,
    gstin: null,
    /** Internal state code (INDIAN_STATES) of the registered office; decides CGST+SGST vs IGST. */
    stateCode: null,
    /** 998365 = sale of internet advertising space or time. Confirm with your CA. */
    sacCode: '998365',
    invoicePrefix: 'ADS',
    creditNotePrefix: 'ADS-CN',
    email: null,
    phone: null,
  },
  fraud: {
    /** Serve tokens older than this are invalid (FRD-03). */
    tokenTtlSeconds: 15 * 60,
    /** Click sooner than this after the ad appeared is invalid (FRD-03). */
    minClickDelayMs: 1_000,
    /** Repeated clicks from one IP on one campaign within this window are invalid (FRD-03). */
    repeatClickWindowMinutes: 60,
    /** Per-IP limits (FRD-02); above them events are invalid. */
    maxAdRequestsPerIpPerMinute: 60,
    maxClicksPerIpPerHour: 10,
    /** Mark traffic from data-centre IP ranges invalid (FRD-02). */
    blockDatacenterIps: true,
    /** Alerts (FRD-03, FRD-06). */
    ctrAlertPercent: 10,
    ivtAlertPercent: 20,
  },
} as const;

export const seedSettings: Migration = {
  name: '20261207-002-seed-settings',
  async up({ db }) {
    const now = new Date();
    for (const [key, values] of Object.entries(INITIAL_SETTINGS)) {
      const result = await db
        .collection<{ _id: string }>('settings')
        .updateOne(
          { _id: key },
          { $setOnInsert: { _id: key, values, version: 1, createdAt: now, updatedAt: now } },
          { upsert: true },
        );
      if (result.upsertedCount) {
        await db.collection('settingsHistory').updateOne(
          { key, version: 1 },
          {
            $setOnInsert: {
              key,
              version: 1,
              after: values,
              note: 'Initial values (migration 002)',
              createdAt: now,
            },
          },
          { upsert: true },
        );
      }
    }
  },
  async down({ db }) {
    const keys = Object.keys(INITIAL_SETTINGS);
    await db.collection<{ _id: string }>('settings').deleteMany({ _id: { $in: keys }, version: 1 });
    await db.collection('settingsHistory').deleteMany({ key: { $in: keys }, version: 1 });
  },
};
