/** Plan 08: what the public website (adspherio.com) needs from the API. */
import { AccountStatus, Role } from '@adspherio/shared';
import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TURNSTILE_VERIFY_URL } from '@/lib/turnstile';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { contactDeps } from '@/modules/contact/contact.service';
import { ContactMessageModel } from '@/modules/contact/contactMessage.model';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { updateSettings } from '@/modules/settings/settings.service';
import { SiteModel, type Site } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';

import {
  createUser,
  resetTestDb,
  sentEmails,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const SITE = 'https://adspherio.com';
const app = testApp({ publicSiteOrigins: [SITE] });
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const contactBody = {
  name: 'Riya Sharma',
  email: 'Riya@Example.com',
  phone: '98765 43210',
  role: 'advertiser',
  topic: 'advertising',
  message: 'I run a bakery in Jaipur. Can my ads show only in my city?',
  website: '',
  consent: true,
};
const postContact = (body: object = contactBody) =>
  request(app).post('/api/v1/public/contact').set('Origin', SITE).send(body);

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);
afterEach(() => vi.restoreAllMocks());

async function adminToken() {
  const admin = await createUser({
    email: 'admin@example.com',
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  });
  return (await startSession(admin, ctx)).accessToken;
}

describe('signup attribution (plan 08)', () => {
  const signup = {
    role: 'publisher',
    name: 'Arjun Nair',
    email: 'arjun@example.com',
    phone: '98765 43210',
    password: 'Secret pass 9',
    acceptTerms: true,
  };

  it('stores the UTM tags and landing page, and shows them to admins', async () => {
    const res = await request(app)
      .post('/api/v1/auth/signup')
      .send({
        ...signup,
        attribution: { utm_source: ' google ', utm_campaign: 'diwali', landing: '/publishers' },
      });
    expect(res.status).toBe(202);
    const user = await UserModel.findOne({ email: 'arjun@example.com' }).lean();
    expect(user?.signupAttribution).toEqual({
      utm_source: 'google',
      utm_campaign: 'diwali',
      landing: '/publishers',
    });

    const detail = await request(app)
      .get(`/api/v1/admin/users/${user!._id.toString()}`)
      .set(bearer(await adminToken()));
    expect(detail.body.data.user.signupAttribution).toEqual({
      utm_source: 'google',
      utm_campaign: 'diwali',
      landing: '/publishers',
    });
  });

  it('works without attribution', async () => {
    expect((await request(app).post('/api/v1/auth/signup').send(signup)).status).toBe(202);
    const user = await UserModel.findOne({ email: 'arjun@example.com' }).lean();
    expect(user?.signupAttribution).toBeUndefined();
  });

  it('refuses values that are too long and unknown keys', async () => {
    const long = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signup, attribution: { utm_source: 'x'.repeat(201) } });
    expect(long.status).toBe(400);
    const landing = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signup, attribution: { landing: `/${'a'.repeat(500)}` } });
    expect(landing.status).toBe(400);
    const unknown = await request(app)
      .post('/api/v1/auth/signup')
      .send({ ...signup, attribution: { gclid: 'abc' } });
    expect(unknown.status).toBe(400);
    expect(await UserModel.countDocuments()).toBe(0);
  });
});

describe('contact form (plan 08, POST /public/contact)', () => {
  it('stores the message and emails support with the sender as reply-to', async () => {
    const res = await postContact();
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();

    const saved = await ContactMessageModel.findOne().lean();
    expect(saved).toMatchObject({
      name: 'Riya Sharma',
      email: 'riya@example.com',
      phone: '+919876543210',
      role: 'advertiser',
      topic: 'advertising',
      status: 'new',
    });
    expect(saved?.ipHash).toMatch(/\w{16,}/);

    const log = await EmailLogModel.findOne({ template: 'contact_message' }).lean();
    expect(log?.to).toBe('support@adspherio.com');
    expect(log?.subject).toBe('Contact form: Advertising from Riya Sharma');
    const job = sentEmails.find((item) => item.emailLogId === log?._id.toString());
    expect(job?.replyTo).toBe('riya@example.com');
    expect(job?.props.message).toBe(contactBody.message);
  });

  it('pretends success when the spam trap is filled, and keeps nothing', async () => {
    const res = await postContact({ ...contactBody, website: 'https://spam.example' });
    expect(res.status).toBe(201);
    expect(await ContactMessageModel.countDocuments()).toBe(0);
    expect(sentEmails).toHaveLength(0);
  });

  it('refuses bad input with field errors', async () => {
    const res = await postContact({ ...contactBody, message: 'too short', consent: false });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((detail: { path: string }) => detail.path);
    expect(paths).toEqual(expect.arrayContaining(['message', 'consent']));
    const extra = await postContact({ ...contactBody, admin: true });
    expect(extra.status).toBe(400);
    expect(await ContactMessageModel.countDocuments()).toBe(0);
  });

  it('allows 5 messages per IP per hour', async () => {
    for (let index = 0; index < 5; index += 1) expect((await postContact()).status).toBe(201);
    const sixth = await postContact();
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();
    expect(await ContactMessageModel.countDocuments()).toBe(5);
  });

  it('checks Turnstile when a secret is set', async () => {
    vi.spyOn(contactDeps, 'turnstileSecret').mockReturnValue('test-secret');
    const calls: { url: string; body: string }[] = [];
    const fake = vi.spyOn(contactDeps, 'fetch').mockImplementation((url, init) => {
      const body = init?.body instanceof URLSearchParams ? init.body.toString() : '';
      calls.push({
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        body,
      });
      const success = new URLSearchParams(body).get('response') === 'good-token';
      return Promise.resolve(Response.json({ success }));
    });

    const missing = await postContact();
    expect(missing.status).toBe(400);
    expect(fake).not.toHaveBeenCalled();

    const wrong = await postContact({ ...contactBody, turnstileToken: 'bad-token' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details[0].path).toBe('turnstileToken');

    const passed = await postContact({ ...contactBody, turnstileToken: 'good-token' });
    expect(passed.status).toBe(201);
    expect(calls[1]?.url).toBe(TURNSTILE_VERIFY_URL);
    const sent = new URLSearchParams(calls[1]?.body);
    expect(sent.get('secret')).toBe('test-secret');
    expect(sent.get('remoteip')).toBeTruthy();
    expect(await ContactMessageModel.countDocuments()).toBe(1);
  });

  it('fails closed when Cloudflare cannot be reached', async () => {
    vi.spyOn(contactDeps, 'turnstileSecret').mockReturnValue('test-secret');
    vi.spyOn(contactDeps, 'fetch').mockRejectedValue(new Error('network down'));
    const res = await postContact({ ...contactBody, turnstileToken: 'good-token' });
    expect(res.status).toBe(400);
  });

  it('skips Turnstile without a secret', async () => {
    vi.spyOn(contactDeps, 'turnstileSecret').mockReturnValue(undefined);
    const fake = vi.spyOn(contactDeps, 'fetch');
    expect((await postContact()).status).toBe(201);
    expect(fake).not.toHaveBeenCalled();
  });

  it('answers a no-JavaScript form post with a redirect to the thank-you page', async () => {
    vi.spyOn(contactDeps, 'turnstileSecret').mockReturnValue('test-secret');
    vi.spyOn(contactDeps, 'fetch').mockResolvedValue(Response.json({ success: true }));
    const res = await request(app).post('/api/v1/public/contact').type('form').send({
      name: 'Riya Sharma',
      email: 'riya@example.com',
      phone: '',
      role: 'publisher',
      topic: 'publishing',
      message: 'How do I add the ad code to my WordPress site?',
      website: '',
      'cf-turnstile-response': 'good-token',
      consent: 'on',
    });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('https://adspherio.com/contact/thanks');
    const saved = await ContactMessageModel.findOne().lean();
    expect(saved).toMatchObject({ role: 'publisher', topic: 'publishing' });
    expect(saved?.phone).toBeUndefined();
  });

  it('answers the website preflight, and not other sites', async () => {
    const ok = await request(app)
      .options('/api/v1/public/contact')
      .set('Origin', SITE)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);

    const other = await request(app)
      .options('/api/v1/public/contact')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();

    // The web app keeps its own CORS (with cookies) on other routes.
    const web = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');
    expect(web.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(web.headers['access-control-allow-credentials']).toBe('true');
    const site = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', SITE)
      .set('Access-Control-Request-Method', 'POST');
    expect(site.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('admin messages (plan 08)', () => {
  it('lists, marks handled and deletes, with audit entries; admins only', async () => {
    await postContact();
    await postContact({ ...contactBody, email: 'second@example.com', topic: 'payments' });
    const token = await adminToken();

    const list = await request(app).get('/api/v1/admin/contact-messages').set(bearer(token));
    expect(list.status).toBe(200);
    expect(list.body.meta.total).toBe(2);
    expect(list.body.data[0]).toMatchObject({ email: 'second@example.com', status: 'new' });

    const id = list.body.data[0].id as string;
    const handled = await request(app)
      .post(`/api/v1/admin/contact-messages/${id}/handled`)
      .set(bearer(token));
    expect(handled.status).toBe(200);
    expect(handled.body.data).toMatchObject({
      status: 'handled',
      handledBy: { email: 'admin@example.com' },
    });
    const newOnly = await request(app)
      .get('/api/v1/admin/contact-messages?status=new')
      .set(bearer(token));
    expect(newOnly.body.data.map((row: { id: string }) => row.id)).not.toContain(id);

    const removed = await request(app)
      .delete(`/api/v1/admin/contact-messages/${id}`)
      .set(bearer(token));
    expect(removed.status).toBe(204);
    expect(await ContactMessageModel.countDocuments()).toBe(1);
    const actions = (await AuditLogModel.find({ targetType: 'contact_message' }).lean()).map(
      (row) => row.action,
    );
    expect(actions.sort()).toEqual(['contact_message.delete', 'contact_message.handled']);

    const advertiser = await createUser({ role: Role.Advertiser });
    const advertiserToken = (await startSession(advertiser, ctx)).accessToken;
    const denied = await request(app)
      .get('/api/v1/admin/contact-messages')
      .set(bearer(advertiserToken));
    expect(denied.status).toBe(403);
    expect((await request(app).get('/api/v1/admin/contact-messages')).status).toBe(401);
  });
});

describe('sellers.json (plan 08)', () => {
  let counter = 0;
  async function publisher(
    type: 'business' | 'individual',
    name: string,
    status: AccountStatus = AccountStatus.Active,
  ) {
    counter += 1;
    const user = await createUser({ role: Role.Publisher, status });
    const sellerId = `seller${String(counter).padStart(6, '0')}`;
    await PublisherProfileModel.create({
      userId: user._id,
      publisherType: type,
      displayName: name,
      phone: '+919876543211',
      address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
      sellerId,
    });
    return { user, sellerId };
  }
  const site = (
    publisherId: Types.ObjectId,
    domain: string,
    status: string,
    approvedAt?: Date,
  ) => ({
    publisherId,
    domain,
    name: domain,
    primaryCategory: 'news',
    language: 'en',
    status,
    publicId: randomUUID().slice(0, 12),
    verification: { token: randomUUID() },
    ...(approvedAt ? { approvedAt } : {}),
  });

  it('lists active publishers with an approved site, sorted, individuals confidential', async () => {
    const business = await publisher('business', 'Nair Media');
    const person = await publisher('individual', 'Asha Verma');
    const suspended = await publisher('business', 'Gone Media', AccountStatus.Suspended);
    const pendingOnly = await publisher('business', 'Waiting Media');
    await SiteModel.create([
      site(business.user._id, 'second.example', 'approved', new Date('2026-12-05')),
      site(business.user._id, 'first.example', 'approved', new Date('2026-12-01')),
      site(person.user._id, 'asha.example', 'approved', new Date('2026-12-02')),
      site(suspended.user._id, 'gone.example', 'approved', new Date('2026-12-02')),
      site(pendingOnly.user._id, 'waiting.example', 'pending_approval'),
    ] as unknown as Site[]);

    const res = await request(app).get('/api/v1/public/sellers.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['cache-control']).toBe('public, max-age=600');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const document = JSON.parse(res.text) as Record<string, unknown>;
    expect(document).toEqual({
      version: '1.0',
      contact_email: 'support@adspherio.com',
      sellers: [
        {
          seller_id: business.sellerId,
          seller_type: 'PUBLISHER',
          name: 'Nair Media',
          domain: 'first.example',
        },
        {
          seller_id: person.sellerId,
          seller_type: 'PUBLISHER',
          domain: 'asha.example',
          is_confidential: 1,
        },
      ],
    });
    expect(JSON.stringify(document)).not.toContain('Asha Verma');
  });

  it('keeps the document for 10 minutes, and adds the company address when set', async () => {
    const first = await request(app).get('/api/v1/public/sellers.json');
    expect(JSON.parse(first.text)).toMatchObject({ sellers: [] });
    const later = await publisher('business', 'Late Media');
    await SiteModel.create(
      site(later.user._id, 'late.example', 'approved', new Date()) as unknown as Site,
    );
    const cached = await request(app).get('/api/v1/public/sellers.json');
    expect(JSON.parse(cached.text)).toMatchObject({ sellers: [] });

    const { clearSellersCache } = await import('@/modules/sellers/sellers.service');
    const company = (await import('@/modules/settings/settings.service')).getSettingsGroup;
    const group = await company('company');
    await updateSettings(
      'company',
      {
        version: group.version,
        values: {
          ...group.values,
          address: { line1: '5 Park Street', city: 'Kolkata', stateCode: 'WB', pincode: '700016' },
        },
      },
      ctx,
    );
    clearSellersCache();
    const fresh = JSON.parse((await request(app).get('/api/v1/public/sellers.json')).text);
    expect(fresh.sellers).toHaveLength(1);
    expect(fresh.contact_address).toBe('Adspherio, 5 Park Street, Kolkata, West Bengal 700016');
  });
});
