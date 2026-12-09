import { DEFAULT_SETTINGS, INDIAN_STATES, CATEGORY_SEED } from '@adspherio/shared';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { trusted } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MigrationLockedError, Migrator, validateMigrations, type Migration } from '@/db/migrator';
import { createMigrator, migrateUp } from '@/db/runMigrations';
import { connectDb, disconnectDb } from '@/lib/db';
import { verifyPassword } from '@/lib/password';
import { MIGRATIONS } from '@/migrations';
import { ALL_MODELS } from '@/models';
import { ISO_COUNTRY_CODES } from '@/migrations/20261207-003-seed-geo';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { EventModel } from '@/modules/events/event.model';
import { GeoCountryModel } from '@/modules/geo/geoCountry.model';
import { GeoStateModel } from '@/modules/geo/geoState.model';
import { SettingModel } from '@/modules/settings/setting.model';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';
import { DEMO_EMAILS, DEMO_PASSWORD, seedDemo } from '@/seeds/demo';
import { SeedRefusedError, seedSuperAdmin } from '@/seeds/superAdmin';

let mongo: MongoMemoryReplSet;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
}, 120_000);

afterAll(async () => {
  await disconnectDb();
  await mongo.stop();
}, 120_000);

const db = () => mongoose.connection.db!;

describe('migration list', () => {
  it('is valid and ordered', () => {
    expect(() => validateMigrations(MIGRATIONS)).not.toThrow();
    const bad = (name: string): Migration => ({ name, up: () => Promise.resolve() });
    expect(() => validateMigrations([bad('2026-1-x')])).toThrow('Bad migration name');
    expect(() => validateMigrations([bad('20261207-001-a'), bad('20261207-001-a')])).toThrow(
      'Duplicate',
    );
    expect(() => validateMigrations([bad('20261208-001-a'), bad('20261207-001-b')])).toThrow(
      'out of order',
    );
  });
});

describe('migrate up on an empty database (DB-03)', { timeout: 60_000 }, () => {
  it('creates indexes and runs every migration', async () => {
    const result = await migrateUp();
    expect(result.ran).toEqual(MIGRATIONS.map((migration) => migration.name));
    // Locally autoIndex also builds indexes, so only check that none is missing afterwards.
    for (const model of ALL_MODELS) expect((await model.diffIndexes()).toCreate).toEqual([]);
    expect((await createMigrator().status()).every((item) => item.appliedAt)).toBe(true);
  });

  it('seeds categories, settings and geo data', async () => {
    expect(await CategoryModel.countDocuments()).toBe(CATEGORY_SEED.length);
    expect(await CategoryModel.countDocuments({ sensitive: true })).toBe(6);
    const business = await SettingModel.findById('business').lean();
    expect(business?.values).toMatchObject({
      commissionBps: DEFAULT_SETTINGS.commissionBps,
      minTopupPaise: 50_000,
    });
    expect(business?.version).toBe(1);
    expect(await SettingModel.countDocuments()).toBe(3);
    expect(await SettingHistoryModel.countDocuments({ version: 1 })).toBe(3);
    expect(await GeoCountryModel.countDocuments()).toBe(249);
    expect(ISO_COUNTRY_CODES).toContain('IN');
    expect((await GeoCountryModel.findOne({ code: 'IN' }).lean())?.name).toBe('India');
    expect(await GeoStateModel.countDocuments({ countryCode: 'IN' })).toBe(INDIAN_STATES.length);
    expect((await GeoStateModel.findOne({ code: 'MH' }).lean())?.gstCode).toBe('27');
  });

  it('a second run changes nothing and keeps admin edits', async () => {
    await CategoryModel.updateOne({ slug: 'news' }, { $set: { name: 'News & Media' } });
    const result = await migrateUp();
    expect(result).toEqual({ indexesCreated: 0, ran: [] });
    // Running a seed migration again (as after a crash) must not overwrite edits.
    await MIGRATIONS[0]!.up({
      db: db(),
      client: mongoose.connection.getClient(),
      session: mongoose.connection.getClient().startSession(),
    });
    expect((await CategoryModel.findOne({ slug: 'news' }).lean())?.name).toBe('News & Media');
    expect(await CategoryModel.countDocuments()).toBe(CATEGORY_SEED.length);
  });

  it('the lock stops a parallel run, and a crashed lock is reported', async () => {
    await db()
      .collection('migrationLocks')
      .insertOne({ _id: 'migrate' as never, lockedAt: new Date(), host: 'other' });
    await expect(createMigrator().up()).rejects.toThrow(MigrationLockedError);
    await db().collection('migrationLocks').deleteMany({});
  });

  it('down rolls back the last migration, and up runs it again', async () => {
    expect(await createMigrator().down(2)).toEqual([
      '20261208-001-publisher-seller-ids',
      '20261207-003-seed-geo',
    ]);
    expect(await GeoCountryModel.countDocuments()).toBe(0);
    expect(await createMigrator().up()).toEqual([
      '20261207-003-seed-geo',
      '20261208-001-publisher-seller-ids',
    ]);
    expect(await GeoCountryModel.countDocuments()).toBe(249);
  });

  it('stops at the first failing migration and does not mark it applied', async () => {
    const failing: Migration[] = [
      {
        name: '20990101-001-ok',
        up: async ({ db: database }) => {
          await database.collection('tmp').insertOne({ a: 1 });
        },
      },
      { name: '20990101-002-broken', up: () => Promise.reject(new Error('boom')) },
    ];
    const migrator = new Migrator(db(), mongoose.connection.getClient(), failing);
    await expect(migrator.up()).rejects.toThrow('Migration 20990101-002-broken up failed');
    const status = await migrator.status();
    expect(status.map((item) => Boolean(item.appliedAt))).toEqual([true, false]);
    expect(await db().collection('migrationLocks').countDocuments()).toBe(0);
  });
});

describe('seeds', { timeout: 60_000 }, () => {
  it('creates one super admin and refuses a second', async () => {
    await expect(seedSuperAdmin({ email: 'root@example.com', password: 'short' })).rejects.toThrow(
      SeedRefusedError,
    );
    const admin = await seedSuperAdmin({ email: 'Root@Example.com', password: 'Strong pass 1' });
    expect(admin.email).toBe('root@example.com');
    const stored = await UserModel.findById(admin.id).select('+passwordHash +twoFactor').lean();
    expect(stored).toMatchObject({ role: 'admin', status: 'active', isSuperAdmin: true });
    expect(stored?.twoFactor?.enabled).toBe(false);
    expect(await verifyPassword(stored!.passwordHash, 'Strong pass 1')).toBe(true);
    expect(await AuditLogModel.countDocuments({ action: 'admin.seed_super_admin' })).toBe(1);
    await expect(
      seedSuperAdmin({ email: 'other@example.com', password: 'Strong pass 1' }),
    ).rejects.toThrow('already exists');
  });

  it('demo data is consistent: wallet = ledger sum, stats = events', async () => {
    const summary = await seedDemo();
    expect(summary.events).toBeGreaterThan(1_000);
    expect(
      await UserModel.countDocuments({ email: trusted({ $in: Object.values(DEMO_EMAILS) }) }),
    ).toBe(4);
    const advertiser = await UserModel.findOne({ email: DEMO_EMAILS.advertiser })
      .select('+passwordHash')
      .lean();
    expect(await verifyPassword(advertiser!.passwordHash, DEMO_PASSWORD)).toBe(true);

    const wallet = await WalletModel.findOne({ advertiserId: advertiser!._id }).lean();
    const sums = await LedgerEntryModel.aggregate<{ _id: string; total: number }>([
      { $match: { advertiserId: advertiser!._id } },
      { $group: { _id: '$bucket', total: { $sum: '$amountPaise' } } },
    ]);
    const byBucket = Object.fromEntries(sums.map((row) => [row._id, row.total]));
    expect(wallet?.paidPaise).toBe(byBucket.paid);
    expect(wallet?.promoPaise).toBe(byBucket.promo);
    expect(wallet?.paidPaise).toBe(summary.walletPaidPaise);

    const [eventSpend] = await EventModel.aggregate<{ total: number }>([
      { $group: { _id: null, total: { $sum: '$costMicros' } } },
    ]);
    const [statsSpend] = await StatsDailyModel.aggregate<{ total: number }>([
      { $group: { _id: null, total: { $sum: '$spendMicros' } } },
    ]);
    expect(statsSpend?.total).toBe(eventSpend?.total);
    expect(eventSpend!.total).toBeGreaterThan(0);

    const event = await EventModel.findOne().lean();
    expect(event!.expiresAt.getTime() - event!.at.getTime()).toBeGreaterThanOrEqual(
      89 * 24 * 60 * 60 * 1_000,
    );
    await expect(seedDemo()).rejects.toThrow('already exists');
  }, 60_000);
});
