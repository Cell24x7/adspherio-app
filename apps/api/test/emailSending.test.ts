import { randomUUID } from 'node:crypto';

import { Role } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { isEncrypted } from '@/lib/crypto';
import { getEmailProvider } from '@/lib/email';
import { createMailflowProvider } from '@/lib/email/mailflow';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { EmailSendingModel } from '@/modules/email/emailSending.model';
import { clearEmailSendingCache, sendEmailSendingTest } from '@/modules/email/emailSending.service';

import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

const app = testApp();
const FAKE_KEY = 'mf_live_test_0000000000000000abcd'; // gitleaks:allow
const baseCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  clearEmailSendingCache();
});
afterEach(() => vi.unstubAllGlobals());

async function adminToken(superAdmin: boolean) {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    isSuperAdmin: superAdmin,
  });
  const token = (await startSession(user, baseCtx)).accessToken;
  return { user, headers: { Authorization: `Bearer ${token}` } };
}

const body = {
  apiKey: FAKE_KEY,
  fromName: 'Adspherio',
  fromEmail: 'Sales@Cell24x7.in',
};

function okFetch() {
  return vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ success: true, messageId: '<m1@x>' }))),
  );
}

describe('email sending settings (MailFlow)', () => {
  it('lets only the super admin save it; the key is stored encrypted and never sent back', async () => {
    const admin = await adminToken(false);
    const owner = await adminToken(true);

    const denied = await request(app)
      .put('/api/v1/admin/email-sending')
      .set(admin.headers)
      .send(body);
    expect(denied.status).toBe(403);

    const saved = await request(app)
      .put('/api/v1/admin/email-sending')
      .set(owner.headers)
      .send(body);
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      configured: true,
      apiUrl: 'https://mail.veloxaio.com/api/v1/send',
      fromName: 'Adspherio',
      fromEmail: 'sales@cell24x7.in',
      keyLast4: 'abcd',
    });
    expect(JSON.stringify(saved.body)).not.toContain(FAKE_KEY);

    const doc = await EmailSendingModel.findById('mailflow').lean();
    expect(isEncrypted(doc!.apiKeyEncrypted)).toBe(true);
    expect(doc!.apiKeyEncrypted).not.toContain(FAKE_KEY);

    // Other admins may look, without the key.
    const read = await request(app).get('/api/v1/admin/email-sending').set(admin.headers);
    expect(read.body.data.configured).toBe(true);
    expect(JSON.stringify(read.body)).not.toContain(FAKE_KEY);

    const log = await AuditLogModel.findOne({ action: 'settings.email_sending' }).lean();
    expect(JSON.stringify(log)).not.toContain(FAKE_KEY);
  });

  it('needs a key the first time, keeps the saved key when left out, and refuses http', async () => {
    const owner = await adminToken(true);
    const { apiKey: _omit, ...noKey } = body;
    const first = await request(app)
      .put('/api/v1/admin/email-sending')
      .set(owner.headers)
      .send(noKey);
    expect(first.status).toBe(400);

    await request(app).put('/api/v1/admin/email-sending').set(owner.headers).send(body);
    const renamed = await request(app)
      .put('/api/v1/admin/email-sending')
      .set(owner.headers)
      .send({ ...noKey, fromName: 'Adspherio Ads' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ fromName: 'Adspherio Ads', keyLast4: 'abcd' });

    const http = await request(app)
      .put('/api/v1/admin/email-sending')
      .set(owner.headers)
      .send({ ...body, apiUrl: 'http://mail.veloxaio.com/api/v1/send' });
    expect(http.status).toBe(400);
  });

  it('sends every email through MailFlow once saved, and the server setup after removal', async () => {
    const owner = await adminToken(true);
    await request(app).put('/api/v1/admin/email-sending').set(owner.headers).send(body);
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);

    const sent = await getEmailProvider().send({
      to: 'riya@example.com',
      subject: 'Verify your email',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(sent.providerMessageId).toBe('<m1@x>');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://mail.veloxaio.com/api/v1/send');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(FAKE_KEY);
    expect(JSON.parse(init.body as string)).toMatchObject({
      from: { name: 'Adspherio', email: 'sales@cell24x7.in' },
      to: 'riya@example.com',
      subject: 'Verify your email',
      html: '<p>Hi</p>',
      text: 'Hi',
    });

    const removed = await request(app).delete('/api/v1/admin/email-sending').set(owner.headers);
    expect(removed.status).toBe(204);
    expect(await EmailSendingModel.countDocuments()).toBe(0);
  });

  it('sends a test email to the super admin and reports MailFlow’s reason when it fails', async () => {
    const owner = await adminToken(true);
    await request(app).put('/api/v1/admin/email-sending').set(owner.headers).send(body);
    const ctx = { ...baseCtx, actorRole: 'admin' as const, actorId: owner.user._id.toString() };

    const good = okFetch();
    expect(await sendEmailSendingTest(ctx, good as unknown as typeof fetch)).toEqual({
      to: owner.user.email,
    });

    const bad = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ message: 'Invalid API key' }), { status: 401 }),
      ),
    );
    await expect(sendEmailSendingTest(ctx, bad as unknown as typeof fetch)).rejects.toThrow(
      /401 Invalid API key/,
    );
  });

  it('never puts the key in a provider error', async () => {
    const failing = vi.fn(() => Promise.resolve(new Response('oops', { status: 500 })));
    const provider = createMailflowProvider(
      { apiUrl: 'https://x.test/send', apiKey: FAKE_KEY, fromName: 'A', fromEmail: 'a@b.in' },
      failing,
    );
    const error = (await provider
      .send({ to: 'r@e.com', subject: 's', html: 'h', text: 't' })
      .then(() => new Error('sent'))
      .catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/^mailflow: 500/);
    expect(error.message).not.toContain(FAKE_KEY);
  });
});
