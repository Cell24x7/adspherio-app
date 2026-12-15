/** Plan 11 batch 1: notification coverage (NTF-03) and the other hardening pieces. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { AccountStatus, Role } from '@adspherio/shared';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { SessionModel } from '@/modules/auth/session.model';
import { env } from '@/config/env';
import { reencodeImage } from '@/lib/images';
import { closeRedis, getRedis } from '@/lib/redis';
import { setEarningsHold } from '@/modules/fraud/fraudOverview.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { ReportScheduleModel } from '@/modules/reports/reportSchedule.model';
import { ReportViewModel } from '@/modules/reports/reportView.model';
import { NOTIFICATION_TYPES } from '@/modules/notifications/notification.types';
import { counterKeys } from '@/modules/serving/counters';
import { rebuildServingCounters } from '@/modules/serving/rebuild';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { UserModel } from '@/modules/users/user.model';
import { WalletModel } from '@/modules/wallet/wallet.model';
import { adjustWallet } from '@/modules/wallet/wallet.service';

import { isReachable } from './helpers/services';
import { createLiveCampaign } from './helpers/serving';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  await closeRedis();
  await stopTestDb();
});
beforeEach(resetTestDb);

const ctx = {
  actorRole: 'admin' as const,
  actorId: '65a000000000000000000001',
  ip: '127.0.0.1',
  ipHash: 'x',
  userAgent: 'test',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('notification.types.ts') ? [path] : [];
  });
}

describe('NTF-03: every notification type is sent from somewhere', () => {
  const code = sourceFiles(join(import.meta.dirname, '../src'))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');

  it.each(Object.keys(NOTIFICATION_TYPES))('%s', (type) => {
    expect(code).toContain(`'${type}'`);
  });

  it('covers the spec list', () => {
    const required = [
      'account.welcome',
      'security.new_login',
      'publishing.site_verified',
      'money.topup_success',
      'money.low_balance',
      'money.refund_requested',
      'money.refund_approved',
      'money.wallet_adjusted',
      'payouts.earnings_hold',
      'payouts.earnings_released',
      'payouts.paid',
      'admin.payouts_ready',
      // Instagram, Facebook and Google ads (plan 17 S4, S7, S8, S9).
      'campaigns.social_review_rejected',
      'campaigns.social_paused',
      'admin.social_connection_problem',
    ];
    for (const type of required) expect(Object.keys(NOTIFICATION_TYPES)).toContain(type);
  });
});

describe('new notifications', () => {
  it('tells the advertiser about an admin wallet adjustment', async () => {
    const advertiser = await createUser({ role: Role.Advertiser });
    await adjustWallet(
      advertiser._id.toString(),
      {
        kind: 'goodwill',
        direction: 'credit',
        bucket: 'promo',
        amountPaise: 50_000,
        reason: 'Sorry for the outage',
      },
      ctx,
    );
    const note = await NotificationModel.findOne({
      userId: advertiser._id,
      type: 'money.wallet_adjusted',
    }).lean();
    expect(note?.title).toBe('₹500.00 added to your wallet');
    expect(note?.body).toBe('Sorry for the outage');
  });

  it('tells the publisher when earnings go on hold and come off it', async () => {
    const publisher = await createUser({ role: Role.Publisher });
    await PublisherProfileModel.create({
      userId: publisher._id,
      publisherType: 'individual',
      displayName: 'Asha Rao',
      phone: '+919876543211',
      address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    });
    await setEarningsHold(publisher._id.toString(), true, 'Traffic review', ctx);
    await setEarningsHold(publisher._id.toString(), false, undefined, ctx);
    const types = (
      await NotificationModel.find({ userId: publisher._id }).sort({ createdAt: 1 }).lean()
    ).map((n) => n.type);
    expect(types).toEqual(['payouts.earnings_hold', 'payouts.earnings_released']);
  });
});

describe('SEC-07: images are re-encoded', () => {
  it('drops EXIF and anything after the image data, keeping the size', async () => {
    const photo = await sharp({
      create: { width: 300, height: 250, channels: 3, background: '#ff8800' },
    })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret camera', Artist: 'someone' } })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const sneaky = Buffer.concat([photo, Buffer.from('<script>alert(1)</script>')]);
    const clean = await reencodeImage(sneaky, 'image/jpeg');
    const meta = await sharp(clean).metadata();
    expect(meta.exif).toBeUndefined();
    expect([meta.width, meta.height, meta.format]).toEqual([300, 250, 'jpeg']);
    expect(clean.includes('<script>')).toBe(false);
  });

  it('keeps PNG, GIF and WebP in their own format', async () => {
    const base = sharp({ create: { width: 20, height: 10, channels: 4, background: '#2251cc80' } });
    for (const [format, mime] of [
      ['png', 'image/png'],
      ['gif', 'image/gif'],
      ['webp', 'image/webp'],
    ] as const) {
      const input = await base.clone().toFormat(format).toBuffer();
      const meta = await sharp(await reencodeImage(input, mime)).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([format, 20, 10]);
    }
  });

  it('fails on a file that is not an image', async () => {
    await expect(reencodeImage(Buffer.from('not an image'), 'image/png')).rejects.toThrow();
  });
});

describe('SEC-02: an admin removes a closed account’s personal data', () => {
  const app = testApp();
  const sessionCtx = { ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };

  async function adminToken(isSuperAdmin: boolean) {
    const user = await createUser({
      email: isSuperAdmin ? 'root@example.com' : 'admin@example.com',
      role: Role.Admin,
      isSuperAdmin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
    });
    return (await startSession(user, { ...sessionCtx, actorRole: 'admin' })).accessToken;
  }
  async function closedAdvertiser() {
    const user = await createUser({
      email: 'riya@example.com',
      name: 'Riya Sharma',
      role: Role.Advertiser,
      status: AccountStatus.Suspended,
    });
    await AdvertiserProfileModel.create({
      userId: user._id,
      businessName: 'Riya Foods Pvt Ltd',
      contactPerson: 'Riya Sharma',
      phone: '+919812345678',
      address: { line1: '2 Park St', city: 'Kolkata', stateCode: 'WB', pincode: '700016' },
      website: 'https://riyafoods.example',
    });
    await NotificationModel.create({
      userId: user._id,
      type: 'account.suspended',
      title: 'Suspended',
      body: 'x',
      level: 'warning',
    });
    await startSession(user, { ...sessionCtx, actorRole: 'advertiser' });
    return user;
  }
  const path = (id: unknown) => `/api/v1/admin/users/${String(id)}/anonymise`;
  const body = { reason: 'Deletion request by email', confirm: 'ANONYMISE' };

  it('is for super admins only and needs the confirm word', async () => {
    const user = await closedAdvertiser();
    const plain = await adminToken(false);
    const forbidden = await request(app)
      .post(path(user._id))
      .set('Authorization', `Bearer ${plain}`)
      .send(body);
    expect(forbidden.status).toBe(403);
    const root = await adminToken(true);
    const noWord = await request(app)
      .post(path(user._id))
      .set('Authorization', `Bearer ${root}`)
      .send({ ...body, confirm: 'yes' });
    expect(noWord.status).toBe(400);
  });

  it('wipes the person but keeps the tax identity, and cannot be repeated', async () => {
    const user = await closedAdvertiser();
    const root = await adminToken(true);
    // Their scheduled reports and saved views go; their address leaves other schedules (RPX-04).
    const query = { from: '2026-12-01', to: '2026-12-01', groupBy: 'date' };
    await ReportScheduleModel.create({
      userId: user._id,
      name: 'Mine',
      query,
      frequency: 'daily',
      format: 'pdf',
      recipients: [{ email: user.email, confirmedAt: new Date() }],
    });
    await ReportViewModel.create({ userId: user._id, name: 'Mine', query });
    const colleague = await createUser({ role: Role.Advertiser });
    const shared = await ReportScheduleModel.create({
      userId: colleague._id,
      name: 'Team',
      query,
      frequency: 'weekly',
      format: 'csv',
      recipients: [
        { email: colleague.email, confirmedAt: new Date() },
        { email: user.email, confirmedAt: new Date() },
      ],
    });
    const res = await request(app)
      .post(path(user._id))
      .set('Authorization', `Bearer ${root}`)
      .send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ deletedNotifications: 1 });

    const after = await UserModel.findById(user._id).lean();
    expect(after).toMatchObject({ name: 'Deleted user', status: 'suspended' });
    expect(after?.email).toBe(`deleted-${user._id.toString()}@anonymised.invalid`);
    expect(after?.phone).toBeUndefined();
    expect(after?.anonymisedAt).toBeInstanceOf(Date);
    const profile = await AdvertiserProfileModel.findOne({ userId: user._id }).lean();
    expect(profile).toMatchObject({
      businessName: 'Riya Foods Pvt Ltd',
      contactPerson: 'Deleted user',
    });
    expect(profile?.website).toBeUndefined();
    expect(await SessionModel.countDocuments({ userId: user._id, revokedAt: null })).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'user.anonymise' })).toBe(1);
    expect(await ReportScheduleModel.countDocuments({ userId: user._id })).toBe(0);
    expect(await ReportViewModel.countDocuments({ userId: user._id })).toBe(0);
    const left = await ReportScheduleModel.findById(shared._id).lean();
    expect(left?.recipients.map((recipient) => recipient.email)).toEqual([colleague.email]);

    const again = await request(app)
      .post(path(user._id))
      .set('Authorization', `Bearer ${root}`)
      .send(body);
    expect(again.status).toBe(409);
    const reactivate = await request(app)
      .post(`/api/v1/admin/users/${user._id.toString()}/reactivate`)
      .set('Authorization', `Bearer ${root}`);
    expect(reactivate.status).toBe(400);
  });

  it('refuses while the account is active or money is still owed', async () => {
    const root = await adminToken(true);
    const active = await createUser({ email: 'a@example.com', role: Role.Advertiser });
    const res = await request(app)
      .post(path(active._id))
      .set('Authorization', `Bearer ${root}`)
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Suspend the account first');

    const user = await closedAdvertiser();
    await WalletModel.create({
      advertiserId: user._id,
      paidPaise: 10_000,
      promoPaise: 0,
      heldPaise: 0,
    });
    const owed = await request(app)
      .post(path(user._id))
      .set('Authorization', `Bearer ${root}`)
      .send(body);
    expect(owed.status).toBe(400);
    expect(owed.body.error.message).toMatch(/Refund the paid balance/);
  });
});

describe.skipIf(!redisUp)('serving:rebuild puts the Redis counters back from MongoDB', () => {
  it('overwrites lost or stale counters with the billed spend and the wallet', async () => {
    const { advertiser, campaign } = await createLiveCampaign({ walletPaise: 5_000_00 });
    await CampaignModel.updateOne({ _id: campaign._id }, { $set: { spentPaise: 1_234 } });
    const redis = getRedis();
    const id = campaign._id.toString();
    const walletKey = counterKeys.wallet(advertiser._id.toString());
    await redis.set(walletKey, 1); // stale
    await redis.del(counterKeys.total(id)); // lost

    const result = await rebuildServingCounters();
    expect(result.campaigns).toBeGreaterThanOrEqual(1);
    expect(Number(await redis.get(counterKeys.total(id)))).toBe(1_234 * 10_000);
    expect(Number(await redis.get(walletKey))).toBe(5_000_00 * 10_000);
    expect(Number(await redis.get(counterKeys.day(id, new Date())))).toBe(0);
  });
});

describe('API_ROLE: one process can serve only the app or only the ads', () => {
  it('ads: the ad server and health, no app API or webhooks', async () => {
    const app = testApp({ role: 'ads' });
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/api/v1/me')).status).toBe(404);
    expect((await request(app).post('/api/v1/payments/webhooks/razorpay')).status).toBe(404);
    expect((await request(app).post('/ad/v1/events').send({})).status).toBe(204);
  });

  it('app: the app API, no ad server', async () => {
    const app = testApp({ role: 'app' });
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
    expect((await request(app).post('/ad/v1/events').send({})).status).toBe(404);
  });
});
