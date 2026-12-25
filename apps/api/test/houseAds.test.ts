/**
 * House ads: the super admin opens the built-in house advertiser from the admin panel, runs
 * campaigns there, comes back without logging in again; house ads are approved automatically.
 */
import { randomUUID } from 'node:crypto';

import { AccountStatus, AdFormat, AdStatus, CampaignStatus, Role } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdModel } from '@/modules/ads/ad.model';
import { submitAd } from '@/modules/ads/ad.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { SessionModel } from '@/modules/auth/session.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { createCampaign } from '@/modules/campaigns/campaign.service';
import { HOUSE_EMAIL, ensureHouseAccount } from '@/modules/house/house.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { UserModel } from '@/modules/users/user.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import {
  createUser,
  refreshCookieOf,
  resetTestDb,
  sentEmails,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);

async function admin(superAdmin: boolean) {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    isSuperAdmin: superAdmin,
  });
  const tokens = await startSession(user, ctx);
  return { user, token: tokens.accessToken };
}

async function openHouse() {
  const owner = await admin(true);
  const res = await request(app).post('/api/v1/admin/house-ads/open').set(bearer(owner.token));
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return { owner, houseToken: res.body.data.accessToken as string, res };
}

/** A draft banner ad in a submitted campaign of the advertiser. */
async function draftAd(advertiserId: string) {
  const campaign = await createCampaign(
    advertiserId,
    { name: 'Own ad', format: AdFormat.Banner, pricingModel: 'cpm', bidPaise: 100_000 },
    ctx,
  );
  await CampaignModel.updateOne(
    { _id: campaign.id },
    { $set: { status: CampaignStatus.PendingReview } },
  );
  const now = new Date();
  const ad = await AdModel.create({
    campaignId: campaign.id,
    advertiserId,
    name: 'Banner',
    format: AdFormat.Banner,
    banners: [],
    landingUrl: 'https://ghoomorajasthan.example/',
    landingDomain: 'ghoomorajasthan.example',
    altText: 'Rajasthan tours with a car and driver',
    categorySlug: 'travel',
    status: AdStatus.Draft,
    statusHistory: [{ status: AdStatus.Draft, at: now }],
  });
  return { campaignId: campaign.id, adId: ad._id.toString() };
}

describe('house account', () => {
  it('is shown and opened only by the super admin, and created once', async () => {
    const other = await admin(false);
    expect(
      (await request(app).get('/api/v1/admin/house-ads').set(bearer(other.token))).status,
    ).toBe(403);
    expect(
      (await request(app).post('/api/v1/admin/house-ads/open').set(bearer(other.token))).status,
    ).toBe(403);

    const owner = await admin(true);
    const first = await request(app).get('/api/v1/admin/house-ads').set(bearer(owner.token));
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      name: 'Adspherio house ads',
      wallet: { availablePaise: 0 },
      campaigns: { total: 0, running: 0 },
    });
    const again = await request(app).get('/api/v1/admin/house-ads').set(bearer(owner.token));
    expect(again.body.data.advertiserId).toBe(first.body.data.advertiserId);

    const house = await UserModel.findById(first.body.data.advertiserId).lean();
    expect(house).toMatchObject({
      role: Role.Advertiser,
      status: AccountStatus.Active,
      isHouse: true,
    });
    expect(await UserModel.countDocuments({ isHouse: true })).toBe(1);
  });

  it('cannot be logged in to or reset with a password', async () => {
    await ensureHouseAccount();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: HOUSE_EMAIL, password: 'anything at all' });
    expect(login.status).toBe(401);

    const before = sentEmails.length;
    const forgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: HOUSE_EMAIL });
    expect(forgot.status).toBeLessThan(300);
    expect(sentEmails.length).toBe(before);
  });
});

describe('opening the house account and coming back', () => {
  it('gives the super admin a house session, then back to their own login', async () => {
    const { owner, houseToken, res } = await openHouse();
    expect(refreshCookieOf(res.headers['set-cookie'])).toMatch(/^adsp_rt=/);

    const me = await request(app).get('/api/v1/me').set(bearer(houseToken));
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ role: Role.Advertiser, houseAccount: true });
    expect(
      await AuditLogModel.exists({ action: 'house.session_start', actorId: owner.user._id }),
    ).toBeTruthy();

    // The house account uses the normal advertiser screens.
    const campaigns = await request(app)
      .get('/api/v1/advertiser/campaigns')
      .set(bearer(houseToken));
    expect(campaigns.status).toBe(200);

    const back = await request(app).post('/api/v1/auth/back-to-admin').set(bearer(houseToken));
    expect(back.status).toBe(200);
    const adminMe = await request(app)
      .get('/api/v1/me')
      .set(bearer(back.body.data.accessToken as string));
    expect(adminMe.body.data).toMatchObject({ id: owner.user._id.toString(), isSuperAdmin: true });
    expect(adminMe.body.data.houseAccount).toBeUndefined();

    // The house session has ended.
    expect((await request(app).get('/api/v1/me').set(bearer(houseToken))).status).toBe(401);
  });

  it('refuses "back" from an ordinary session, and when the admin login has ended', async () => {
    const advertiser = await createUser();
    const own = await startSession(advertiser, ctx);
    const refused = await request(app)
      .post('/api/v1/auth/back-to-admin')
      .set(bearer(own.accessToken));
    expect(refused.status).toBe(400);

    const { owner, houseToken } = await openHouse();
    await SessionModel.updateMany(
      { userId: owner.user._id },
      { $set: { revokedAt: new Date(), revokedReason: 'logout' } },
    );
    const ended = await request(app).post('/api/v1/auth/back-to-admin').set(bearer(houseToken));
    expect(ended.status).toBe(401);
  });
});

describe('house credit', () => {
  it('adds promotional credit to the house wallet (super admin only)', async () => {
    const other = await admin(false);
    const denied = await request(app)
      .post('/api/v1/admin/house-ads/credit')
      .set(bearer(other.token))
      .send({ amountPaise: 50_000, reason: 'Ghoomo test campaign' });
    expect(denied.status).toBe(403);

    const owner = await admin(true);
    const res = await request(app)
      .post('/api/v1/admin/house-ads/credit')
      .set(bearer(owner.token))
      .send({ amountPaise: 50_000, reason: 'Ghoomo test campaign' });
    expect(res.status).toBe(200);
    expect(res.body.data.wallet).toMatchObject({ availablePaise: 50_000, promoPaise: 50_000 });
    const wallet = await WalletModel.findOne({ advertiserId: res.body.data.advertiserId }).lean();
    expect(wallet?.promoPaise).toBe(50_000);
  });
});

describe('house ads need no review', () => {
  it('approves a house ad at once and leaves other advertisers for review', async () => {
    const houseId = (await ensureHouseAccount()).toString();
    const house = await draftAd(houseId);
    await submitAd(houseId, house.adId, ctx);
    const houseAd = await AdModel.findById(house.adId).lean();
    expect(houseAd?.status).toBe(AdStatus.Approved);
    expect(houseAd?.review?.note).toBe('House ad: approved automatically');
    // Its "ad approved" notice stays in the app: the house account has no mailbox.
    expect(
      await NotificationModel.exists({ userId: houseId, type: 'campaigns.ad_approved' }),
    ).toBeTruthy();
    expect(await EmailLogModel.exists({ to: HOUSE_EMAIL })).toBeNull();

    const advertiser = await createUser();
    const other = await draftAd(advertiser._id.toString());
    await submitAd(advertiser._id.toString(), other.adId, ctx);
    expect((await AdModel.findById(other.adId).lean())?.status).toBe(AdStatus.PendingReview);
  });
});
