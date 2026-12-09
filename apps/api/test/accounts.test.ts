import { AccountStatus, CampaignStatus, Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { decryptField } from '@/lib/crypto';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdminNoteModel } from '@/modules/admin/adminNote.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { UserModel } from '@/modules/users/user.model';

import {
  TEST_PASSWORD,
  createUser,
  lastEmail,
  loginAs,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
  tokenFrom,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

/** Code for a time offset in 30-second steps (0 = now). */
function codeFor(secret: string, stepOffset = 0): string {
  const totp = new TOTP({
    secret: Secret.fromBase32(secret),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  });
  return totp.generate({ timestamp: Date.now() + stepOffset * 30_000 });
}

/** Logs an admin in through both steps (password + code). */
async function loginAdmin(email: string, secret = SECRET, stepOffset = 0): Promise<string> {
  const first = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: TEST_PASSWORD });
  expect(first.body.data.step).toBe('two_factor');
  const second = await request(app)
    .post('/api/v1/auth/login/2fa')
    .send({ challengeToken: first.body.data.challengeToken, code: codeFor(secret, stepOffset) });
  expect(second.status).toBe(200);
  return second.body.data.accessToken as string;
}

const advertiserProfile = {
  businessName: 'Shree Fashion House',
  contactPerson: 'Riya Sharma',
  phone: '9876543210',
  address: { line1: '42 MG Road', city: 'Mumbai', stateCode: 'mh', pincode: '400001' },
  website: 'https://shreefashion.example',
  industry: 'fashion',
};

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);

describe('two-factor login (AUTH-04)', () => {
  it('setup → confirm → login needs a code; codes cannot be reused; backup codes work once', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    const setup = await request(app).post('/api/v1/me/2fa/setup').set(bearer(accessToken));
    expect(setup.status).toBe(200);
    expect(setup.body.data.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(setup.body.data.otpauthUrl).toMatch(/^otpauth:\/\/totp\/Adspherio:adv%40example.com\?/);
    const secret = setup.body.data.secret as string;
    const stored = await UserModel.findById(user._id).select('+twoFactor').lean();
    expect(stored?.twoFactor?.secretEnc).not.toContain(secret);
    expect(decryptField(stored!.twoFactor.secretEnc!)).toBe(secret);

    expect(
      (
        await request(app)
          .post('/api/v1/me/2fa/confirm')
          .set(bearer(accessToken))
          .send({ code: '000000' })
      ).status,
    ).toBe(400);
    // Kept: the same code is tried again below. Generating it again could land in the next
    // 30-second step and then it would (rightly) be accepted.
    const confirmCode = codeFor(secret);
    const confirm = await request(app)
      .post('/api/v1/me/2fa/confirm')
      .set(bearer(accessToken))
      .send({ code: confirmCode });
    expect(confirm.status).toBe(200);
    const backupCodes = confirm.body.data.backupCodes as string[];
    expect(backupCodes).toHaveLength(10);
    expect(backupCodes[0]).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(await NotificationModel.countDocuments({ type: 'security.two_factor_enabled' })).toBe(1);

    // Login now needs the second step; the code just used to confirm is refused (same step).
    const first = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'adv@example.com', password: TEST_PASSWORD });
    expect(first.body.data).toEqual({ step: 'two_factor', challengeToken: expect.any(String) });
    expect(first.headers['set-cookie']).toBeUndefined();
    const reused = await request(app)
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: first.body.data.challengeToken, code: confirmCode });
    expect(reused.status).toBe(400);
    const next = await request(app)
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: first.body.data.challengeToken, code: codeFor(secret, 1) });
    expect(next.status).toBe(200);
    expect(next.body.data.user.twoFactorEnabled).toBe(true);

    const backup = backupCodes[0]!.toLowerCase();
    const viaBackup = await request(app)
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: first.body.data.challengeToken, backupCode: backup });
    expect(viaBackup.status).toBe(200);
    const again = await request(app)
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: first.body.data.challengeToken, backupCode: backup });
    expect(again.status).toBe(400);
  });

  it('rejects a forged challenge token', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login/2fa')
      .send({ challengeToken: 'x'.repeat(40), code: '123456' });
    expect(res.status).toBe(401);
  });

  it('turning off needs password + code, and admins cannot turn it off', async () => {
    await createUser({ email: 'adv@example.com', twoFactorSecret: SECRET });
    const token = await loginAdmin('adv@example.com');
    const wrong = await request(app)
      .post('/api/v1/me/2fa/disable')
      .set(bearer(token))
      .send({ password: 'nope', code: codeFor(SECRET, 1) });
    expect(wrong.status).toBe(400);
    const off = await request(app)
      .post('/api/v1/me/2fa/disable')
      .set(bearer(token))
      .send({ password: TEST_PASSWORD, code: codeFor(SECRET, 1) });
    expect(off.status).toBe(204);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: 'adv@example.com', password: TEST_PASSWORD })
      ).body.data.step,
    ).toBe('done');

    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const adminToken = await loginAdmin('admin@example.com');
    const adminOff = await request(app)
      .post('/api/v1/me/2fa/disable')
      .set(bearer(adminToken))
      .send({ password: TEST_PASSWORD, code: codeFor(SECRET, 1) });
    expect(adminOff.status).toBe(403);
  });

  it('an admin without 2FA can set it up, then reach the admin API', async () => {
    await createUser({ email: 'admin@example.com', role: Role.Admin });
    const { accessToken } = await loginAs(app, 'admin@example.com');
    expect(
      (await request(app).get('/api/v1/admin/users?role=advertiser').set(bearer(accessToken))).body
        .error.code,
    ).toBe('TWO_FACTOR_SETUP_REQUIRED');
    const setup = await request(app).post('/api/v1/me/2fa/setup').set(bearer(accessToken));
    await request(app)
      .post('/api/v1/me/2fa/confirm')
      .set(bearer(accessToken))
      .send({ code: codeFor(setup.body.data.secret) });
    expect(
      (await request(app).get('/api/v1/admin/users?role=advertiser').set(bearer(accessToken)))
        .status,
    ).toBe(200);
  });
});

describe('profiles and approval (ACC-01..03, ADM-02)', () => {
  it('advertiser: profile → submit → admin approves → active, with emails and notifications', async () => {
    const adv = await createUser({
      email: 'adv@example.com',
      status: AccountStatus.PendingProfile,
    });
    const admin = await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: SECRET,
    });
    const { accessToken } = await loginAs(app, 'adv@example.com');

    expect(
      (await request(app).get('/api/v1/advertiser/profile').set(bearer(accessToken))).body.data,
    ).toBeNull();
    expect(
      (await request(app).post('/api/v1/advertiser/profile/submit').set(bearer(accessToken)))
        .status,
    ).toBe(400);
    const badGstin = await request(app)
      .put('/api/v1/advertiser/profile')
      .set(bearer(accessToken))
      .send({ ...advertiserProfile, gstin: '07AAACR5055K1Z7' });
    expect(badGstin.status).toBe(400);
    const saved = await request(app)
      .put('/api/v1/advertiser/profile')
      .set(bearer(accessToken))
      .send(advertiserProfile);
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      businessName: 'Shree Fashion House',
      phone: '+919876543210',
      address: { stateCode: 'MH' },
    });
    expect(
      (await request(app).post('/api/v1/advertiser/profile/submit').set(bearer(accessToken)))
        .status,
    ).toBe(204);
    expect((await UserModel.findById(adv._id).lean())?.status).toBe('pending_approval');
    expect(
      await NotificationModel.countDocuments({ userId: admin._id, type: 'admin.approval_needed' }),
    ).toBe(1);
    expect(
      (await request(app).post('/api/v1/advertiser/profile/submit').set(bearer(accessToken)))
        .status,
    ).toBe(400);

    const adminToken = await loginAdmin('admin@example.com');
    const list = await request(app)
      .get('/api/v1/admin/users?role=advertiser&status=pending_approval&q=shree')
      .set(bearer(adminToken));
    expect(list.body.data).toEqual([
      expect.objectContaining({ email: 'adv@example.com', organisation: 'Shree Fashion House' }),
    ]);
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${adv._id.toString()}/approve`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(204);
    expect((await UserModel.findById(adv._id).lean())?.status).toBe('active');
    expect((await lastEmail('adv@example.com', 'notification'))?.subject).toBe(
      'Your account is approved',
    );
    expect(await AuditLogModel.countDocuments({ action: 'user.approve', targetId: adv._id })).toBe(
      1,
    );
  });

  it('publisher: rejected with a reason, edits and resubmits', async () => {
    const pub = await createUser({
      email: 'pub@example.com',
      role: Role.Publisher,
      status: AccountStatus.PendingProfile,
    });
    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const { accessToken } = await loginAs(app, 'pub@example.com');
    const profile = {
      publisherType: 'individual',
      displayName: 'Arjun Nair',
      phone: '9876543211',
      address: { line1: '1 Park St', city: 'Kolkata', stateCode: 'WB', pincode: '700016' },
    };
    await request(app).put('/api/v1/publisher/profile').set(bearer(accessToken)).send(profile);
    await request(app).post('/api/v1/publisher/profile/submit').set(bearer(accessToken));

    const adminToken = await loginAdmin('admin@example.com');
    const reject = await request(app)
      .post(`/api/v1/admin/users/${pub._id.toString()}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'incomplete_details', note: 'Add the full address' });
    expect(reject.status).toBe(204);
    const me = await request(app).get('/api/v1/me').set(bearer(accessToken));
    expect(me.body.data).toMatchObject({
      status: 'rejected',
      rejection: { reason: 'incomplete_details', note: 'Add the full address' },
    });
    expect((await lastEmail('pub@example.com', 'notification'))?.props).toMatchObject({
      title: 'Your account needs changes',
    });

    await request(app)
      .put('/api/v1/publisher/profile')
      .set(bearer(accessToken))
      .send({ ...profile, address: { ...profile.address, line2: 'Flat 4B' } });
    expect(
      (await request(app).post('/api/v1/publisher/profile/submit').set(bearer(accessToken))).status,
    ).toBe(204);
    expect((await UserModel.findById(pub._id).lean())?.status).toBe('pending_approval');
    expect(await AuditLogModel.countDocuments({ action: 'user.resubmit' })).toBe(1);
  });

  it('suspension pauses running campaigns and reactivation restores them', async () => {
    const adv = await createUser({ email: 'adv@example.com' });
    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const base = {
      advertiserId: adv._id,
      format: 'banner' as const,
      pricingModel: 'cpm' as const,
      bidPaise: 1500,
      totalBudgetPaise: 100000,
      dailyBudgetPaise: 20000,
      schedule: { startAt: new Date() },
    };
    const running = await CampaignModel.create({
      ...base,
      name: 'Running',
      status: CampaignStatus.Active,
    });
    const draft = await CampaignModel.create({
      ...base,
      name: 'Draft',
      status: CampaignStatus.Draft,
    });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    const adminToken = await loginAdmin('admin@example.com');

    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${adv._id.toString()}/suspend`)
          .set(bearer(adminToken))
          .send({ reason: 'Chargeback investigation' })
      ).status,
    ).toBe(204);
    expect((await CampaignModel.findById(running._id).lean())?.status).toBe('paused_by_admin');
    expect((await CampaignModel.findById(draft._id).lean())?.status).toBe('draft');
    expect((await request(app).get('/api/v1/me').set(bearer(accessToken))).status).toBe(401);
    const relogin = await loginAs(app, 'adv@example.com');
    expect(
      (await request(app).get('/api/v1/me').set(bearer(relogin.accessToken))).body.data.status,
    ).toBe('suspended');

    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${adv._id.toString()}/reactivate`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(204);
    expect((await CampaignModel.findById(running._id).lean())?.status).toBe('active');
    expect((await UserModel.findById(adv._id).lean())?.status).toBe('active');
  });

  it('publisher suspension holds earnings until reactivation', async () => {
    const pub = await createUser({ email: 'pub@example.com', role: Role.Publisher });
    await PublisherProfileModel.create({
      userId: pub._id,
      publisherType: 'business',
      displayName: 'Pub',
      phone: '+919876543211',
      address: { line1: 'x road', city: 'Pune', stateCode: 'MH', pincode: '411001' },
    });
    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const adminToken = await loginAdmin('admin@example.com');
    await request(app)
      .post(`/api/v1/admin/users/${pub._id.toString()}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'Invalid traffic review' });
    expect(
      (await PublisherProfileModel.findOne({ userId: pub._id }).lean())?.earningsHold?.reason,
    ).toBe('account_suspended');
    await request(app)
      .post(`/api/v1/admin/users/${pub._id.toString()}/reactivate`)
      .set(bearer(adminToken));
    expect(
      (await PublisherProfileModel.findOne({ userId: pub._id }).lean())?.earningsHold,
    ).toBeUndefined();
  });

  it('user detail, notes, CSV export, resend verification and 2FA reset', async () => {
    const adv = await createUser({
      email: 'adv@example.com',
      twoFactorSecret: SECRET,
      name: '=HYPERLINK("x")',
    });
    const unverified = await createUser({ email: 'new@example.com' });
    await UserModel.updateOne({ _id: unverified._id }, { $unset: { emailVerifiedAt: 1 } });
    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const adminToken = await loginAdmin('admin@example.com');
    const id = adv._id.toString();

    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${id}/notes`)
          .set(bearer(adminToken))
          .send({ text: 'Called about invoices' })
      ).status,
    ).toBe(201);
    const detail = await request(app).get(`/api/v1/admin/users/${id}`).set(bearer(adminToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.notes[0]).toMatchObject({
      text: 'Called about invoices',
      author: { email: 'admin@example.com' },
    });
    expect(detail.body.data.advertiser).toMatchObject({
      profile: null,
      wallet: null,
      campaigns: [],
    });
    expect(await AdminNoteModel.countDocuments()).toBe(1);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/users/${new mongoose.Types.ObjectId().toString()}`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(404);

    const csv = await request(app)
      .get('/api/v1/admin/users/export?role=advertiser')
      .set(bearer(adminToken));
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('"\'=HYPERLINK(""x"")"');
    expect(csv.text.split('\r\n').filter(Boolean)).toHaveLength(3);

    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${unverified._id.toString()}/resend-verification`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(204);
    expect(await lastEmail('new@example.com', 'verify_email')).toBeDefined();

    expect(
      (await request(app).post(`/api/v1/admin/users/${id}/reset-2fa`).set(bearer(adminToken)))
        .status,
    ).toBe(204);
    expect(
      (await UserModel.findById(adv._id).select('+twoFactor').lean())?.twoFactor?.enabled,
    ).toBe(false);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: 'adv@example.com', password: TEST_PASSWORD })
      ).body.data.step,
    ).toBe('done');
  });

  it('customers cannot use admin endpoints; admins cannot act on themselves', async () => {
    const adv = await createUser({ email: 'adv@example.com' });
    const admin = await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: SECRET,
    });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    expect(
      (await request(app).get('/api/v1/admin/users?role=advertiser').set(bearer(accessToken)))
        .status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${adv._id.toString()}/approve`)
          .set(bearer(accessToken))
      ).status,
    ).toBe(403);
    const adminToken = await loginAdmin('admin@example.com');
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/users/${admin._id.toString()}/suspend`)
          .set(bearer(adminToken))
          .send({ reason: 'Testing myself' })
      ).status,
    ).toBe(403);
  });
});

describe('admin team (AUTH-06)', () => {
  it('super admin invites; the invitee sets a password and must set up 2FA', async () => {
    await createUser({
      email: 'root@example.com',
      role: Role.Admin,
      isSuperAdmin: true,
      twoFactorSecret: SECRET,
      name: 'Lalit',
    });
    await createUser({ email: 'admin@example.com', role: Role.Admin, twoFactorSecret: SECRET });
    const rootToken = await loginAdmin('root@example.com');
    const adminToken = await loginAdmin('admin@example.com', SECRET, 1);

    const body = { email: 'kabir@example.com', name: 'Kabir Mehta' };
    expect(
      (await request(app).post('/api/v1/admin/team/invite').set(bearer(adminToken)).send(body))
        .status,
    ).toBe(403);
    const invite = await request(app)
      .post('/api/v1/admin/team/invite')
      .set(bearer(rootToken))
      .send(body);
    expect(invite.status).toBe(201);
    expect(
      (await request(app).post('/api/v1/admin/team/invite').set(bearer(rootToken)).send(body))
        .status,
    ).toBe(409);
    const email = await lastEmail('kabir@example.com', 'admin_invite');
    expect(email?.subject).toBe('Lalit invited you to the Adspherio admin team');

    // Not usable before accepting.
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: 'kabir@example.com', password: TEST_PASSWORD })
      ).status,
    ).toBe(401);
    const accept = await request(app)
      .post('/api/v1/auth/accept-invite')
      .send({
        token: tokenFrom(email?.props.acceptUrl),
        name: 'Kabir M',
        password: 'Kabir pass 77',
      });
    expect(accept.status).toBe(200);
    const { accessToken } = await loginAs(app, 'kabir@example.com', 'Kabir pass 77');
    const me = await request(app).get('/api/v1/me').set(bearer(accessToken));
    expect(me.body.data).toMatchObject({
      role: 'admin',
      status: 'active',
      twoFactorSetupRequired: true,
      name: 'Kabir M',
    });

    // Disable and enable (super admin only; never the super admin).
    const kabirId = invite.body.data.id as string;
    expect(
      (await request(app).post(`/api/v1/admin/team/${kabirId}/disable`).set(bearer(rootToken)))
        .status,
    ).toBe(204);
    expect((await request(app).get('/api/v1/me').set(bearer(accessToken))).status).toBe(401);
    expect(
      (await request(app).post(`/api/v1/admin/team/${kabirId}/enable`).set(bearer(rootToken)))
        .status,
    ).toBe(204);
    const root = await UserModel.findOne({ email: 'root@example.com' }).lean();
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/team/${root!._id.toString()}/disable`)
          .set(bearer(rootToken))
      ).status,
    ).toBe(403);
  });
});

describe('audit log (ADM-08)', () => {
  it('lists entries with filters and shows who did it', async () => {
    const adv = await createUser({
      email: 'adv@example.com',
      status: AccountStatus.PendingApproval,
    });
    await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: SECRET,
      name: 'Asha Admin',
    });
    const adminToken = await loginAdmin('admin@example.com');
    await request(app)
      .post(`/api/v1/admin/users/${adv._id.toString()}/approve`)
      .set(bearer(adminToken));
    const res = await request(app)
      .get(`/api/v1/admin/audit-logs?action=user.&targetId=${adv._id.toString()}`)
      .set(bearer(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      action: 'user.approve',
      actor: { name: 'Asha Admin' },
      changes: { before: { status: 'pending_approval' }, after: { status: 'active' } },
    });
    expect(res.body.meta.total).toBe(1);
  });
});
