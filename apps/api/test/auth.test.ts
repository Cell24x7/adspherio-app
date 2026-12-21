import { AccountStatus, Role, TERMS_VERSION } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionModel } from '@/modules/auth/session.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import {
  TEST_PASSWORD,
  createUser,
  csrfHeaders,
  lastEmail,
  loginAs,
  refreshCookieOf,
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
const signupBody = {
  role: 'advertiser',
  name: 'Riya Sharma',
  email: 'Riya@Example.com',
  phone: '98765 43210',
  password: 'Secret pass 9',
  acceptTerms: true,
};

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);

async function setEmailVerification(required: boolean): Promise<void> {
  await SettingModel.create({
    _id: 'business',
    values: { emailVerificationRequired: required },
    version: 1,
  });
  clearSettingsCache();
}

describe('email verification switched off', () => {
  beforeEach(() => setEmailVerification(false));

  it('signup goes straight to the profile step and sends no link', async () => {
    const res = await request(app).post('/api/v1/auth/signup').send(signupBody);
    expect(res.status).toBe(202);
    const user = await UserModel.findOne({ email: 'riya@example.com' }).lean();
    expect(user?.status).toBe(AccountStatus.PendingProfile);
    expect(user?.emailVerifiedAt).toBeUndefined();
    expect(await lastEmail('riya@example.com', 'verify_email')).toBeUndefined();
  });

  it('moves a publisher still waiting for the link on, but not an invited admin', async () => {
    const publisher = await createUser({
      role: Role.Publisher,
      status: AccountStatus.PendingEmail,
    });
    const login = await loginAs(app, publisher.email);
    const me = await request(app)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${login.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.status).toBe(AccountStatus.PendingProfile);
    expect((await UserModel.findById(publisher._id).lean())?.status).toBe(
      AccountStatus.PendingProfile,
    );

    const admin = await createUser({ role: Role.Admin, status: AccountStatus.PendingEmail });
    const adminLogin = await loginAs(app, admin.email);
    const adminMe = await request(app)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${adminLogin.accessToken}`);
    expect(adminMe.body.data.status).toBe(AccountStatus.PendingEmail);
  });
});

describe('signup and email verification (AUTH-01)', () => {
  beforeEach(() => clearSettingsCache()); // on by default

  it('creates a pending account, stores the terms version and emails a link', async () => {
    const res = await request(app).post('/api/v1/auth/signup').send(signupBody);
    expect(res.status).toBe(202);
    const user = await UserModel.findOne({ email: 'riya@example.com' })
      .select('+passwordHash')
      .lean();
    expect(user).toMatchObject({
      role: 'advertiser',
      status: 'pending_email',
      phone: '+919876543210',
    });
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user?.termsAccepted?.version).toBe(TERMS_VERSION);
    expect(user?.privacyAccepted?.at).toBeInstanceOf(Date);
    const email = await lastEmail('riya@example.com', 'verify_email');
    expect(email?.props.verifyUrl).toMatch(/\/verify-email\?token=/);
  });

  it('rejects missing consent, weak passwords and admin signups', async () => {
    const noTerms = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signupBody, acceptTerms: false });
    expect(noTerms.status).toBe(400);
    expect(noTerms.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'acceptTerms' })]),
    );
    const weak = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signupBody, password: 'short' });
    expect(weak.status).toBe(400);
    const admin = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signupBody, role: 'admin' });
    expect(admin.status).toBe(400);
    const extra = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signupBody, status: 'active' });
    expect(extra.status).toBe(400);
  });

  it('answers the same for an existing email and tells the owner instead', async () => {
    await createUser({ email: 'riya@example.com' });
    const res = await request(app).post('/api/v1/auth/signup').send(signupBody);
    expect(res.status).toBe(202);
    expect(await UserModel.countDocuments({ email: 'riya@example.com' })).toBe(1);
    expect(await lastEmail('riya@example.com', 'account_exists')).toBeDefined();
    expect(await lastEmail('riya@example.com', 'verify_email')).toBeUndefined();
  });

  it('verifies once: pending_email → pending_profile; the link cannot be reused', async () => {
    await request(app).post('/api/v1/auth/signup').send(signupBody);
    const token = tokenFrom((await lastEmail('riya@example.com', 'verify_email'))?.props.verifyUrl);
    const first = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(first.status).toBe(200);
    const user = await UserModel.findOne({ email: 'riya@example.com' }).lean();
    expect(user?.status).toBe('pending_profile');
    expect(user?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(
      await NotificationModel.countDocuments({ userId: user?._id, type: 'account.welcome' }),
    ).toBe(1);
    const again = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(again.status).toBe(401);
  });

  it('resend makes the old link stop working and is rate limited', async () => {
    await request(app).post('/api/v1/auth/signup').send(signupBody);
    const oldToken = tokenFrom(
      (await lastEmail('riya@example.com', 'verify_email'))?.props.verifyUrl,
    );
    // The signup already used this minute's email; the per-minute limit blocks an instant resend.
    const tooSoon = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'riya@example.com' });
    expect(tooSoon.status).toBe(202);
    const { resetAllLimitersForTests } = await import('@/lib/rateLimit');
    resetAllLimitersForTests();
    await request(app).post('/api/v1/auth/resend-verification').send({ email: 'riya@example.com' });
    const limited = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'riya@example.com' });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(
      (await request(app).post('/api/v1/auth/verify-email').send({ token: oldToken })).status,
    ).toBe(401);
  });
});

describe('login and sessions (AUTH-02)', () => {
  it('logs in, sets a strict httpOnly refresh cookie, and /me works with the token', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'ADV@example.com', password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      step: 'done',
      user: { email: 'adv@example.com', role: 'advertiser' },
    });
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('adsp_rt='),
    )!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    const me = await request(app)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.id).toBe(user._id.toString());
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|secretEnc/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await createUser({ email: 'adv@example.com' });
    const wrong = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'adv@example.com', password: 'Wrong pass 1' });
    const unknown = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'Wrong pass 1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('locks the account after 5 wrong passwords and emails the owner', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'adv@example.com', password: 'Wrong pass 1' });
    }
    const locked = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'adv@example.com', password: TEST_PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.error.message).toMatch(/Try again in 15 minutes/);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(800);
    expect(
      await NotificationModel.countDocuments({ userId: user._id, type: 'security.account_locked' }),
    ).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'user.locked' })).toBe(1);
  });

  it('limits login attempts per email', async () => {
    await createUser({ email: 'adv@example.com' });
    let last = 0;
    for (let i = 0; i < 11; i++) {
      // Different wrong passwords; the lockout resets the failure count every 5.
      last = (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: 'adv@example.com', password: `Wrong pass ${i}` })
      ).status;
    }
    expect(last).toBe(429);
  });

  it('refresh needs the CSRF headers and rotates the cookie', async () => {
    await createUser({ email: 'adv@example.com' });
    const { cookie } = await loginAs(app, 'adv@example.com');
    const noHeader = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie);
    expect(noHeader.status).toBe(403);
    const badOrigin = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set({ ...csrfHeaders, Origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);
    const ok = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set(csrfHeaders);
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTruthy();
    const next = refreshCookieOf(ok.headers['set-cookie']);
    expect(next).not.toBe(cookie);
    expect(
      (await request(app).post('/api/v1/auth/refresh').set('Cookie', next).set(csrfHeaders)).status,
    ).toBe(200);
  });

  it('reusing a rotated refresh token after the grace period logs out the whole login', async () => {
    await createUser({ email: 'adv@example.com' });
    const { cookie } = await loginAs(app, 'adv@example.com');
    const ok = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set(csrfHeaders);
    const current = refreshCookieOf(ok.headers['set-cookie']);
    // Within the grace period (two tabs refreshing): refused, but nothing else happens.
    expect(
      (await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).set(csrfHeaders))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .get('/api/v1/me')
          .set('Authorization', `Bearer ${ok.body.data.accessToken}`)
      ).status,
    ).toBe(200);
    // Later: the old token is treated as stolen.
    await SessionModel.updateMany(
      { revokedReason: 'rotated' },
      { $set: { revokedAt: new Date(Date.now() - 60_000) } },
    );
    expect(
      (await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).set(csrfHeaders))
        .status,
    ).toBe(401);
    expect(
      (await request(app).post('/api/v1/auth/refresh').set('Cookie', current).set(csrfHeaders))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .get('/api/v1/me')
          .set('Authorization', `Bearer ${ok.body.data.accessToken}`)
      ).status,
    ).toBe(401);
    expect(await AuditLogModel.countDocuments({ action: 'session.token_reuse' })).toBe(1);
  });

  it('logout ends the session at once and clears the cookie', async () => {
    await createUser({ email: 'adv@example.com' });
    const { accessToken, cookie } = await loginAs(app, 'adv@example.com');
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .set(csrfHeaders);
    expect(res.status).toBe(204);
    expect(String(res.headers['set-cookie'])).toMatch(/adsp_rt=;/);
    expect(
      (await request(app).get('/api/v1/me').set('Authorization', `Bearer ${accessToken}`)).status,
    ).toBe(401);
    expect(
      (await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).set(csrfHeaders))
        .status,
    ).toBe(401);
  });

  it('log out of all devices', async () => {
    await createUser({ email: 'adv@example.com' });
    const one = await loginAs(app, 'adv@example.com');
    const two = await loginAs(app, 'adv@example.com');
    expect(
      (
        await request(app)
          .post('/api/v1/auth/logout-all')
          .set('Authorization', `Bearer ${one.accessToken}`)
      ).status,
    ).toBe(204);
    expect(
      (await request(app).get('/api/v1/me').set('Authorization', `Bearer ${two.accessToken}`))
        .status,
    ).toBe(401);
  });

  it('rejects forged and expired-looking tokens', async () => {
    const res = await request(app).get('/api/v1/me').set('Authorization', 'Bearer abc.def.ghi');
    expect(res.status).toBe(401);
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
  });

  it('sends a new-device alert, but not on the first login', async () => {
    const user = await createUser({ email: 'adv@example.com' });
    await request(app)
      .post('/api/v1/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36')
      .send({ email: 'adv@example.com', password: TEST_PASSWORD });
    expect(
      await NotificationModel.countDocuments({ userId: user._id, type: 'security.new_login' }),
    ).toBe(0);
    await request(app)
      .post('/api/v1/auth/login')
      .set(
        'User-Agent',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1',
      )
      .send({ email: 'adv@example.com', password: TEST_PASSWORD });
    const alert = await NotificationModel.findOne({
      userId: user._id,
      type: 'security.new_login',
    }).lean();
    expect(alert?.body).toMatch(/Safari on iOS/);
    expect(await lastEmail('adv@example.com', 'notification')).toBeDefined();
  });
});

describe('passwords (AUTH-03)', () => {
  it('reset by email link: works once and logs out every device', async () => {
    await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    expect(
      (await request(app).post('/api/v1/auth/forgot-password').send({ email: 'adv@example.com' }))
        .status,
    ).toBe(202);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'nobody@example.com' })
      ).status,
    ).toBe(202);
    const token = tokenFrom((await lastEmail('adv@example.com', 'password_reset'))?.props.resetUrl);
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'Brand new 22' });
    expect(res.status).toBe(204);
    expect(
      (await request(app).get('/api/v1/me').set('Authorization', `Bearer ${accessToken}`)).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token, password: 'Another one 3' })
      ).status,
    ).toBe(401);
    await loginAs(app, 'adv@example.com', 'Brand new 22');
  });

  it('change password needs the current one and keeps only this device logged in', async () => {
    await createUser({ email: 'adv@example.com' });
    const other = await loginAs(app, 'adv@example.com');
    const mine = await loginAs(app, 'adv@example.com');
    const wrong = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${mine.accessToken}`)
      .send({ currentPassword: 'nope', newPassword: 'Brand new 22' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details[0].path).toBe('currentPassword');
    const ok = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${mine.accessToken}`)
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'Brand new 22' });
    expect(ok.status).toBe(200);
    expect(
      (
        await request(app)
          .get('/api/v1/me')
          .set('Authorization', `Bearer ${ok.body.data.accessToken}`)
      ).status,
    ).toBe(200);
    expect(
      (await request(app).get('/api/v1/me').set('Authorization', `Bearer ${other.accessToken}`))
        .status,
    ).toBe(401);
    expect(
      (await request(app).get('/api/v1/me').set('Authorization', `Bearer ${mine.accessToken}`))
        .status,
    ).toBe(401);
  });
});

describe('statuses (decision L5)', () => {
  it('suspended and pending users can log in and see their status', async () => {
    const suspended = await createUser({
      email: 'sus@example.com',
      status: AccountStatus.Suspended,
    });
    await UserModel.updateOne(
      { _id: suspended._id },
      { $set: { suspension: { reason: 'Fraud check', at: new Date(), by: suspended._id } } },
    );
    const { accessToken } = await loginAs(app, 'sus@example.com');
    const me = await request(app).get('/api/v1/me').set('Authorization', `Bearer ${accessToken}`);
    expect(me.body.data).toMatchObject({
      status: 'suspended',
      suspension: { reason: 'Fraud check' },
    });
  });

  it('admins without 2FA must set it up first', async () => {
    await createUser({ email: 'admin@example.com', role: Role.Admin });
    const { accessToken } = await loginAs(app, 'admin@example.com');
    const me = await request(app).get('/api/v1/me').set('Authorization', `Bearer ${accessToken}`);
    expect(me.body.data.twoFactorSetupRequired).toBe(true);
    const sessions = await request(app)
      .get('/api/v1/me/sessions')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(sessions.status).toBe(403);
    expect(sessions.body.error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
  });
});
