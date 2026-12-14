/**
 * Publisher apps in the API (APP-01, APP-02; plan 15 Batch 1): store lookups with iTunes and Play
 * fixtures, icons re-encoded, app-ads.txt from the store's developer domain only, the "done when"
 * (a publisher adds an app, verifies it and an admin approves it), app units with Kotlin and Swift
 * snippets, size rules per kind, keys, the admin fallback, claims, the weekly iOS re-check and
 * sellers.json. Store and website calls are fixtures; icons go to S3 when it is up.
 */
import { randomUUID } from 'node:crypto';

import { Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { Migrator } from '@/db/migrator';
import { decryptField } from '@/lib/crypto';
import { newSellerId } from '@/lib/ids';
import { SafeFetchError, type SafeResponse } from '@/lib/safeFetch';
import { closeStorage, deleteObject, getObjectBuffer } from '@/lib/storage';
import { MIGRATIONS } from '@/migrations';
import { apps as appsMigration } from '@/migrations/20261214-001-apps';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { buildSellersDocument } from '@/modules/sellers/sellers.service';
import { updateSettings, getSettingsGroup } from '@/modules/settings/settings.service';
import { recheckAppStores } from '@/modules/sites/app.service';
import { SiteModel } from '@/modules/sites/site.model';
import {
  hasAdsTxtLine,
  reverifyAllSites,
  setSiteCheckDepsForTests,
} from '@/modules/sites/site.service';
import {
  appAdsTxtDomains,
  appStoreDeveloperUrl,
  cleanText,
  developerDomainOf,
  parsePlayPage,
  setStoreLookupDepsForTests,
} from '@/modules/sites/storeLookup';

import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const s3Up = await isReachable(env.S3_ENDPOINT, 9000);
if (!s3Up) warnSkipped('S3 storage', env.S3_ENDPOINT);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const icons = new Set<string>();

// ---------------------------------------------------------------------------------------------
// Fixtures: the stores and the developers' websites
// ---------------------------------------------------------------------------------------------

/** Store responses by URL (a function gets the URL). */
let store: Record<string, SafeResponse | Error> = {};
/** Website files by URL (app-ads.txt). */
let pages: Record<string, string> = {};
let iconPng: Buffer;

const ok = (url: string, body: string, bytes?: Buffer): SafeResponse => ({
  status: 200,
  url,
  headers: {},
  body,
  ...(bytes ? { bytes } : {}),
});
const status = (url: string, code: number): SafeResponse => ({
  status: code,
  url,
  headers: {},
  body: '',
});

const ITUNES = (id: string, country = 'in') =>
  `https://itunes.apple.com/lookup?id=${id}&country=${country}`;
const PLAY = (pkg: string) => `https://play.google.com/store/apps/details?id=${pkg}&hl=en&gl=IN`;
const ICON_URL = 'https://is1-ssl.mzstatic.com/image/icon/512x512bb.jpg';

function itunesResult(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    resultCount: 1,
    results: [
      {
        trackName: 'Cricket Live <b>Scores</b>\u0007',
        bundleId: 'com.example.cricketlive',
        artworkUrl512: ICON_URL,
        primaryGenreName: 'Sports',
        genres: ['Sports', 'News'],
        sellerName: 'Example Media Pvt Ltd',
        sellerUrl: 'https://www.cricket-example.in/about',
        ...over,
      },
    ],
  });
}

function playPage(over: { genre?: string; author?: string | null; website?: string } = {}) {
  const author =
    over.author === null
      ? ''
      : `,"author":{"@type":"Organization","name":"Example Games","url":"${over.author ?? 'https://play.google.com/store/apps/dev?id=1'}"}`;
  return `<!doctype html><html><head>
<meta property="og:title" content="Puzzle &amp; Quest - Apps on Google Play">
<meta property="og:image" content="https://play-lh.googleusercontent.com/icon=w240">
<script type="application/ld+json" nonce="x">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"Puzzle &amp; Quest","image":"https://play-lh.googleusercontent.com/icon","applicationCategory":"${over.genre ?? 'GAME_PUZZLE'}"${author}}</script>
</head><body><h1><span>Puzzle &amp; Quest</span></h1>
<div>App support</div><a href="${over.website ?? 'https://m.puzzle-games.example/'}" target="_blank"><div>Website</div></a>
<a href="mailto:dev@puzzle-games.example"><div>Email</div></a></body></html>`;
}

const sellerOf = new Map<string, string>();

beforeAll(async () => {
  await startTestDb();
  iconPng = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 10, g: 90, b: 200 } },
  })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'GPS 19.07N 72.87E' } })
    .toBuffer();
}, 120_000);
afterAll(async () => {
  if (s3Up)
    await Promise.all([...icons].map((key) => deleteObject('public', key).catch(() => undefined)));
  closeStorage();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
  const group = await getSettingsGroup('business');
  await updateSettings(
    'business',
    { version: group.version, values: { ...group.values, appsEnabled: true } },
    ctx,
  );
  store = {
    [ITUNES('1234567890')]: ok(ITUNES('1234567890'), itunesResult()),
    [ICON_URL]: ok(ICON_URL, '', iconPng),
    'https://play-lh.googleusercontent.com/icon': ok('icon', '', iconPng),
    [PLAY('com.puzzle.quest')]: ok(PLAY('com.puzzle.quest'), playPage()),
  };
  pages = {};
  setStoreLookupDepsForTests({
    fetch: (url) => {
      const found = store[url];
      if (found instanceof Error) return Promise.reject(found);
      return Promise.resolve(found ?? status(url, 404));
    },
  });
  setSiteCheckDepsForTests({
    fetchPage: (url: string): Promise<SafeResponse> =>
      url in pages
        ? Promise.resolve(ok(url, pages[url]!))
        : Promise.reject(new SafeFetchError('not found', 'network')),
  });
});
afterEach(() => {
  setStoreLookupDepsForTests(null);
  setSiteCheckDepsForTests(null);
});

async function publisher() {
  const user = await createUser({ role: Role.Publisher });
  const sellerId = newSellerId();
  sellerOf.set(user._id.toString(), sellerId);
  await PublisherProfileModel.create({
    userId: user._id,
    publisherType: 'business',
    displayName: 'Example Media',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId,
  });
  return { user, sellerId, token: (await startSession(user, ctx)).accessToken };
}

async function admin() {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow -- the well-known RFC test secret
  });
  return (await startSession(user, ctx)).accessToken;
}

const appBody = (over: Record<string, unknown> = {}) => ({
  store: 'https://apps.apple.com/in/app/cricket-live/id1234567890',
  primaryCategory: 'sports',
  language: 'en',
  forChildren: false,
  ...over,
});

async function addApp(token: string, over: Record<string, unknown> = {}) {
  const res = await request(app)
    .post('/api/v1/publisher/apps')
    .set(bearer(token))
    .send(appBody(over));
  const key = (res.body as { data?: { app?: { iconUrl?: string | null } } }).data?.app?.iconUrl;
  if (key) icons.add(key.replace(`${env.PUBLIC_ASSETS_URL}/`, ''));
  return res;
}

// ---------------------------------------------------------------------------------------------
// Store lookups (P5, P6, P8, P9)
// ---------------------------------------------------------------------------------------------

describe('store lookups (plan 15 P5–P9)', () => {
  it('reads the developer domain only from the store, as IAB app-ads.txt says', () => {
    expect(developerDomainOf('https://www.cricket-example.in/about')).toBe('cricket-example.in');
    expect(developerDomainOf('https://m.puzzle-games.example/')).toBe('puzzle-games.example');
    expect(developerDomainOf('https://play.google.com/store/apps/dev?id=1')).toBeNull();
    expect(developerDomainOf('http://192.168.1.1/')).toBeNull();
    expect(developerDomainOf(null)).toBeNull();
    expect(appAdsTxtDomains('apps.studio.example')).toEqual([
      'apps.studio.example',
      'studio.example',
    ]);
    expect(appAdsTxtDomains('studio.co.in')).toEqual(['studio.co.in']);
    expect(appAdsTxtDomains('games.studio.co.in')).toEqual(['games.studio.co.in', 'studio.co.in']);
    expect(appAdsTxtDomains('studio.example')).toEqual(['studio.example']);
  });

  it('parses a Play page: JSON-LD first, the "Website" link for the developer', () => {
    expect(parsePlayPage(playPage())).toMatchObject({
      name: 'Puzzle & Quest',
      icon: 'https://play-lh.googleusercontent.com/icon',
      genre: 'GAME_PUZZLE',
      developerName: 'Example Games',
      developerUrl: 'https://m.puzzle-games.example/',
    });
    // Play changed its page: nothing to read.
    expect(parsePlayPage('<html><body>new layout</body></html>').name).toBeNull();
  });

  it('skips store links for the developer website and keeps looking (review L2)', () => {
    // The JSON-LD author is preferred over the "Website" link.
    expect(parsePlayPage(playPage({ author: 'https://author-studio.example/' })).developerUrl).toBe(
      'https://author-studio.example/',
    );
    // A "Website" link back to a store is skipped; the next one is used.
    const page = playPage({
      author: null,
      website: 'https://play.google.com/store/apps/dev?id=1',
    }).replace(
      '<a href="mailto:',
      '<a href="https://apps.apple.com/in/developer/x"><div>Website</div></a><a href="https://www.real-studio.example/"><div>Website</div></a><a href="mailto:',
    );
    expect(parsePlayPage(page).developerUrl).toBe('https://www.real-studio.example/');
    expect(
      appStoreDeveloperUrl(
        '<a href="https://apps.apple.com/in/developer/id1">Developer Website</a>' +
          '<a href="https://itunes.apple.com/x">Developer Website</a>' +
          '<a href="https://studio.example/support">Developer Website</a>',
      ),
    ).toBe('https://studio.example/support');
    expect(
      appStoreDeveloperUrl('<a href="https://apps.apple.com/x">Developer Website</a>'),
    ).toBeNull();
    expect(developerDomainOf('https://support.apple.com/x')).toBeNull();
  });

  it('app-ads.txt ownership needs DIRECT; a website ads.txt still accepts RESELLER (review L3)', () => {
    const reseller = 'adspherio.com, seller01, RESELLER\n';
    expect(hasAdsTxtLine(reseller, 'seller01')).toBe(true);
    expect(hasAdsTxtLine(reseller, 'seller01', true)).toBe(false);
    expect(hasAdsTxtLine('adspherio.com, SELLER01, direct # us', 'seller01', true)).toBe(true);
  });

  it('cleans store text: entities decoded before tags are removed (review L7)', () => {
    expect(cleanText('Puzzle &amp; Quest <b>Pro</b>', 100)).toBe('Puzzle & Quest Pro');
    expect(cleanText('Hi &lt;script&gt;alert(1)&lt;/script&gt; there', 100)).toBe(
      'Hi alert(1) there',
    );
    expect(cleanText('a&#x3C;img src=x onerror=y&#x3E;b', 100)).toBe('a b');
  });

  it('previews an iOS app with a re-encoded icon, and an Android app from the Play page', async () => {
    const { token } = await publisher();
    const ios = await request(app)
      .post('/api/v1/publisher/apps/lookup')
      .set(bearer(token))
      .send({ store: 'https://apps.apple.com/in/app/cricket-live/id1234567890' });
    expect(ios.status).toBe(200);
    expect(ios.body.data).toMatchObject({
      platform: 'ios',
      storeId: '1234567890',
      storeStatus: 'live',
      name: 'Cricket Live Scores',
      bundleId: 'com.example.cricketlive',
      developerDomain: 'cricket-example.in',
      storeGenre: 'Sports',
      suggestedCategory: 'sports',
      forChildren: false,
      alreadyAdded: false,
    });
    const png = Buffer.from(
      String(ios.body.data.iconDataUrl).replace('data:image/png;base64,', ''),
      'base64',
    );
    const meta = await sharp(png).metadata();
    expect(meta).toMatchObject({ format: 'png', width: 128, height: 128 });
    expect(meta.exif).toBeUndefined();

    const android = await request(app)
      .post('/api/v1/publisher/apps/lookup')
      .set(bearer(token))
      .send({ store: 'https://play.google.com/store/apps/details?id=com.puzzle.quest' });
    expect(android.body.data).toMatchObject({
      platform: 'android',
      bundleId: 'com.puzzle.quest',
      name: 'Puzzle & Quest',
      developerDomain: 'puzzle-games.example',
      suggestedCategory: 'games',
    });
    const bad = await request(app)
      .post('/api/v1/publisher/apps/lookup')
      .set(bearer(token))
      .send({ store: 'https://example.com/my-app' });
    expect(bad.status).toBe(400);
  });

  it('reads the developer website from the App Store page when iTunes has none', async () => {
    store[ITUNES('1234567890')] = ok('x', itunesResult({ sellerUrl: undefined }));
    store['https://apps.apple.com/in/app/id1234567890'] = ok(
      'x',
      '<a class="link icon" href="https://studio.example/support">Developer Website</a>',
    );
    const { token } = await publisher();
    const res = await request(app)
      .post('/api/v1/publisher/apps/lookup')
      .set(bearer(token))
      .send({ store: '1234567890' });
    expect(res.body.data.developerDomain).toBe('studio.example');

    // A sellerUrl that is a store link is not used: the App Store page is read instead (L2).
    store[ITUNES('1234567890')] = ok(
      'x',
      itunesResult({ sellerUrl: 'https://apps.apple.com/in/developer/id9' }),
    );
    const again = await request(app)
      .post('/api/v1/publisher/apps/lookup')
      .set(bearer(token))
      .send({ store: '1234567890' });
    expect(again.body.data.developerDomain).toBe('studio.example');
  });

  it('refuses removed apps and apps for children; asks for the name when Play cannot be read', async () => {
    const { token } = await publisher();
    store[ITUNES('1234567890')] = ok('x', JSON.stringify({ resultCount: 0, results: [] }));
    store[ITUNES('1234567890', 'us')] = ok('x', JSON.stringify({ resultCount: 0, results: [] }));
    const removed = await addApp(token);
    expect(removed.status).toBe(400);
    expect(removed.body.error.message).toMatch(/could not find this app/);

    store[PLAY('com.kids.abc')] = ok('x', playPage({ genre: 'FAMILY_EDUCATION' }));
    const kids = await addApp(token, { store: 'com.kids.abc' });
    expect(kids.status).toBe(400);
    expect(kids.body.error.message).toMatch(/children/);
    expect((await addApp(token, { forChildren: true })).status).toBe(400);
    expect((await addApp(token, { primaryCategory: 'kids-family' })).status).toBe(400);

    // Play changed its page (P9): saved as unknown with the typed name, no domain yet.
    store[PLAY('com.unread.app')] = ok('x', '<html>new layout</html>');
    expect((await addApp(token, { store: 'com.unread.app' })).status).toBe(400);
    const unread = await addApp(token, { store: 'com.unread.app', name: 'Unread App' });
    expect(unread.status).toBe(201);
    expect(unread.body.data).toMatchObject({
      kind: 'app',
      name: 'Unread App',
      domain: '',
      app: { platform: 'android', bundleId: 'com.unread.app', storeStatus: 'unknown' },
    });
    // No developer website: verification says so, nothing breaks.
    const verify = await request(app)
      .post(`/api/v1/publisher/apps/${String(unread.body.data.id)}/verify`)
      .set(bearer(token));
    expect(verify.body.data).toMatchObject({ ok: false, method: 'app_ads_txt' });
    expect(verify.body.data.message).toMatch(/no developer website/);
  });

  it('refuses adding apps while apps are switched off', async () => {
    const group = await getSettingsGroup('business');
    await updateSettings(
      'business',
      { version: group.version, values: { ...group.values, appsEnabled: false } },
      ctx,
    );
    const { token } = await publisher();
    const res = await addApp(token);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/not available/);
    expect((await request(app).get('/api/v1/public/config')).body.data.appsEnabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The APP-01 "done when" and app-ads.txt (P7, P10, P11)
// ---------------------------------------------------------------------------------------------

describe('add, verify and approve an app (APP-01 done when)', () => {
  it('a publisher adds an app, verifies it through app-ads.txt and an admin approves it', async () => {
    const { token, sellerId } = await publisher();
    const adminToken = await admin();
    const added = await addApp(token);
    expect(added.status).toBe(201);
    const appInfo = added.body.data;
    expect(appInfo).toMatchObject({
      kind: 'app',
      name: 'Cricket Live Scores',
      domain: 'cricket-example.in',
      status: 'pending_verification',
      adsTxt: { line: `adspherio.com, ${sellerId}, DIRECT` },
      app: {
        platform: 'ios',
        storeId: '1234567890',
        bundleId: 'com.example.cricketlive',
        storeStatus: 'live',
        developerName: 'Example Media Pvt Ltd',
        shareLocation: false,
      },
    });
    expect(appInfo.keys).toHaveLength(1);
    expect(appInfo.keys[0].key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (s3Up) {
      expect(appInfo.app.iconUrl).toMatch(/\/apps\/icons\/\d{4}\/\d{2}\/[\w-]+\.png$/);
      const key = String(appInfo.app.iconUrl).replace(`${env.PUBLIC_ASSETS_URL}/`, '');
      expect(await sharp(await getObjectBuffer('public', key)).metadata()).toMatchObject({
        format: 'png',
        width: 128,
      });
    }
    // The key is stored encrypted, and never in the audit log.
    const stored = await SiteModel.findById(appInfo.id).lean();
    expect(stored!.app!.keys[0]!.keyEnc).not.toContain(appInfo.keys[0].key);
    expect(decryptField(stored!.app!.keys[0]!.keyEnc)).toBe(appInfo.keys[0].key);
    const audits = await AuditLogModel.find({ targetId: stored!._id }).lean();
    expect(JSON.stringify(audits)).not.toContain(appInfo.keys[0].key);
    // Apps are not in the website list; the app list has it.
    expect(
      (await request(app).get('/api/v1/publisher/sites').set(bearer(token))).body.data,
    ).toEqual([]);
    expect(
      (await request(app).get('/api/v1/publisher/apps').set(bearer(token))).body.data,
    ).toHaveLength(1);
    // The same app twice is refused.
    expect((await addApp(token, { store: 'id1234567890' })).status).toBe(409);

    // app-ads.txt missing, then with another seller id, then right (on the parent domain too).
    const verify = () =>
      request(app)
        .post(`/api/v1/publisher/apps/${String(appInfo.id)}/verify`)
        .set(bearer(token));
    pages['https://cricket-example.in/app-ads.txt'] = '# nothing yet\n';
    let res = await verify();
    expect(res.body.data).toMatchObject({ ok: false, site: { status: 'pending_verification' } });
    expect(res.body.data.message).toContain(`adspherio.com, ${sellerId}, DIRECT`);
    pages['https://cricket-example.in/app-ads.txt'] = 'adspherio.com, someoneelse01, DIRECT\n';
    expect((await verify()).body.data.ok).toBe(false);
    // RESELLER does not prove ownership of an app (security review L3).
    pages['https://cricket-example.in/app-ads.txt'] = `adspherio.com, ${sellerId}, RESELLER\n`;
    expect((await verify()).body.data).toMatchObject({
      ok: false,
      site: { status: 'pending_verification' },
    });
    pages['https://cricket-example.in/app-ads.txt'] =
      `google.com, pub-1, DIRECT\nadspherio.com, ${sellerId}, DIRECT # us\n`;
    res = await verify();
    expect(res.body.data).toMatchObject({
      ok: true,
      method: 'app_ads_txt',
      site: { status: 'pending_approval', adsTxt: { status: 'found' } },
    });
    // A website's verify route cannot be used for apps, nor app-ads.txt for websites.
    expect(
      (
        await request(app)
          .post(`/api/v1/publisher/sites/${String(appInfo.id)}/verify`)
          .set(bearer(token))
          .send({ method: 'meta_tag' })
      ).status,
    ).toBe(400);

    expect(
      await NotificationModel.countDocuments({ type: 'admin.site_review_needed' }),
    ).toBeGreaterThan(0);
    const list = await request(app).get('/api/v1/admin/sites?kind=app').set(bearer(adminToken));
    expect(list.body.data.map((item: { id: string }) => item.id)).toEqual([appInfo.id]);
    expect(
      (await request(app).get('/api/v1/admin/sites?kind=web').set(bearer(adminToken))).body.data,
    ).toEqual([]);
    const detail = await request(app)
      .get(`/api/v1/admin/sites/${String(appInfo.id)}`)
      .set(bearer(adminToken));
    expect(detail.body.data.site).toMatchObject({ kind: 'app', app: { storeId: '1234567890' } });
    expect(detail.body.data.site.keys).toBeUndefined();
    expect(JSON.stringify(detail.body.data)).not.toContain(appInfo.keys[0].key);
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/sites/${String(appInfo.id)}/approve`)
          .set(bearer(adminToken))
      ).status,
    ).toBe(204);
    const approved = await request(app)
      .get(`/api/v1/publisher/apps/${String(appInfo.id)}`)
      .set(bearer(token));
    expect(approved.body.data.status).toBe('approved');
    const notice = await NotificationModel.findOne({ type: 'publishing.site_approved' }).lean();
    expect(notice).toMatchObject({
      title: 'Cricket Live Scores (iOS) is approved',
      link: `/publisher/apps/${String(appInfo.id)}`,
    });

    // sellers.json: an app-only publisher appears with the developer domain (P14).
    const sellers = await buildSellersDocument();
    expect(sellers.sellers).toEqual([
      expect.objectContaining({ seller_id: sellerId, domain: 'cricket-example.in' }),
    ]);

    // The weekly re-check covers app-ads.txt (P13).
    delete pages['https://cricket-example.in/app-ads.txt'];
    pages['https://cricket-example.in/app-ads.txt'] = 'nothing';
    expect(await reverifyAllSites()).toMatchObject({ checked: 1, failing: 1 });
    expect(
      await NotificationModel.findOne({ type: 'publishing.verification_lost' }).lean(),
    ).toMatchObject({ link: `/publisher/apps/${String(appInfo.id)}` });
  });

  it('shows admins other claims of the same app, and lets them set the developer domain (P9)', async () => {
    const first = await publisher();
    const second = await publisher();
    const a = await addApp(first.token);
    store[PLAY('com.unread.app')] = ok('x', '<html></html>');
    const b = await addApp(second.token);
    expect(b.status).toBe(201);
    const adminToken = await admin();
    const detail = await request(app)
      .get(`/api/v1/admin/sites/${String(b.body.data.id)}`)
      .set(bearer(adminToken));
    expect(detail.body.data.otherClaims).toEqual([
      expect.objectContaining({ siteId: a.body.data.id, publisherId: first.user._id.toString() }),
    ]);

    const unread = await addApp(second.token, { store: 'com.unread.app', name: 'Unread' });
    const put = (id: string, body: object) =>
      request(app)
        .put(`/api/v1/admin/sites/${id}/developer-domain`)
        .set(bearer(adminToken))
        .send(body);
    // A note is required (security review L1).
    expect((await put(String(unread.body.data.id), { domain: 'x.example' })).status).toBe(400);
    expect(
      (await put(String(unread.body.data.id), { domain: 'x.example', note: 'too short' })).status,
    ).toBe(400);
    // A domain the store listing gives is never overridden by hand.
    expect(
      (
        await put(String(a.body.data.id), {
          domain: 'other.example',
          note: 'Checked the Play page by hand',
        })
      ).status,
    ).toBe(400);
    // An app verified and approved earlier goes back to pending verification on a new domain.
    await SiteModel.updateOne(
      { _id: unread.body.data.id },
      {
        $set: {
          status: 'approved',
          domain: 'old-studio.example',
          'verification.verifiedAt': new Date(),
          'verification.lastCheckOk': true,
        },
      },
    );
    const res = await request(app)
      .put(`/api/v1/admin/sites/${String(unread.body.data.id)}/developer-domain`)
      .set(bearer(adminToken))
      .send({
        domain: 'https://www.unread-studio.example/',
        note: 'Checked the Play page by hand',
      });
    expect(res.status).toBe(204);
    const moved = (await SiteModel.findById(unread.body.data.id).lean())!;
    expect(moved.domain).toBe('unread-studio.example');
    expect(moved.status).toBe('pending_verification');
    expect(moved.verification.verifiedAt).toBeUndefined();
    expect(moved.verification.lastCheckOk).toBeUndefined();
    expect(moved.statusHistory.at(-1)).toMatchObject({
      status: 'pending_verification',
      reason: 'developer_domain_changed',
    });
    expect(await AuditLogModel.findOne({ action: 'app.developer_domain' }).lean()).toMatchObject({
      note: 'Checked the Play page by hand',
      changes: {
        before: { domain: 'old-studio.example', status: 'approved' },
        after: { domain: 'unread-studio.example', status: 'pending_verification' },
      },
    });
    expect(await AuditLogModel.countDocuments({ action: 'app.developer_domain' })).toBe(1);
    // Websites have no developer domain.
    const site = await SiteModel.create({
      publisherId: second.user._id,
      publicId: 'websiteabc12',
      domain: 'web.example',
      name: 'Web',
      primaryCategory: 'news',
      language: 'en',
      verification: { token: 't' },
    });
    expect(
      (
        await request(app)
          .put(`/api/v1/admin/sites/${site._id.toString()}/developer-domain`)
          .set(bearer(adminToken))
          .send({ domain: 'x.example', note: 'Checked the Play page by hand' })
      ).status,
    ).toBe(400);
  });

  it('updates settings, location sharing, refreshes the store and rotates keys', async () => {
    const { token } = await publisher();
    const added = (await addApp(token)).body.data;
    const id = String(added.id);
    const patch = await request(app)
      .patch(`/api/v1/publisher/apps/${id}`)
      .set(bearer(token))
      .send({ shareLocation: true, primaryCategory: 'news', secondaryCategory: 'sports' });
    expect(patch.body.data).toMatchObject({
      primaryCategory: 'news',
      secondaryCategory: 'sports',
      app: { shareLocation: true },
    });
    // The store's name cannot be typed over.
    expect(
      (
        await request(app)
          .patch(`/api/v1/publisher/apps/${id}`)
          .set(bearer(token))
          .send({ name: 'X' })
      ).status,
    ).toBe(400);

    store[ITUNES('1234567890')] = ok('x', itunesResult({ trackName: 'Cricket Live 2' }));
    const refreshed = await request(app)
      .post(`/api/v1/publisher/apps/${id}/refresh-store`)
      .set(bearer(token));
    expect(refreshed.body.data.name).toBe('Cricket Live 2');

    const oldKey = added.keys[0];
    const two = await request(app).post(`/api/v1/publisher/apps/${id}/keys`).set(bearer(token));
    expect(two.status).toBe(201);
    expect(two.body.data.keys).toHaveLength(2);
    expect(
      (await request(app).post(`/api/v1/publisher/apps/${id}/keys`).set(bearer(token))).status,
    ).toBe(400);
    const revoked = await request(app)
      .delete(`/api/v1/publisher/apps/${id}/keys/${String(oldKey.id)}`)
      .set(bearer(token));
    expect(revoked.body.data.keys.map((key: { id: string }) => key.id)).not.toContain(oldKey.id);
    const last = revoked.body.data.keys[0].id as string;
    expect(
      (await request(app).delete(`/api/v1/publisher/apps/${id}/keys/${last}`).set(bearer(token)))
        .status,
    ).toBe(400);
    expect(await AuditLogModel.countDocuments({ action: 'app.key_create' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'app.key_revoke' })).toBe(1);

    // Another publisher sees nothing.
    const other = await publisher();
    expect(
      (await request(app).get(`/api/v1/publisher/apps/${id}`).set(bearer(other.token))).status,
    ).toBe(404);
    const versions = await request(app)
      .get(`/api/v1/publisher/apps/${id}/sdk-versions`)
      .set(bearer(token));
    expect(versions.body.data).toMatchObject({ platform: 'ios', latest: '1.0.0', versions: [] });
  });

  it('re-checks iOS listings weekly and tells once when an app is gone (P13)', async () => {
    const { token } = await publisher();
    await addApp(token);
    store[PLAY('com.puzzle.quest')] = ok('x', playPage());
    await addApp(token, { store: 'com.puzzle.quest', primaryCategory: 'games' });
    store[ITUNES('1234567890')] = ok('x', JSON.stringify({ resultCount: 0, results: [] }));
    store[ITUNES('1234567890', 'us')] = ok('x', JSON.stringify({ resultCount: 0, results: [] }));
    // Google Play is never read on a schedule.
    store[PLAY('com.puzzle.quest')] = new Error('must not be called');
    expect(await recheckAppStores()).toEqual({ checked: 1, missing: 1 });
    expect(await recheckAppStores()).toEqual({ checked: 1, missing: 1 });
    expect(await NotificationModel.countDocuments({ type: 'publishing.app_store_missing' })).toBe(
      1,
    );
    expect(
      await SiteModel.countDocuments({
        'app.storeStatus': 'not_found',
        status: 'pending_verification',
      }),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// App units (APP-02, U1–U8)
// ---------------------------------------------------------------------------------------------

describe('app units and snippets (APP-02 done when)', () => {
  async function verifiedApp() {
    const { token, sellerId, user } = await publisher();
    const added = (await addApp(token)).body.data;
    pages['https://cricket-example.in/app-ads.txt'] = `adspherio.com, ${sellerId}, DIRECT`;
    await request(app)
      .post(`/api/v1/publisher/apps/${String(added.id)}/verify`)
      .set(bearer(token));
    return { token, user, appId: String(added.id), publicId: String(added.publicId) };
  }
  const unit = (token: string, siteId: string, body: Record<string, unknown>) =>
    request(app)
      .post(`/api/v1/publisher/sites/${siteId}/units`)
      .set(bearer(token))
      .send({ name: 'Unit', placement: 'other', ...body });

  it('creates every kind of app unit with its Kotlin and Swift snippets', async () => {
    const { token, appId, publicId } = await verifiedApp();
    const banner = await unit(token, appId, { format: 'banner', sizes: ['320x50'] });
    expect(banner.status).toBe(201);
    const code = banner.body.data.code;
    expect(code).toMatchObject({ kind: 'app', platform: 'ios' });
    expect(code.gradle).toBe('implementation("com.adspherio:sdk:1.0.0")');
    expect(code.kotlinInit).toContain(`Adspherio.initialize(this, "${publicId}", "YOUR_APP_KEY"`);
    expect(code.kotlinUnit).toContain(
      `BannerView(this, "${String(banner.body.data.publicId)}", AdSize.BANNER_320x50)`,
    );
    expect(code.swiftInit).toContain(`Adspherio.initialize(appId: "${publicId}"`);
    expect(code.swiftUnit).toContain('BannerView(unitId:');
    expect(code.spm).toContain('https://github.com/adspherio/adspherio-ios');
    expect(code.podfile).toContain("pod 'Adspherio'");
    // The key is never in a snippet.
    const keys = (await request(app).get(`/api/v1/publisher/apps/${appId}`).set(bearer(token))).body
      .data.keys as { key: string }[];
    expect(JSON.stringify(code)).not.toContain(keys[0]!.key);

    const inter = await unit(token, appId, {
      format: 'banner',
      interstitial: { minIntervalSeconds: 90 },
    });
    expect(inter.status).toBe(201);
    expect(inter.body.data).toMatchObject({
      sizes: ['320x480', '480x320', '768x1024', '1024x768'],
      interstitial: { minIntervalSeconds: 90 },
    });
    expect(inter.body.data.code.kotlinUnit).toContain('InterstitialAd.load(');
    const interVideo = await unit(token, appId, { format: 'video', interstitial: {} });
    expect(interVideo.body.data.interstitial).toEqual({ minIntervalSeconds: 60 });
    const native = await unit(token, appId, {
      format: 'native',
      native: { layout: 'content_recommendation', count: 3, label: 'ad' },
    });
    expect(native.body.data.native).toMatchObject({ layout: 'in_feed', count: 3, label: 'ad' });
    expect(native.body.data.code.kotlinUnit).toContain('NativeAdLoader(');
    const video = await unit(token, appId, { format: 'video' });
    expect(video.body.data.code.swiftUnit).toContain('VideoAdView(unitId:');
  });

  it('refuses web sizes, in-stream, native CSS and fallbacks on apps, and app sizes on websites', async () => {
    const { token, appId, user } = await verifiedApp();
    expect((await unit(token, appId, { format: 'banner', sizes: ['970x250'] })).status).toBe(400);
    expect(
      (await unit(token, appId, { format: 'banner', sizes: ['320x50'], interstitial: {} })).status,
    ).toBe(400);
    expect(
      (await unit(token, appId, { format: 'video', video: { placement: 'instream' } })).status,
    ).toBe(400);
    expect(
      (
        await unit(token, appId, {
          format: 'native',
          native: { layout: 'in_feed', css: '.adsp-card{color:red}' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await unit(token, appId, {
          format: 'banner',
          sizes: ['320x50'],
          noFill: { behavior: 'fallback_html', fallbackHtml: '<b>x</b>' },
        })
      ).status,
    ).toBe(400);
    // A website cannot use the app-only sizes or interstitials.
    const site = await SiteModel.create({
      publisherId: user._id,
      publicId: 'websitexyz12',
      domain: 'web.example',
      name: 'Web',
      primaryCategory: 'news',
      language: 'en',
      status: 'approved',
      approvedAt: new Date(),
      verification: { token: 't', verifiedAt: new Date() },
    });
    const webId = site._id.toString();
    const appSize = await unit(token, webId, { format: 'banner', sizes: ['320x480'] });
    expect(appSize.status).toBe(400);
    expect(appSize.body.error.message).toMatch(/only in apps/);
    expect(
      (await unit(token, webId, { format: 'banner', sizes: ['300x250'], interstitial: {} })).status,
    ).toBe(400);
    const web = await unit(token, webId, { format: 'banner', sizes: ['300x250'] });
    expect(web.body.data.code.kind).toBe('web');
    expect(web.body.data.interstitial).toBeNull();
    // An interstitial stays an interstitial.
    const inter = await unit(token, appId, { format: 'banner', interstitial: {} });
    expect(
      (
        await request(app)
          .put(`/api/v1/publisher/units/${String(inter.body.data.id)}`)
          .set(bearer(token))
          .send({ name: 'Renamed', placement: 'other', format: 'banner', interstitial: null })
      ).status,
    ).toBe(400);
    const renamed = await request(app)
      .put(`/api/v1/publisher/units/${String(inter.body.data.id)}`)
      .set(bearer(token))
      .send({ name: 'Renamed', placement: 'other', format: 'banner', sizes: ['320x480'] });
    expect(renamed.body.data).toMatchObject({
      name: 'Renamed',
      interstitial: { minIntervalSeconds: 60 },
      sizes: ['320x480', '480x320', '768x1024', '1024x768'],
    });
  });

  it('the migration marks older sites as websites and replaces the unique index (P4)', async () => {
    const db = mongoose.connection.db!;
    const sites = db.collection('sites');
    for (const name of [
      'publisherId_1_domain_1_web',
      'publisherId_1_app.platform_1_app.storeId_1_app',
      'app.platform_1_app.storeId_1',
    ])
      await sites.dropIndex(name);
    await sites.createIndex(
      { publisherId: 1, domain: 1 },
      { name: 'publisherId_1_domain_1', unique: true },
    );
    await sites.insertOne({
      publisherId: new mongoose.Types.ObjectId(),
      domain: 'old.example',
      publicId: 'oldsite12345',
    });
    await appsMigration.up({ db, client: mongoose.connection.getClient() } as never);
    expect(await sites.findOne({ publicId: 'oldsite12345' })).toMatchObject({ kind: 'web' });
    const names = (await sites.indexes()).map((index) => index.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'publisherId_1_domain_1_web',
        'publisherId_1_app.platform_1_app.storeId_1_app',
        'app.platform_1_app.storeId_1',
      ]),
    );
    expect(names).not.toContain('publisherId_1_domain_1');
    // Running it again changes nothing.
    await appsMigration.up({ db, client: mongoose.connection.getClient() } as never);
  });

  it('keeps the old site unique index out after the migration (P4)', async () => {
    const indexes = await SiteModel.collection.indexes();
    const names = indexes.map((index) => index.name);
    expect(names).toContain('publisherId_1_domain_1_web');
    expect(names).toContain('publisherId_1_app.platform_1_app.storeId_1_app');
    expect(names).not.toContain('publisherId_1_domain_1');
    // Two apps of one publisher without a domain are fine.
    const { token } = await publisher();
    store[PLAY('com.one.app')] = ok('x', '<html></html>');
    store[PLAY('com.two.app')] = ok('x', '<html></html>');
    expect((await addApp(token, { store: 'com.one.app', name: 'One' })).status).toBe(201);
    expect((await addApp(token, { store: 'com.two.app', name: 'Two' })).status).toBe(201);
  });
});
