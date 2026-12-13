import { Role } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Migrator } from '@/db/migrator';
import { newSellerId } from '@/lib/ids';
import { SafeFetchError, type SafeResponse } from '@/lib/safeFetch';
import { MIGRATIONS } from '@/migrations';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { SiteModel } from '@/modules/sites/site.model';
import {
  hasMetaTag,
  reverifyAllSites,
  setSiteCheckDepsForTests,
} from '@/modules/sites/site.service';
import mongoose, { trusted } from 'mongoose';

import {
  createUser,
  lastEmail,
  resetTestDb,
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

/** Fake web: pages by URL, TXT records by host. */
let pages: Record<string, string> = {};
let txt: Record<string, string[][]> = {};

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  const db = mongoose.connection.db!;
  await new Migrator(db, mongoose.connection.getClient(), MIGRATIONS).up();
  pages = {};
  txt = {};
  publisherCount = 0;
  setSiteCheckDepsForTests({
    fetchPage: (url: string): Promise<SafeResponse> =>
      url in pages
        ? Promise.resolve({ status: 200, url, headers: {}, body: pages[url]! })
        : Promise.reject(new SafeFetchError('not found', 'network')),
    resolveTxt: (host: string) =>
      host in txt ? Promise.resolve(txt[host]!) : Promise.reject(new Error('ENODATA')),
  });
});
afterEach(() => setSiteCheckDepsForTests(null));

let publisherCount = 0;
async function publisher(email = `pub-${new mongoose.Types.ObjectId().toString()}@example.com`) {
  const sellerId = publisherCount++ === 0 ? 'abc123def456' : newSellerId();
  const user = await createUser({ email, role: Role.Publisher });
  await PublisherProfileModel.create({
    userId: user._id,
    publisherType: 'business',
    displayName: 'Nair Media',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId,
  });
  return { user, token: (await startSession(user, ctx)).accessToken };
}

async function admin() {
  const user = await createUser({
    email: 'admin@example.com',
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  });
  return (await startSession(user, ctx)).accessToken;
}

const siteBody = {
  domain: 'https://www.TechNews.example/path?x=1',
  name: 'Tech News',
  primaryCategory: 'technology',
  language: 'en',
  monthlyVisitors: 50_000,
};

describe('add and verify a website (PUB-01, PUB-02)', () => {
  it('normalises the domain, refuses duplicates, and shows the verification steps', async () => {
    const { token } = await publisher();
    const res = await request(app)
      .post('/api/v1/publisher/sites')
      .set(bearer(token))
      .send(siteBody);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      domain: 'technews.example',
      status: 'pending_verification',
      adUnitCount: 0,
      adsTxt: { line: 'adspherio.com, abc123def456, DIRECT' },
    });
    const token22 = res.body.data.verification.token as string;
    expect(res.body.data.verification.instructions).toMatchObject({
      metaTag: `<meta name="adspherio-site-verification" content="${token22}" />`,
      htmlFileUrl: `https://technews.example/adspherio-${token22}.html`,
      dnsTxtValue: `adspherio-site-verification=${token22}`,
    });
    expect(
      (
        await request(app)
          .post('/api/v1/publisher/sites')
          .set(bearer(token))
          .send({ ...siteBody, domain: 'technews.example' })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(app)
          .post('/api/v1/publisher/sites')
          .set(bearer(token))
          .send({ ...siteBody, domain: 'http://localhost' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/v1/publisher/sites')
          .set(bearer(token))
          .send({ ...siteBody, domain: 'other.example', primaryCategory: 'no-such' })
      ).status,
    ).toBe(400);
  });

  it('meta tag: verified → waiting for approval, admins are told, ads.txt is checked', async () => {
    const { token } = await publisher();
    const admin1 = await createUser({ email: 'a1@example.com', role: Role.Admin });
    const site = (
      await request(app).post('/api/v1/publisher/sites').set(bearer(token)).send(siteBody)
    ).body.data;
    const failed = await request(app)
      .post(`/api/v1/publisher/sites/${site.id as string}/verify`)
      .set(bearer(token))
      .send({ method: 'meta_tag' });
    expect(failed.body.data).toMatchObject({
      ok: false,
      site: { status: 'pending_verification', verification: { lastCheckOk: false } },
    });

    pages['https://technews.example/'] =
      `<html><head><title>x</title><meta content='${site.verification.token as string}' name='adspherio-site-verification'></head><body></body></html>`;
    pages['https://technews.example/ads.txt'] = '# ads\nadspherio.com, abc123def456, DIRECT\n';
    const ok = await request(app)
      .post(`/api/v1/publisher/sites/${site.id as string}/verify`)
      .set(bearer(token))
      .send({ method: 'meta_tag' });
    expect(ok.body.data).toMatchObject({
      ok: true,
      site: {
        status: 'pending_approval',
        verification: { method: 'meta_tag', lastCheckOk: true },
        adsTxt: { status: 'found' },
      },
    });
    expect(
      await NotificationModel.countDocuments({
        userId: admin1._id,
        type: 'admin.site_review_needed',
      }),
    ).toBe(1);
    const history = (await SiteModel.findById(site.id).lean())!.statusHistory.map(
      (entry) => entry.status,
    );
    expect(history).toEqual(['pending_verification', 'verified', 'pending_approval']);
  });

  it('HTML file on www and DNS TXT also work', async () => {
    const { token } = await publisher();
    const a = (await request(app).post('/api/v1/publisher/sites').set(bearer(token)).send(siteBody))
      .body.data;
    pages[`https://www.technews.example/adspherio-${a.verification.token as string}.html`] =
      `adspherio-site-verification: ${a.verification.token as string}`;
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${a.id as string}/verify`)
          .set(bearer(token))
          .send({ method: 'html_file' })
      ).body.data.ok,
    ).toBe(true);

    const b = (
      await request(app)
        .post('/api/v1/publisher/sites')
        .set(bearer(token))
        .send({ ...siteBody, domain: 'cricket.example' })
    ).body.data;
    txt['cricket.example'] = [
      ['v=spf1 -all'],
      ['adspherio-site-verification=', b.verification.token as string],
    ];
    const dns = await request(app)
      .post(`/api/v1/publisher/sites/${b.id as string}/verify`)
      .set(bearer(token))
      .send({ method: 'dns_txt' });
    expect(dns.body.data).toMatchObject({
      ok: true,
      site: { status: 'pending_approval', adsTxt: { status: 'error' } },
    });
  });

  it('the meta tag must be in <head> with the exact token', () => {
    expect(
      hasMetaTag('<head><meta name="adspherio-site-verification" content="tok"></head>', 'tok'),
    ).toBe(true);
    expect(
      hasMetaTag('<head><meta name="adspherio-site-verification" content="tok2"></head>', 'tok'),
    ).toBe(false);
    expect(
      hasMetaTag(
        '<head></head><body><meta name="adspherio-site-verification" content="tok"></body>',
        'tok',
      ),
    ).toBe(false);
  });

  it('other publishers cannot see or touch my site', async () => {
    const owner = await publisher();
    const other = await publisher();
    const site = (
      await request(app).post('/api/v1/publisher/sites').set(bearer(owner.token)).send(siteBody)
    ).body.data;
    expect(
      (
        await request(app)
          .get(`/api/v1/publisher/sites/${site.id as string}`)
          .set(bearer(other.token))
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${site.id as string}/verify`)
          .set(bearer(other.token))
          .send({ method: 'meta_tag' })
      ).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/v1/publisher/sites').set(bearer(other.token))).body.data,
    ).toHaveLength(0);
    const advertiser = await createUser({ email: 'adv@example.com' });
    expect(
      (
        await request(app)
          .get('/api/v1/publisher/sites')
          .set(bearer((await startSession(advertiser, ctx)).accessToken))
      ).status,
    ).toBe(403);
  });
});

async function verifiedSite(token: string, domain = 'technews.example') {
  const site = (
    await request(app)
      .post('/api/v1/publisher/sites')
      .set(bearer(token))
      .send({ ...siteBody, domain })
  ).body.data;
  pages[`https://${domain}/`] =
    `<head><meta name="adspherio-site-verification" content="${site.verification.token as string}"></head>`;
  await request(app)
    .post(`/api/v1/publisher/sites/${site.id as string}/verify`)
    .set(bearer(token))
    .send({ method: 'meta_tag' });
  return site.id as string;
}

describe('admin review (PUB-03, ADM-03)', () => {
  it('approves, rejects with a reason, re-review, blocks and unblocks, with notifications', async () => {
    const { user, token } = await publisher();
    const adminToken = await admin();
    const siteId = await verifiedSite(token);
    const queue = await request(app)
      .get('/api/v1/admin/sites?status=pending_approval')
      .set(bearer(adminToken));
    expect(queue.body.data).toEqual([
      expect.objectContaining({
        id: siteId,
        publisher: expect.objectContaining({ displayName: 'Nair Media' }),
      }),
    ]);

    await request(app)
      .post(`/api/v1/admin/sites/${siteId}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'not_enough_content', note: 'Add 20 more articles' });
    expect(
      (await request(app).get(`/api/v1/publisher/sites/${siteId}`).set(bearer(token))).body.data,
    ).toMatchObject({
      status: 'rejected',
      rejection: { reason: 'not_enough_content', note: 'Add 20 more articles' },
    });
    expect((await lastEmail(user.email, 'notification'))?.subject).toBe(
      'technews.example was not approved',
    );
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${siteId}/request-review`)
          .set(bearer(token))
      ).body.data.status,
    ).toBe('pending_approval');

    expect(
      (await request(app).post(`/api/v1/admin/sites/${siteId}/approve`).set(bearer(adminToken)))
        .status,
    ).toBe(204);
    expect((await lastEmail(user.email, 'notification'))?.subject).toBe(
      'technews.example is approved',
    );
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/sites/${siteId}/block`)
          .set(bearer(adminToken))
          .send({ reason: 'Invalid traffic found' })
      ).status,
    ).toBe(204);
    expect((await SiteModel.findById(siteId).lean())?.status).toBe('blocked');
    expect(
      (
        await request(app)
          .patch(`/api/v1/publisher/sites/${siteId}`)
          .set(bearer(token))
          .send({ name: 'x y' })
      ).status,
    ).toBe(403);
    await request(app).post(`/api/v1/admin/sites/${siteId}/unblock`).set(bearer(adminToken));
    expect((await SiteModel.findById(siteId).lean())?.status).toBe('approved');

    await request(app)
      .put(`/api/v1/admin/sites/${siteId}/category`)
      .set(bearer(adminToken))
      .send({ primaryCategory: 'news', secondaryCategory: null });
    expect((await SiteModel.findById(siteId).lean())?.primaryCategory).toBe('news');
    const detail = await request(app).get(`/api/v1/admin/sites/${siteId}`).set(bearer(adminToken));
    expect(detail.body.data.statusHistory.map((entry: { status: string }) => entry.status)).toEqual(
      [
        'pending_verification',
        'verified',
        'pending_approval',
        'rejected',
        'pending_approval',
        'approved',
        'blocked',
        'approved',
      ],
    );
    expect(
      await AuditLogModel.countDocuments({
        action: trusted({
          $in: [
            'site.approve',
            'site.reject',
            'site.block',
            'site.unblock',
            'site.change_category',
          ],
        }),
      }),
    ).toBe(5);
  });

  it('a site that is not verified cannot be approved; publishers cannot use admin routes', async () => {
    const { token } = await publisher();
    const adminToken = await admin();
    const site = (
      await request(app).post('/api/v1/publisher/sites').set(bearer(token)).send(siteBody)
    ).body.data;
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/sites/${site.id as string}/approve`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/sites/${site.id as string}/approve`)
          .set(bearer(token))
      ).status,
    ).toBe(403);
  });
});

describe('ad units and tag code (PUB-04)', () => {
  it('creates banner and video units with the code to copy; pauses and archives', async () => {
    const { token } = await publisher();
    const site = (
      await request(app).post('/api/v1/publisher/sites').set(bearer(token)).send(siteBody)
    ).body.data;
    const unitBody = {
      name: 'Sidebar',
      format: 'banner',
      sizes: ['300x250', '336x280'],
      placement: 'sidebar',
    };
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${site.id as string}/units`)
          .set(bearer(token))
          .send(unitBody)
      ).status,
    ).toBe(400);
    const siteId = await verifiedSite(token, 'cricket.example');
    const res = await request(app)
      .post(`/api/v1/publisher/sites/${siteId}/units`)
      .set(bearer(token))
      .send(unitBody);
    expect(res.status).toBe(201);
    const unit = res.body.data;
    const sitePublicId = (await SiteModel.findById(siteId).lean())!.publicId;
    expect(unit).toMatchObject({
      sizes: ['300x250', '336x280'],
      status: 'active',
      noFill: { behavior: 'collapse' },
    });
    expect(unit.code).toEqual({
      kind: 'web',
      siteScript: `<script async src="https://cdn.adspherio.com/tag.js" data-site="${sitePublicId}"></script>`,
      unitDiv: `<div class="adspherio-unit" data-unit="${unit.publicId as string}"></div>`,
      testUrl: 'https://cricket.example/?adspherio_test=1',
      // In-stream units only (VST-02).
      vastUrl: null,
    });
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${siteId}/units`)
          .set(bearer(token))
          .send({ ...unitBody, sizes: [] })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${siteId}/units`)
          .set(bearer(token))
          .send({ ...unitBody, format: 'video' })
      ).status,
    ).toBe(400);
    const video = await request(app)
      .post(`/api/v1/publisher/sites/${siteId}/units`)
      .set(bearer(token))
      .send({
        name: 'In article',
        format: 'video',
        placement: 'in_content',
        noFill: { behavior: 'fallback_html', fallbackHtml: '<p>Hi</p>' },
      });
    expect(
      (
        await request(app)
          .put(`/api/v1/publisher/units/${unit.id as string}`)
          .set(bearer(token))
          .send({ name: 'Sidebar', format: 'video', placement: 'sidebar' })
      ).status,
    ).toBe(400);
    expect(video.body.data).toMatchObject({
      format: 'video',
      sizes: [],
      noFill: { behavior: 'fallback_html', fallbackHtml: '<p>Hi</p>' },
    });

    // Edits save (a collapse unit; and fallback HTML is dropped when the behaviour changes).
    const edited = await request(app)
      .put(`/api/v1/publisher/units/${unit.id as string}`)
      .set(bearer(token))
      .send({ ...unitBody, name: 'Sidebar right', placement: 'header' });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ name: 'Sidebar right', placement: 'header' });
    const collapsed = await request(app)
      .put(`/api/v1/publisher/units/${video.body.data.id as string}`)
      .set(bearer(token))
      .send({ name: 'In article', format: 'video', placement: 'in_content' });
    expect(collapsed.status).toBe(200);
    expect(collapsed.body.data.noFill).toEqual({ behavior: 'collapse', fallbackHtml: null });

    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/units/${unit.id as string}/status`)
          .set(bearer(token))
          .send({ status: 'paused' })
      ).body.data.status,
    ).toBe('paused');
    await request(app)
      .post(`/api/v1/publisher/units/${unit.id as string}/status`)
      .set(bearer(token))
      .send({ status: 'archived' });
    expect(
      (await request(app).get(`/api/v1/publisher/sites/${siteId}/units`).set(bearer(token))).body
        .data,
    ).toHaveLength(1);
    expect(
      (
        await request(app)
          .get(`/api/v1/publisher/sites/${siteId}/units?archived=true`)
          .set(bearer(token))
      ).body.data,
    ).toHaveLength(2);
    expect(
      (
        await request(app)
          .put(`/api/v1/publisher/units/${unit.id as string}`)
          .set(bearer(token))
          .send(unitBody)
      ).status,
    ).toBe(400);
    const other = await publisher();
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/units/${video.body.data.id as string}/status`)
          .set(bearer(other.token))
          .send({ status: 'paused' })
      ).status,
    ).toBe(404);
  });
});

describe('brand safety (PUB-05)', () => {
  it('sensitive categories stay blocked unless allowed; advertiser domains are normalised', async () => {
    const { token } = await publisher();
    const siteId = await verifiedSite(token);
    const res = await request(app)
      .put(`/api/v1/publisher/sites/${siteId}/category-rules`)
      .set(bearer(token))
      .send({
        blocked: ['finance', 'gambling'],
        allowedSensitive: ['health-medicine'],
        blockedAdvertiserDomains: ['https://www.Rival.example/shop', 'rival.example'],
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      categoryRules: { blocked: ['finance'], allowedSensitive: ['health-medicine'] },
      blockedAdvertiserDomains: ['rival.example'],
    });
    const notSensitive = await request(app)
      .put(`/api/v1/publisher/sites/${siteId}/category-rules`)
      .set(bearer(token))
      .send({ blocked: [], allowedSensitive: ['news'], blockedAdvertiserDomains: [] });
    expect(notSensitive.status).toBe(400);
  });
});

describe('weekly re-check (PUB-02)', () => {
  it('warns once when verification is lost and clears it when it is back', async () => {
    const { user, token } = await publisher();
    const siteId = await verifiedSite(token);
    pages = {};
    expect(await reverifyAllSites()).toMatchObject({ checked: 1, failing: 1 });
    await reverifyAllSites();
    expect(
      await NotificationModel.countDocuments({
        userId: user._id,
        type: 'publishing.verification_lost',
      }),
    ).toBe(1);
    expect((await SiteModel.findById(siteId).lean())?.verification.failingSince).toBeInstanceOf(
      Date,
    );
    const site = await SiteModel.findById(siteId).lean();
    pages['https://technews.example/'] =
      `<head><meta name="adspherio-site-verification" content="${site!.verification.token}"></head>`;
    expect(await reverifyAllSites()).toMatchObject({ failing: 0, restored: 1 });
    expect((await SiteModel.findById(siteId).lean())?.verification.failingSince).toBeUndefined();
  });
});

describe('categories (ADM-06)', () => {
  it('adds, edits, turns off; a used category cannot be deleted', async () => {
    const adminToken = await admin();
    const created = await request(app)
      .post('/api/v1/admin/categories')
      .set(bearer(adminToken))
      .send({ name: 'Pets & Animals', sensitive: false });
    expect(created.body.data).toMatchObject({ slug: 'pets-animals', active: true });
    expect(
      (
        await request(app)
          .post('/api/v1/admin/categories')
          .set(bearer(adminToken))
          .send({ name: 'Pets & Animals' })
      ).status,
    ).toBe(409);
    const id = created.body.data.id as string;
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/categories/${id}`)
          .set(bearer(adminToken))
          .send({ sensitive: true, name: 'Pets' })
      ).body.data,
    ).toMatchObject({ name: 'Pets', sensitive: true, slug: 'pets-animals' });
    expect(
      (await request(app).delete(`/api/v1/admin/categories/${id}`).set(bearer(adminToken))).status,
    ).toBe(204);

    const { token } = await publisher();
    await verifiedSite(token);
    const tech = await CategoryModel.findOne({ slug: 'technology' }).lean();
    const used = await request(app)
      .delete(`/api/v1/admin/categories/${tech!._id.toString()}`)
      .set(bearer(adminToken));
    expect(used.status).toBe(409);
    expect(used.body.error.message).toMatch(/Turn it off instead/);
    await request(app)
      .patch(`/api/v1/admin/categories/${tech!._id.toString()}`)
      .set(bearer(adminToken))
      .send({ active: false });
    const list = await request(app).get('/api/v1/categories').set(bearer(token));
    expect(list.body.data.map((category: { slug: string }) => category.slug)).not.toContain(
      'technology',
    );
  });
});
