import {
  CATEGORY_SEED,
  DEFAULT_SETTINGS,
  INDIAN_STATES,
  MAX_CONVERSION_VALUE_PAISE,
} from '@adspherio/shared';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { trusted } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MigrationLockedError, Migrator, validateMigrations, type Migration } from '@/db/migrator';
import { createMigrator, migrateUp } from '@/db/runMigrations';
import { connectDb, disconnectDb } from '@/lib/db';
import { decryptField } from '@/lib/crypto';
import { verifyPassword } from '@/lib/password';
import { MIGRATIONS } from '@/migrations';
import { ALL_MODELS } from '@/models';
import { ISO_COUNTRY_CODES } from '@/migrations/20261207-003-seed-geo';
import { capConversionValue } from '@/migrations/20261212-001-cap-conversion-value';
import { experiments } from '@/migrations/20261212-002-experiments';
import { partialEventIndexes } from '@/migrations/20261212-003-partial-event-indexes';
import { interests } from '@/migrations/20261213-001-interests';
import { nativeCssRecheck } from '@/migrations/20261213-002-native-css-recheck';
import { socialAds } from '@/migrations/20261215-001-social-ads';
import { AdModel } from '@/modules/ads/ad.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { EventModel } from '@/modules/events/event.model';
import { GeoCountryModel } from '@/modules/geo/geoCountry.model';
import { GeoStateModel } from '@/modules/geo/geoState.model';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache, getSettings } from '@/modules/settings/settings.service';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { StatsInterestDailyModel } from '@/modules/stats/statsInterestDaily.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';
import {
  DEMO_APPS,
  DEMO_APPS_SEED_NOTE,
  DEMO_EMAILS,
  DEMO_PASSWORD,
  seedDemo,
  seedDemoApps,
} from '@/seeds/demo';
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

  it('lowers a conversion value cap above ₹1 crore to the maximum (review L4)', async () => {
    const before = await SettingModel.findById('business').lean();
    await SettingModel.updateOne(
      { _id: 'business' },
      { $set: { 'values.conversionMaxValuePaise': MAX_CONVERSION_VALUE_PAISE * 5 } },
    );
    const run = () =>
      capConversionValue.up({
        db: db(),
        client: mongoose.connection.getClient(),
        session: mongoose.connection.getClient().startSession(),
      });
    await run();
    const after = await SettingModel.findById('business').lean();
    expect(after?.values).toMatchObject({ conversionMaxValuePaise: MAX_CONVERSION_VALUE_PAISE });
    expect(after?.version).toBe((before?.version ?? 0) + 1);
    expect(
      await SettingHistoryModel.countDocuments({ key: 'business', version: after?.version }),
    ).toBe(1);
    // Within the limit: nothing changes.
    await run();
    expect((await SettingModel.findById('business').lean())?.version).toBe(after?.version);
  });

  it('gives paused ads a pausedBy and makes the A/B test indexes (plan 13)', async () => {
    const ads = db().collection('ads');
    const base = { name: 'x', format: 'banner', landingUrl: 'https://a.example/' };
    await ads.insertMany([
      { ...base, status: 'paused' },
      { ...base, status: 'paused', adminHold: { action: 'pause', reason: 'r', at: new Date() } },
      { ...base, status: 'paused', pausedBy: 'experiment' },
      { ...base, status: 'approved' },
    ]);
    const run = () =>
      experiments.up({
        db: db(),
        client: mongoose.connection.getClient(),
        session: mongoose.connection.getClient().startSession(),
      });
    await run();
    await run();
    const rows = await ads
      .find<{ pausedBy?: string }>({}, { projection: { status: 1, pausedBy: 1 } })
      .toArray();
    expect(rows.map((row) => row.pausedBy ?? null)).toEqual([
      'advertiser',
      'admin',
      'experiment',
      null,
    ]);
    const indexes = await db().collection('experiments').indexes();
    expect(indexes.find((index) => index.name === 'campaignId_open_unique')).toMatchObject({
      unique: true,
      partialFilterExpression: { status: { $in: ['running', 'paused'] } },
    });
    const eventIndexes = await db().collection('events').indexes();
    expect(
      eventIndexes.find(
        (index) => index.name === 'experimentId_1_experimentEpoch_1_type_1_partial',
      ),
    ).toMatchObject({ partialFilterExpression: { experimentId: { $exists: true } } });
    expect(eventIndexes.map((index) => index.name)).not.toContain(
      'experimentId_1_experimentEpoch_1_type_1',
    );
    await ads.deleteMany({});
  });

  it('replaces the sparse compound event indexes with partial ones (review M2)', async () => {
    const events = db().collection('events');
    const context = () => ({
      db: db(),
      client: mongoose.connection.getClient(),
      session: mongoose.connection.getClient().startSession(),
    });
    const partial = [
      'clickId_1_type_1_partial',
      'invalidReason_1_at_-1_partial',
      'experimentId_1_experimentEpoch_1_type_1_partial',
    ];
    const old = [
      'clickId_1_type_1',
      'invalidReason_1_at_-1',
      'experimentId_1_experimentEpoch_1_type_1',
    ];
    // A database as the earlier code left it: the sparse indexes, no partial ones.
    for (const name of partial) await events.dropIndex(name);
    await events.createIndex({ clickId: 1, type: 1 }, { sparse: true });
    await events.createIndex({ invalidReason: 1, at: -1 }, { sparse: true });
    await events.createIndex({ experimentId: 1, experimentEpoch: 1, type: 1 }, { sparse: true });
    await partialEventIndexes.up(context());
    await partialEventIndexes.up(context());
    let names = (await events.indexes()).map((index) => index.name);
    for (const name of partial) expect(names).toContain(name);
    for (const name of old) expect(names).not.toContain(name);
    expect(
      (await events.indexes()).find((index) => index.name === 'clickId_1_type_1_partial'),
    ).toMatchObject({ partialFilterExpression: { clickId: { $exists: true } } });
    expect((await EventModel.diffIndexes()).toCreate).toEqual([]);

    // The queries that relied on them still use them.
    const plan = async (filter: object) =>
      JSON.stringify((await events.find(filter).explain('queryPlanner')).queryPlanner);
    expect(await plan({ clickId: 'abc', type: 'click' })).toContain('clickId_1_type_1_partial');
    expect(
      await plan({
        type: 'conversion',
        clickId: { $in: ['a', 'b'] },
        invalidReason: { $exists: false },
      }),
    ).toContain('clickId_1_type_1_partial');
    expect(
      await plan({
        at: { $gte: new Date(0) },
        invalidReason: { $exists: true },
        ipHash: { $exists: true },
      }),
    ).toContain('invalidReason_1_at_-1_partial');
    expect(
      await plan({
        experimentId: new mongoose.Types.ObjectId(),
        experimentEpoch: 1,
        type: 'conversion',
      }),
    ).toContain('experimentId_1_experimentEpoch_1_type_1_partial');

    // down restores the sparse click and invalid-reason indexes; up replaces them again.
    await partialEventIndexes.down!(context());
    names = (await events.indexes()).map((index) => index.name);
    expect(names).toEqual(expect.arrayContaining(['clickId_1_type_1', 'invalidReason_1_at_-1']));
    expect(names).not.toContain('clickId_1_type_1_partial');
    await partialEventIndexes.up(context());
    names = (await events.indexes()).map((index) => index.name);
    for (const name of partial) expect(names).toContain(name);
  });

  it('makes the per-interest rollup indexes, and down drops them (plan 14)', async () => {
    const stats = db().collection('statsInterestDaily');
    const context = () => ({
      db: db(),
      client: mongoose.connection.getClient(),
      session: mongoose.connection.getClient().startSession(),
    });
    const names = async () =>
      (await stats.indexes().catch(() => [])).map((index) => index.name).sort();
    await interests.up(context());
    await interests.up(context());
    expect(await names()).toEqual(
      [
        '_id_',
        'date_1_adId_1_adUnitId_1_interest_1',
        'advertiserId_1_date_-1',
        'campaignId_1_date_-1',
        'publisherId_1_date_-1',
        'siteId_1_date_-1',
        'adUnitId_1_date_-1',
      ].sort(),
    );
    expect(
      (await stats.indexes()).find((index) => index.name === 'date_1_adId_1_adUnitId_1_interest_1'),
    ).toMatchObject({ unique: true });
    // The model declares the same indexes: start-up index creation has nothing to add.
    expect((await StatsInterestDailyModel.diffIndexes()).toCreate).toEqual([]);
    await interests.down!(context());
    expect(await names()).toEqual(['_id_']);
    await interests.up(context());
  });

  it('re-checks stored native CSS: keeps what passes, removes what no longer does (plan 14 review)', async () => {
    const units = db().collection('adUnits');
    const [kept, removed, plain] = await Promise.all([
      units.insertOne({
        publicId: 'mig-css-1',
        native: { layout: 'in_feed', css: '.adsp-card{padding: 8px}' },
      }),
      units.insertOne({
        publicId: 'mig-css-2',
        native: { layout: 'in_feed', css: '.adsp-card{box-shadow:0 0 0 400px #fff}' },
      }),
      units.insertOne({ publicId: 'mig-css-3', native: { layout: 'in_feed' } }),
    ]);
    const context = {
      db: db(),
      client: mongoose.connection.getClient(),
      session: mongoose.connection.getClient().startSession(),
    };
    await nativeCssRecheck.up(context);
    await nativeCssRecheck.up(context);
    const css = async (id: unknown) =>
      ((await units.findOne({ _id: id as never })) as { native?: { css?: string } } | null)?.native
        ?.css;
    expect(await css(kept.insertedId)).toBe('.adsp-card{padding:8px}');
    expect(await css(removed.insertedId)).toBeUndefined();
    expect(await css(plain.insertedId)).toBeUndefined();
    await units.deleteMany({ _id: { $in: [kept, removed, plain].map((r) => r.insertedId) } });
  });

  it('marks every campaign saved before M15 as an Adspherio campaign (plan 17 S6)', async () => {
    const campaigns = db().collection('campaigns');
    const [old, meta] = await Promise.all([
      campaigns.insertOne({ name: 'mig-social-old', status: 'active' }),
      campaigns.insertOne({ name: 'mig-social-meta', status: 'draft', channel: 'meta' }),
    ]);
    const context = {
      db: db(),
      client: mongoose.connection.getClient(),
      session: mongoose.connection.getClient().startSession(),
    };
    await socialAds.up(context);
    await socialAds.up(context);
    const channel = async (id: unknown) =>
      ((await campaigns.findOne({ _id: id as never })) as { channel?: string } | null)?.channel;
    expect(await channel(old.insertedId)).toBe('adspherio');
    expect(await channel(meta.insertedId)).toBe('meta');
    expect(
      (await CampaignModel.diffIndexes()).toCreate.map((index) => JSON.stringify(index)),
    ).toEqual([]);
    await campaigns.deleteMany({ _id: { $in: [old.insertedId, meta.insertedId] } });
  });

  it('the lock stops a parallel run, and a crashed lock is reported', async () => {
    await db()
      .collection('migrationLocks')
      .insertOne({ _id: 'migrate' as never, lockedAt: new Date(), host: 'other' });
    await expect(createMigrator().up()).rejects.toThrow(MigrationLockedError);
    await db().collection('migrationLocks').deleteMany({});
  });

  it('down rolls back the last migration, and up runs it again', async () => {
    expect(await createMigrator().down(10)).toEqual([
      '20261226-001-auto-ads',
      '20261215-001-social-ads',
      '20261214-001-apps',
      '20261213-002-native-css-recheck',
      '20261213-001-interests',
      '20261212-003-partial-event-indexes',
      '20261212-002-experiments',
      '20261212-001-cap-conversion-value',
      '20261208-001-publisher-seller-ids',
      '20261207-003-seed-geo',
    ]);
    expect(await GeoCountryModel.countDocuments()).toBe(0);
    expect(await createMigrator().up()).toEqual([
      '20261207-003-seed-geo',
      '20261208-001-publisher-seller-ids',
      '20261212-001-cap-conversion-value',
      '20261212-002-experiments',
      '20261212-003-partial-event-indexes',
      '20261213-001-interests',
      '20261213-002-native-css-recheck',
      '20261214-001-apps',
      '20261215-001-social-ads',
      '20261226-001-auto-ads',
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

  it('db:seed:apps adds the demo apps to a demo database from before M13, once, and only locally', async () => {
    // A demo database from before M13: no apps, apps off, emulators blocked.
    const apps = await SiteModel.find({ kind: 'app' }).select('_id').lean();
    await AdUnitModel.deleteMany({ siteId: trusted({ $in: apps.map((app) => app._id) }) });
    await SiteModel.deleteMany({ kind: 'app' });
    const appCampaign = await CampaignModel.findOne({ name: 'Diwali Sale – Apps and websites' });
    await AdModel.deleteMany({ campaignId: appCampaign!._id });
    await CampaignModel.deleteOne({ _id: appCampaign!._id });
    await SettingModel.updateOne({ _id: 'business' }, { $set: { 'values.appsEnabled': false } });
    await SettingModel.updateOne({ _id: 'fraud' }, { $set: { 'values.blockEmulators': true } });
    clearSettingsCache();

    const counts = async () => {
      const names = (await db().listCollections().toArray()).map((item) => item.name).sort();
      return Object.fromEntries(
        await Promise.all(
          names.map(async (name) => [name, await db().collection(name).countDocuments()] as const),
        ),
      );
    };
    const users = async () =>
      UserModel.find().select('+passwordHash +twoFactor').sort({ _id: 1 }).lean();
    const usersBefore = await users();
    const before = await counts();

    await expect(seedDemoApps(new Date(), 'test')).rejects.toThrow(SeedRefusedError);
    await expect(seedDemoApps(new Date(), 'production')).rejects.toThrow('local development only');
    expect(await counts()).toEqual(before);

    const result = await seedDemoApps(new Date(), 'local');
    expect(result).toMatchObject({ added: true, settingsChanged: ['business', 'fraud'] });
    expect(result.apps.map((app) => [app.platform, app.appId, app.bundle])).toEqual([
      ['android', 'demo-android-app', 'com.adspherio.sample'],
      ['ios', 'demo-ios-app', 'com.adspherio.sample'],
    ]);
    const after = await counts();
    const added = Object.fromEntries(
      Object.entries(after)
        .map(([name, count]) => [name, count - (before[name] ?? 0)] as const)
        .filter(([, diff]) => diff !== 0),
    );
    // Two apps with 5 units each, one campaign and its ad, and two settings saves (history and
    // audit): nothing else.
    expect(added).toEqual({
      sites: 2,
      adUnits: 10,
      campaigns: 1,
      ads: 1,
      settingsHistory: 2,
      auditLogs: 2,
    });
    expect(await users()).toEqual(usersBefore);

    const sites = await SiteModel.find({ kind: 'app' }).sort({ publicId: 1 }).lean();
    expect(sites.map((site) => [site.publicId, site.status, site.app?.bundleId])).toEqual([
      ['demo-android-app', 'approved', 'com.adspherio.sample'],
      ['demo-ios-app', 'approved', 'com.adspherio.sample'],
    ]);
    expect(decryptField(sites[0]!.app!.keys[0]!.keyEnc)).toBe(DEMO_APPS.android.key);
    const campaign = await CampaignModel.findOne({ name: 'Diwali Sale – Apps' }).lean();
    expect(campaign).toMatchObject({ status: 'active', placement: { channels: ['app'] } });
    const ad = await AdModel.findOne({ campaignId: campaign!._id }).lean();
    expect(ad?.status).toBe('approved');
    expect(ad?.banners.map((banner) => banner.sizeKey)).toEqual(
      expect.arrayContaining(['320x480', '768x1024']),
    );
    expect((await getSettings('business')).appsEnabled).toBe(true);
    expect((await getSettings('fraud')).blockEmulators).toBe(false);
    expect(await SettingHistoryModel.countDocuments({ note: DEMO_APPS_SEED_NOTE })).toBe(2);

    // A second run does nothing.
    const settingsBefore = await SettingModel.find().sort({ _id: 1 }).lean();
    expect(await seedDemoApps(new Date(), 'local')).toMatchObject({
      added: false,
      settingsChanged: [],
    });
    expect(await counts()).toEqual(after);
    expect(await SettingModel.find().sort({ _id: 1 }).lean()).toEqual(settingsBefore);
    expect(await users()).toEqual(usersBefore);
  }, 60_000);
});
