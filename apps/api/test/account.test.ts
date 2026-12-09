import { AccountStatus, Role } from '@adspherio/shared';
import { Router } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { assertOwner, authorize } from '@/middleware/auth';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { notify } from '@/modules/notifications/notification.service';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { UserModel } from '@/modules/users/user.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import {
  createUser,
  lastEmail,
  loginAs,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
  tokenFrom,
  TEST_PASSWORD,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

/** Test-only routes, one per role, to prove the role matrix (AUTH-05). */
const app = testApp({
  configure: (express) => {
    const router = Router();
    const reply = (name: string) => (_req: unknown, res: { json: (body: unknown) => void }) =>
      res.json({ ok: name });
    router.get('/advertiser', authorize({ roles: [Role.Advertiser] }), reply('advertiser'));
    router.get('/publisher', authorize({ roles: [Role.Publisher] }), reply('publisher'));
    router.get('/admin', authorize({ roles: [Role.Admin] }), reply('admin'));
    router.get('/super', authorize({ roles: [Role.Admin], superAdmin: true }), reply('super'));
    express.use('/test', router);
  },
});

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('role matrix (AUTH-05)', () => {
  it('each role reaches only its own endpoints', async () => {
    await createUser({ email: 'adv@example.com', role: Role.Advertiser });
    await createUser({ email: 'pub@example.com', role: Role.Publisher });
    await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: TOTP_SECRET,
    });
    // Admins with 2FA log in through the 2FA step (batch 2); here a session is made directly.
    const { startSession } = await import('@/modules/auth/auth.service');
    const adminUser = await UserModel.findOne({ email: 'admin@example.com' });
    const adminTokens = await startSession(adminUser!, {
      actorRole: 'system',
      ip: '127.0.0.1',
      ipHash: 'x',
      userAgent: 'test',
    });
    const tokens = {
      advertiser: (await loginAs(app, 'adv@example.com')).accessToken,
      publisher: (await loginAs(app, 'pub@example.com')).accessToken,
      admin: adminTokens.accessToken,
    };
    const expected: Record<string, Record<string, number>> = {
      advertiser: { advertiser: 200, publisher: 403, admin: 403 },
      publisher: { advertiser: 403, publisher: 200, admin: 403 },
      admin: { advertiser: 403, publisher: 403, admin: 200 },
    };
    for (const [who, token] of Object.entries(tokens)) {
      for (const [route, status] of Object.entries(expected[who]!)) {
        const res = await request(app).get(`/test/${route}`).set(bearer(token));
        expect(res.status, `${who} → /test/${route}`).toBe(status);
      }
    }
    expect((await request(app).get('/test/super').set(bearer(tokens.admin))).status).toBe(403);
    expect((await request(app).get('/test/advertiser')).status).toBe(401);
  });

  it('accounts that are not active get ACCOUNT_NOT_ACTIVE', async () => {
    await createUser({ email: 'pending@example.com', status: AccountStatus.PendingApproval });
    const { accessToken } = await loginAs(app, 'pending@example.com');
    const res = await request(app).get('/test/advertiser').set(bearer(accessToken));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
  });

  it('a suspension takes effect on the next request', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    expect((await request(app).get('/test/advertiser').set(bearer(accessToken))).status).toBe(200);
    await UserModel.updateOne({ _id: user._id }, { $set: { status: 'suspended' } });
    expect(
      (await request(app).get('/test/advertiser').set(bearer(accessToken))).body.error.code,
    ).toBe('ACCOUNT_NOT_ACTIVE');
  });

  it('assertOwner hides other users’ records as not found', () => {
    expect(() =>
      assertOwner('aaaaaaaaaaaaaaaaaaaaaaaa', { userId: 'aaaaaaaaaaaaaaaaaaaaaaaa' }),
    ).not.toThrow();
    expect(() =>
      assertOwner('aaaaaaaaaaaaaaaaaaaaaaaa', { userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }),
    ).toThrow('Not found');
    expect(() => assertOwner(undefined, { userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' })).toThrow(
      'Not found',
    );
  });
});

describe('account settings (AUTH-07)', () => {
  it('edits name and phone, and audits the change', async () => {
    await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    const res = await request(app)
      .patch('/api/v1/me')
      .set(bearer(accessToken))
      .send({ name: 'Riya S', phone: '+91 91234 56789' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Riya S', phone: '+919123456789' });
    expect((await request(app).patch('/api/v1/me').set(bearer(accessToken)).send({})).status).toBe(
      400,
    );
    expect(
      (await request(app).patch('/api/v1/me').set(bearer(accessToken)).send({ role: 'admin' }))
        .status,
    ).toBe(400);
    const log = await AuditLogModel.findOne({ action: 'user.update_profile' }).lean();
    expect(log?.changes?.after).toMatchObject({ name: 'Riya S' });
  });

  it('changes the email only after the new address confirms, and tells the old address', async () => {
    await createUser({ email: 'old@example.com' });
    await createUser({ email: 'taken@example.com' });
    const { accessToken } = await loginAs(app, 'old@example.com');
    const wrongPassword = await request(app)
      .post('/api/v1/me/email')
      .set(bearer(accessToken))
      .send({ newEmail: 'new@example.com', password: 'nope' });
    expect(wrongPassword.status).toBe(400);
    const taken = await request(app)
      .post('/api/v1/me/email')
      .set(bearer(accessToken))
      .send({ newEmail: 'taken@example.com', password: TEST_PASSWORD });
    expect(taken.status).toBe(409);
    const res = await request(app)
      .post('/api/v1/me/email')
      .set(bearer(accessToken))
      .send({ newEmail: 'new@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(202);
    expect((await request(app).get('/api/v1/me').set(bearer(accessToken))).body.data).toMatchObject(
      { email: 'old@example.com', pendingEmail: 'new@example.com' },
    );

    const token = tokenFrom((await lastEmail('new@example.com', 'email_change'))?.props.confirmUrl);
    const confirm = await request(app).post('/api/v1/auth/confirm-email-change').send({ token });
    expect(confirm.status).toBe(200);
    expect((await request(app).get('/api/v1/me').set(bearer(accessToken))).body.data).toMatchObject(
      { email: 'new@example.com', pendingEmail: null },
    );
    const oldMail = await lastEmail('old@example.com', 'notification');
    expect(oldMail?.subject).toMatch(/login email was changed/);
    await loginAs(app, 'new@example.com');
  });

  it('lists sessions and logs out one device', async () => {
    await createUser({ email: 'adv@example.com' });
    const phone = await loginAs(app, 'adv@example.com');
    const laptop = await loginAs(app, 'adv@example.com');
    const list = await request(app).get('/api/v1/me/sessions').set(bearer(laptop.accessToken));
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data.filter((item: { current: boolean }) => item.current)).toHaveLength(1);
    const other = list.body.data.find((item: { current: boolean }) => !item.current);
    expect(
      (await request(app).delete(`/api/v1/me/sessions/${other.id}`).set(bearer(laptop.accessToken)))
        .status,
    ).toBe(204);
    expect((await request(app).get('/api/v1/me').set(bearer(phone.accessToken))).status).toBe(401);
    expect((await request(app).get('/api/v1/me').set(bearer(laptop.accessToken))).status).toBe(200);
    // Another user's session id is "not found".
    const stranger = await createUser({ email: 'x@example.com' });
    const strangerLogin = await loginAs(app, stranger.email);
    expect(
      (
        await request(app)
          .delete(`/api/v1/me/sessions/${list.body.data[0].id}`)
          .set(bearer(strangerLogin.accessToken))
      ).status,
    ).toBe(404);
  });
});

describe('notifications (NTF-01, NTF-02)', () => {
  it('lists, counts and marks notifications as read', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    await notify(user._id, 'account.approved', { role: 'advertiser' });
    await notify(user._id, 'security.password_changed', { time: 'now' });
    expect(
      (await request(app).get('/api/v1/notifications/unread-count').set(bearer(accessToken))).body
        .data.unread,
    ).toBe(2);
    const list = await request(app).get('/api/v1/notifications?limit=1').set(bearer(accessToken));
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta).toMatchObject({ total: 2, totalPages: 2 });
    expect(
      (
        await request(app)
          .post(`/api/v1/notifications/${list.body.data[0].id}/read`)
          .set(bearer(accessToken))
      ).status,
    ).toBe(204);
    expect(
      (await request(app).get('/api/v1/notifications/unread-count').set(bearer(accessToken))).body
        .data.unread,
    ).toBe(1);
    expect(
      (await request(app).post('/api/v1/notifications/read-all').set(bearer(accessToken))).body.data
        .updated,
    ).toBe(1);
    const unread = await request(app)
      .get('/api/v1/notifications?unread=true')
      .set(bearer(accessToken));
    expect(unread.body.data).toHaveLength(0);
  });

  it('cannot read or mark another user’s notifications', async () => {
    const owner = await createUser({ email: 'owner@example.com' });
    await createUser({ email: 'other@example.com' });
    await notify(owner._id, 'account.approved', { role: 'advertiser' });
    const ownerToken = (await loginAs(app, 'owner@example.com')).accessToken;
    const otherToken = (await loginAs(app, 'other@example.com')).accessToken;
    const id = (await request(app).get('/api/v1/notifications').set(bearer(ownerToken))).body
      .data[0].id;
    expect(
      (await request(app).get('/api/v1/notifications').set(bearer(otherToken))).body.data,
    ).toHaveLength(0);
    expect(
      (await request(app).post(`/api/v1/notifications/${id}/read`).set(bearer(otherToken))).status,
    ).toBe(404);
  });

  it('respects email preferences, but security emails are always sent', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    const prefs = await request(app)
      .put('/api/v1/me/notification-preferences')
      .set(bearer(accessToken))
      .send({ prefs: { 'account.under_review': false, 'security.password_changed': false } });
    expect(prefs.status).toBe(200);
    const byType = Object.fromEntries(
      prefs.body.data.map((item: { type: string; emailEnabled: boolean }) => [
        item.type,
        item.emailEnabled,
      ]),
    );
    expect(byType['account.under_review']).toBe(false);
    expect(byType['security.password_changed']).toBe(true);
    expect(byType['admin.approval_needed']).toBeUndefined();

    await notify(user._id, 'account.under_review', { role: 'advertiser' });
    expect(await lastEmail('adv@example.com', 'notification')).toBeUndefined();
    await notify(user._id, 'security.password_changed', { time: 'now' });
    expect((await lastEmail('adv@example.com', 'notification'))?.subject).toMatch(
      /password was changed/,
    );
  });
});

describe('panel summary (UI-03)', () => {
  it('shows the advertiser wallet and the publisher earnings', async () => {
    const adv = await createUser({ email: 'adv@example.com' });
    await WalletModel.create({
      advertiserId: adv._id,
      paidPaise: 10_000,
      promoPaise: 500,
      heldPaise: 1_000,
    });
    const advToken = (await loginAs(app, 'adv@example.com')).accessToken;
    expect((await request(app).get('/api/v1/me/summary').set(bearer(advToken))).body.data).toEqual({
      wallet: { availablePaise: 9_500 },
    });

    const pub = await createUser({ email: 'pub@example.com', role: Role.Publisher });
    const siteId = new mongoose.Types.ObjectId();
    await PublisherEarningModel.create([
      {
        publisherId: pub._id,
        siteId,
        date: '2026-12-01',
        month: '2026-12',
        commissionBps: 3000,
        estimatedEarningMicros: 1_234_567,
        stage: 'estimated',
      },
      {
        publisherId: pub._id,
        siteId,
        date: '2026-11-01',
        month: '2026-11',
        commissionBps: 3000,
        estimatedEarningMicros: 5_000_000,
        finalEarningPaise: 500,
        stage: 'available',
      },
    ]);
    const pubToken = (await loginAs(app, 'pub@example.com')).accessToken;
    expect((await request(app).get('/api/v1/me/summary').set(bearer(pubToken))).body.data).toEqual({
      earnings: { pendingPaise: 123, availablePaise: 500 },
    });
  });
});
