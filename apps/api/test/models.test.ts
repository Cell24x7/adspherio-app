import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ImmutableRecordError } from '@/db/fields';
import { ensureIndexes } from '@/db/migrator';
import { connectDb, disconnectDb } from '@/lib/db';
import { ALL_MODELS } from '@/models';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

let mongo: MongoMemoryReplSet;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
  await ensureIndexes(ALL_MODELS);
}, 120_000);

afterAll(async () => {
  await disconnectDb();
  await mongo.stop();
});

async function indexesOf(collection: string) {
  return mongoose.connection.db!.collection(collection).indexes();
}

function hasIndex(
  indexes: Awaited<ReturnType<typeof indexesOf>>,
  key: Record<string, number | string>,
  options: { unique?: boolean; ttl?: number } = {},
) {
  return indexes.some(
    (index) =>
      JSON.stringify(index.key) === JSON.stringify(key) &&
      (options.unique === undefined || Boolean(index.unique) === options.unique) &&
      (options.ttl === undefined || index.expireAfterSeconds === options.ttl),
  );
}

const adminId = new mongoose.Types.ObjectId();

describe('models (DB-01)', { timeout: 30_000 }, () => {
  it('registers one model per collection, with explicit collection names', () => {
    const names = ALL_MODELS.map((model) => model.collection.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'sessions',
        'advertiserProfiles',
        'publisherProfiles',
        'kyc',
        'categories',
        'settings',
        'wallets',
        'ledgerEntries',
        'paymentOrders',
        'invoices',
        'creditNotes',
        'refunds',
        'sites',
        'adUnits',
        'campaigns',
        'ads',
        'geoCountries',
        'geoStates',
        'geoCities',
        'geoPincodes',
        'events',
        'statsHourly',
        'statsDaily',
        'publisherEarnings',
        'payouts',
        'payoutBatches',
        'notifications',
        'emailLogs',
        'auditLogs',
        'blocklists',
        'fraudAlerts',
      ]),
    );
  });

  it('created every declared index (nothing left to create)', async () => {
    for (const model of ALL_MODELS) {
      const diff = await model.diffIndexes();
      expect(diff.toCreate, model.collection.name).toEqual([]);
    }
  });
});

describe('indexes and retention (DB-02)', () => {
  it('has the unique indexes', async () => {
    expect(hasIndex(await indexesOf('users'), { email: 1 }, { unique: true })).toBe(true);
    expect(hasIndex(await indexesOf('invoices'), { number: 1 }, { unique: true })).toBe(true);
    expect(hasIndex(await indexesOf('creditNotes'), { number: 1 }, { unique: true })).toBe(true);
    expect(
      hasIndex(await indexesOf('sites'), { publisherId: 1, domain: 1 }, { unique: true }),
    ).toBe(true);
    expect(
      hasIndex(await indexesOf('ledgerEntries'), { idempotencyKey: 1 }, { unique: true }),
    ).toBe(true);
    expect(
      hasIndex(await indexesOf('paymentOrders'), { razorpayPaymentId: 1 }, { unique: true }),
    ).toBe(true);
    expect(
      hasIndex(await indexesOf('webhookEvents'), { provider: 1, eventId: 1 }, { unique: true }),
    ).toBe(true);
    expect(hasIndex(await indexesOf('events'), { dedupeKey: 1 }, { unique: true })).toBe(true);
    expect(
      hasIndex(await indexesOf('publisherEarnings'), { siteId: 1, date: 1 }, { unique: true }),
    ).toBe(true);
    expect(
      hasIndex(await indexesOf('payouts'), { publisherId: 1, month: 1 }, { unique: true }),
    ).toBe(true);
  });

  it('deletes raw events, sessions and tokens automatically (TTL)', async () => {
    expect(hasIndex(await indexesOf('events'), { expiresAt: 1 }, { ttl: 0 })).toBe(true);
    expect(hasIndex(await indexesOf('sessions'), { expiresAt: 1 }, { ttl: 0 })).toBe(true);
    expect(hasIndex(await indexesOf('authTokens'), { expiresAt: 1 }, { ttl: 0 })).toBe(true);
    expect(hasIndex(await indexesOf('notifications'), { expiresAt: 1 }, { ttl: 0 })).toBe(true);
    // Rollups are kept forever.
    expect(
      (await indexesOf('statsDaily')).some((index) => index.expireAfterSeconds !== undefined),
    ).toBe(false);
  });

  it('rejects a second user with the same email (any case)', async () => {
    const base = { passwordHash: 'x', role: 'advertiser' as const, name: 'Asha' };
    await UserModel.create({ ...base, email: 'asha@example.com' });
    await expect(UserModel.create({ ...base, email: 'ASHA@example.com' })).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('allows only one super admin', async () => {
    const base = { passwordHash: 'x', role: 'admin' as const, name: 'Admin', isSuperAdmin: true };
    await UserModel.create({ ...base, email: 'root1@example.com' });
    await expect(UserModel.create({ ...base, email: 'root2@example.com' })).rejects.toMatchObject({
      code: 11000,
    });
    await UserModel.create({ ...base, isSuperAdmin: undefined, email: 'admin2@example.com' });
  });
});

describe('money fields', () => {
  it('reject fractions and negatives, accept whole paise', async () => {
    const advertiserId = new mongoose.Types.ObjectId();
    await expect(WalletModel.create({ advertiserId, paidPaise: 10.5 })).rejects.toThrow(
      /whole number/,
    );
    await expect(WalletModel.create({ advertiserId, paidPaise: -1 })).rejects.toThrow();
    const wallet = await WalletModel.create({ advertiserId, paidPaise: 1_000 });
    expect(wallet.promoPaise).toBe(0);
  });

  it('validate campaign targeting values', async () => {
    const campaign = new CampaignModel({
      advertiserId: adminId,
      name: 'Test',
      format: 'banner',
      pricingModel: 'cpm',
      bidPaise: 1_500,
      totalBudgetPaise: 1_00_000,
      dailyBudgetPaise: 20_000,
      schedule: { startAt: new Date() },
      targeting: {
        geoInclude: [
          { level: 'radius', center: { type: 'Point', coordinates: [200, 10] }, radiusKm: 80 },
        ],
      },
    });
    const error = await campaign.validate().then(
      () => undefined,
      (failure: mongoose.Error.ValidationError) => failure,
    );
    expect(Object.keys(error?.errors ?? {})).toEqual(
      expect.arrayContaining([
        'targeting.geoInclude.0.center.coordinates',
        'targeting.geoInclude.0.radiusKm',
      ]),
    );
  });
});

describe('append-only collections (decision E4)', () => {
  async function newEntry(key: string) {
    return LedgerEntryModel.create({
      walletId: new mongoose.Types.ObjectId(),
      advertiserId: new mongoose.Types.ObjectId(),
      type: 'topup_credit',
      bucket: 'paid',
      amountPaise: 1_000,
      balanceAfter: { paidPaise: 1_000, promoPaise: 0, heldPaise: 0 },
      idempotencyKey: key,
      description: 'Top-up',
    });
  }

  it('ledger entries cannot be updated or deleted in any way', async () => {
    const entry = await newEntry('payment:pay_1');
    await expect(
      LedgerEntryModel.updateOne({ _id: entry._id }, { amountPaise: 5 }),
    ).rejects.toThrow(ImmutableRecordError);
    await expect(LedgerEntryModel.updateMany({}, { amountPaise: 5 })).rejects.toThrow(
      ImmutableRecordError,
    );
    await expect(
      LedgerEntryModel.findOneAndUpdate({ _id: entry._id }, { amountPaise: 5 }),
    ).rejects.toThrow(ImmutableRecordError);
    await expect(LedgerEntryModel.replaceOne({ _id: entry._id }, {})).rejects.toThrow(
      ImmutableRecordError,
    );
    await expect(LedgerEntryModel.deleteOne({ _id: entry._id })).rejects.toThrow(
      ImmutableRecordError,
    );
    await expect(LedgerEntryModel.deleteMany({})).rejects.toThrow(ImmutableRecordError);
    await expect(LedgerEntryModel.findOneAndDelete({ _id: entry._id })).rejects.toThrow(
      ImmutableRecordError,
    );
    await expect(entry.deleteOne()).rejects.toThrow(ImmutableRecordError);
    entry.description = 'changed';
    await expect(entry.save()).rejects.toThrow(ImmutableRecordError);
    await expect(
      LedgerEntryModel.bulkWrite([{ deleteOne: { filter: { _id: entry._id } } }]),
    ).rejects.toThrow(ImmutableRecordError);
    const stored = await LedgerEntryModel.findById(entry._id).lean();
    expect(stored?.description).toBe('Top-up');
  });

  it('the same idempotency key is never written twice', async () => {
    await newEntry('payment:pay_2');
    await expect(newEntry('payment:pay_2')).rejects.toMatchObject({ code: 11000 });
  });

  it('audit logs and settings history are append-only too', async () => {
    const log = await AuditLogModel.create({
      actorRole: 'system',
      action: 'test.run',
      targetType: 'test',
    });
    await expect(AuditLogModel.updateOne({ _id: log._id }, { note: 'x' })).rejects.toThrow(
      ImmutableRecordError,
    );
    await SettingHistoryModel.create({ key: 'business', version: 1, after: { a: 1 } });
    await expect(SettingHistoryModel.deleteMany({})).rejects.toThrow(ImmutableRecordError);
  });
});
