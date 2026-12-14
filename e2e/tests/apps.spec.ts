/**
 * Publisher apps and the SDK ad flow (M13, plan 15 Part B Batch 5 step 2), on the local stack:
 * - a publisher adds an Android app from its Google Play link: the store page, the icon and the
 *   developer website come from fixture pages this spec serves (STORE_LOOKUP_DEV_ORIGIN)
 * - the publisher proves ownership with our line in app-ads.txt on the developer domain from the
 *   store (SITE_CHECK_DEV_ORIGIN), and an admin approves the app
 * - the publisher creates a banner and an image interstitial unit; the code dialog shows the
 *   Gradle and Kotlin snippets with the app and unit ids and never the app key
 * - a signed fake SDK client gets a paid ad for the new app, then sends init → request →
 *   rendered → viewable → click for the demo Android app (db:seed:apps): the viewable is billed
 *   (CPM), the click is valid and lands on the advertiser's page
 * - after the rollup the publisher's report shows the demo app under "Apps" with its earnings
 *
 * Store lookups: the API reads STORE_LOOKUP_DEV_ORIGIN at start. When apps/api/.env sets it to
 * this spec's fixture server (http://127.0.0.1:4599) or E2E_STORE_LOOKUP=fixtures, the app is added
 * through the "Add app" dialog. Otherwise the dialog's look-up would call the real Google Play, so
 * the app is added by the API's own `createApp()` (the same service, store lookup and icon copy)
 * run with tsx against the same fixture pages, and the test says so in an annotation.
 *
 * At the end the new app's units are archived. The app itself stays (approved, no units).
 */
import { createServer, type Server } from 'node:http';

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { ObjectId } from 'mongodb';

import {
  DEMO,
  DEMO_PASSWORD,
  FakeSdk,
  PHONE_BROWSER_UA,
  apiEnvValue,
  closeDb,
  db,
  decodeAdToken,
  eventually,
  forgetRepeatClicks,
  imagePng,
  istToday,
  login,
  loginAsAdmin,
  moveLoginsAway,
  runApiCode,
  signalServingChanged,
  sleep,
} from '../helpers';

const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
/** Package names start with a letter; the run id may not. */
const PACKAGE = `com.e2eapps.r${RUN}`;
const STORE_LINK = `https://play.google.com/store/apps/details?id=${PACKAGE}`;
const APP_NAME = `Chai Tracker ${RUN}`;
const DEVELOPER = 'E2E Apps Studio';
const DEV_DOMAIN = `e2e-apps-${RUN}.example`;
const BANNER_UNIT = `E2E app banner ${RUN}`;
const INTER_UNIT = `E2E app interstitial ${RUN}`;
/** The fixture server: the API's site checks and (when configured) its store lookups. */
const FIXTURE_PORT = Number(process.env.E2E_SITE_CHECK_PORT ?? 4599);
const FIXTURE_ORIGIN = `http://127.0.0.1:${String(FIXTURE_PORT)}`;
const ADS_TXT_DOMAIN = apiEnvValue('ADS_TXT_DOMAIN') ?? 'adspherio.com';
const storeOrigin = apiEnvValue('STORE_LOOKUP_DEV_ORIGIN')?.replace('localhost', '127.0.0.1');
const LOOKUP_FIXTURES =
  process.env.E2E_STORE_LOOKUP === 'fixtures' || storeOrigin === FIXTURE_ORIGIN;
/** The demo Android app and its banner unit (apps/api/src/seeds/demo.ts, `db:seed:apps`). */
const DEMO_APP = 'demo-android-app';
const DEMO_BANNER = 'demo-and-banner';
const DEMO_BUNDLE = 'com.adspherio.sample';
const APP_CAMPAIGN = 'Diwali Sale – Apps';

test.describe.configure({ mode: 'serial' });
test.setTimeout(8 * 60_000);

interface SiteDoc {
  _id: ObjectId;
  publicId: string;
  name: string;
  status: string;
  domain?: string;
  verification: { method?: string; verifiedAt?: Date };
  adsTxt?: { status: string };
  app?: {
    platform: string;
    storeId: string;
    bundleId?: string;
    storeStatus: string;
    iconUrl?: string;
    developerName?: string;
  };
}
interface UnitDoc {
  _id: ObjectId;
  publicId: string;
  name: string;
  status: string;
  format: string;
  sizes: { width: number; height: number }[];
  interstitial?: { minIntervalSeconds: number };
}
interface EventDoc {
  type: string;
  billable: boolean;
  costMicros: number;
  pricingModel?: string;
  invalidReason?: string;
  device?: string;
  os?: string;
}
/** The fields of the publisher's app list the tests read (GET /publisher/apps). */
interface AppRow {
  id: string;
  publicId: string;
  keys: { id: string; key: string }[];
}

const sites = async () => (await db()).collection<SiteDoc>('sites');
const ourApp = async () =>
  (await sites()).findOne({ kind: 'app', 'app.platform': 'android', 'app.storeId': PACKAGE });
const units = async () => (await db()).collection<UnitDoc>('adUnits');
const publisherId = async () =>
  (await (await db()).collection('users').findOne({ email: DEMO.publisher }))?._id as ObjectId;
const sellerId = async () =>
  String(
    (await (await db()).collection('publisherProfiles').findOne({ userId: await publisherId() }))
      ?.sellerId ?? '',
  );

let fixtures: Server | undefined;
let iconPng: Buffer | undefined;
/** Store requests the fixture server answered (to tell which lookups really used it). */
const storeHits: string[] = [];

/** A Google Play page for our package (schema.org data and the "Website" link, as Play has). */
function playPage(): string {
  return `<!doctype html><html><head>
<meta property="og:title" content="${APP_NAME} - Apps on Google Play">
<meta property="og:image" content="https://play-lh.googleusercontent.com/e2e-icon-${RUN}=w240">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"${APP_NAME}","image":"https://play-lh.googleusercontent.com/e2e-icon-${RUN}","applicationCategory":"NEWS_AND_MAGAZINES","author":{"@type":"Organization","name":"${DEVELOPER}","url":"https://play.google.com/store/apps/dev?id=1"}}</script>
</head><body><h1><span>${APP_NAME}</span></h1>
<div>App support</div><a href="https://www.${DEV_DOMAIN}/" target="_blank"><div>Website</div></a>
</body></html>`;
}

test.beforeAll(async ({ browser }) => {
  iconPng = await imagePng(browser, 256, 256, '#1d6b4f', 'CT');
  fixtures = createServer((req, res) => {
    void (async () => {
      const store = String(req.headers['x-adspherio-store'] ?? '');
      const site = String(req.headers['x-adspherio-site'] ?? '');
      const url = new URL(req.url ?? '/', FIXTURE_ORIGIN);
      if (store) storeHits.push(`${store}${url.pathname}`);
      if (store === 'play.google.com' && url.searchParams.get('id') === PACKAGE) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(playPage());
      } else if (store === 'play-lh.googleusercontent.com' && url.pathname.includes(RUN)) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(iconPng);
      } else if (
        [DEV_DOMAIN, `www.${DEV_DOMAIN}`].includes(site) &&
        url.pathname === '/app-ads.txt'
      ) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`# app-ads.txt of ${DEV_DOMAIN}\n${ADS_TXT_DOMAIN}, ${await sellerId()}, DIRECT\n`);
      } else {
        res.writeHead(404);
        res.end();
      }
    })();
  });
  await new Promise<void>((resolve) => fixtures?.listen(FIXTURE_PORT, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  const app = await ourApp();
  if (app)
    await (
      await units()
    ).updateMany(
      { siteId: app._id, status: { $ne: 'archived' } },
      { $set: { status: 'archived', updatedAt: new Date() } },
    );
  await new Promise((resolve) => fixtures?.close(resolve));
  await publisher?.close();
  await closeDb();
});

/** One logged-in publisher for the whole file (the login limit is 20 per IP per 15 minutes). */
let publisher: BrowserContext | undefined;
async function publisherPage(browser: Browser): Promise<Page> {
  if (!publisher) {
    publisher = await browser.newContext();
    await login(await publisher.newPage(), DEMO.publisher, DEMO_PASSWORD);
  }
  return publisher.pages()[0] ?? publisher.newPage();
}

test('the publisher adds an Android app from its Google Play link', async ({ browser }) => {
  const page = await publisherPage(browser);
  await page.goto('/publisher/apps');
  await expect(page.getByRole('heading', { name: 'Apps', exact: true })).toBeVisible();

  // A link that is not a store link is refused in the dialog, before any lookup.
  await page.getByRole('button', { name: 'Add app' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add an app' });
  await dialog.getByLabel('Store link').fill('my app');
  await dialog.getByRole('button', { name: 'Look up' }).click();
  await expect(dialog.getByText(/Paste a Google Play or App Store link/)).toBeVisible();

  const addedNow = !(await ourApp());
  if (addedNow) {
    if (LOOKUP_FIXTURES) {
      await dialog.getByLabel('Store link').fill(STORE_LINK);
      await dialog.getByRole('button', { name: 'Look up' }).click();
      const preview = dialog.getByRole('region', { name: 'From the store' });
      await expect(preview.getByText(APP_NAME)).toBeVisible();
      await expect(preview.getByText(DEVELOPER, { exact: false })).toBeVisible();
      await expect(preview.getByText(`https://${DEV_DOMAIN}/app-ads.txt`)).toBeVisible();
      await dialog.getByRole('radio', { name: 'No' }).check();
      // NEWS_AND_MAGAZINES suggests the News topic.
      await expect(dialog.getByText('Suggested from the store genre')).toBeVisible();
      await dialog.getByRole('button', { name: 'Add app' }).click();
      await expect(page.getByText(`${APP_NAME} added`)).toBeVisible();
    } else {
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      test.info().annotations.push({
        type: 'store lookup',
        description:
          'The running API has no STORE_LOOKUP_DEV_ORIGIN, so the dialog would call the real Google Play: the app was added by createApp() with tsx against the fixture pages instead.',
      });
      await runApiCode(
        [
          "import { connectDb, disconnectDb } from '@/lib/db';",
          "import { env } from '@/config/env';",
          "import { createApp } from '@/modules/sites/app.service';",
          'await connectDb(env.MONGODB_URI, 3);',
          `await createApp('${String(await publisherId())}',`,
          `  { store: '${STORE_LINK}', primaryCategory: 'news', language: 'en', forChildren: false },`,
          "  { actorRole: 'publisher', ip: '127.0.0.1', ipHash: 'e2e', userAgent: 'e2e' });",
          'await disconnectDb();',
          'process.exit(0);',
        ],
        { STORE_LOOKUP_DEV_ORIGIN: FIXTURE_ORIGIN },
      );
      expect(storeHits.some((hit) => hit.startsWith('play.google.com'))).toBe(true);
    }
  }

  const app = await ourApp();
  expect(app).toMatchObject({
    name: APP_NAME,
    domain: DEV_DOMAIN,
    app: { bundleId: PACKAGE, storeStatus: 'live', developerName: DEVELOPER },
  });
  // The icon was copied to our storage, never hotlinked.
  expect(app?.app?.iconUrl).toMatch(/\/apps\/icons\/\d{4}\/\d{2}\/[\w-]+\.png$/);
  expect(app?.app?.iconUrl).not.toContain('googleusercontent');

  await page.goto(`/publisher/apps/${String(app?._id)}`);
  await expect(page.getByRole('heading', { name: APP_NAME })).toBeVisible();
  // A rerun (E2E_RUN) finds the app verified or approved already.
  if (addedNow) {
    expect(app?.status).toBe('pending_verification');
    await expect(page.getByText('Prove this app is yours')).toBeVisible();
  }
});

test('the publisher proves ownership with app-ads.txt', async ({ browser }) => {
  const app = await ourApp();
  test.skip(!app, 'Needs the app from the step before');
  const page = await publisherPage(browser);
  await page.goto(`/publisher/apps/${String(app?._id)}?tab=ownership`);
  const line = `${ADS_TXT_DOMAIN}, ${await sellerId()}, DIRECT`;
  await expect(page.getByText(line, { exact: true })).toBeVisible();
  await expect(page.getByText(`https://${DEV_DOMAIN}/app-ads.txt`, { exact: true })).toBeVisible();
  if (app?.status === 'pending_verification') {
    await page.getByRole('button', { name: 'Check now' }).click();
    // The result alert (the card's badge says "Line found" too).
    await expect(page.getByRole('paragraph').filter({ hasText: /^Line found$/ })).toBeVisible();
    await expect(page.getByText(/Our team now reviews your app/)).toBeVisible();
  }
  expect(await ourApp()).toMatchObject({
    verification: { method: 'app_ads_txt' },
    adsTxt: { status: 'found' },
  });
  expect(['pending_approval', 'approved']).toContain((await ourApp())?.status);
});

test('an admin reviews the store details and approves the app', async ({ page }) => {
  const app = await ourApp();
  test.skip(!app?.verification.verifiedAt, 'Needs the verified app from the step before');
  if (app?.status === 'approved') return;
  await loginAsAdmin(page);
  await page.goto(`/admin/sites/${String(app?._id)}`);
  await expect(page.getByRole('heading', { name: APP_NAME })).toBeVisible();
  const row = (label: string) =>
    page
      .locator('div')
      .filter({ has: page.getByText(label, { exact: true }) })
      .last();
  await expect(row('Package name')).toContainText(PACKAGE);
  await expect(row('Bundle id')).toContainText(PACKAGE);
  await expect(row('Developer domain (app-ads.txt)')).toContainText(DEV_DOMAIN);
  await expect(row('Developer')).toContainText(DEVELOPER);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page
    .locator('[role=alertdialog], [role=dialog]')
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByText('App approved')).toBeVisible();
  await eventually(
    async () => (await sites()).findOne({ _id: app?._id, status: 'approved' }),
    15_000,
    'the app to be approved',
  );
});

/** Creates an app unit through the dialog and returns the code dialog. */
async function createUnit(page: Page, name: string, type: 'Banner' | 'Interstitial') {
  await page.getByRole('button', { name: 'New ad unit' }).click();
  const dialog = page.getByRole('dialog', { name: 'New ad unit' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('radio', { name: new RegExp(`^${type}`) }).check();
  if (type === 'Interstitial') await dialog.getByRole('radio', { name: /^Image/ }).check();
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await expect(page.getByText('Ad unit created')).toBeVisible();
  const code = page.getByRole('dialog', { name: 'Add the SDK to your app' });
  await expect(code).toBeVisible();
  return code;
}

test('the publisher creates app units and copies the SDK code', async ({ browser }) => {
  const app = await ourApp();
  test.skip(app?.status !== 'approved', 'Needs the approved app from the step before');
  const page = await publisherPage(browser);
  // The key is in the app list answer (the "SDK and keys" tab shows it); it must not be in the
  // unit snippets.
  const list = page.waitForResponse((res) => /\/api\/v1\/publisher\/apps$/.test(res.url()));
  await page.goto('/publisher/apps');
  const rows = ((await (await list).json()) as { data: AppRow[] }).data;
  const key = rows.find((row) => row.publicId === app?.publicId)?.keys[0]?.key ?? '';
  expect(key.length).toBeGreaterThan(30);

  const all = await units();
  // A rerun (E2E_RUN) uses the units the earlier run archived at its end.
  if (process.env.E2E_RUN)
    await all.updateMany(
      { siteId: app?._id, name: { $in: [BANNER_UNIT, INTER_UNIT] }, status: 'archived' },
      { $set: { status: 'active', updatedAt: new Date() } },
    );
  await page.goto(`/publisher/apps/${String(app?._id)}?tab=units`);
  if (!(await all.findOne({ siteId: app?._id, name: BANNER_UNIT }))) {
    const code = await createUnit(page, BANNER_UNIT, 'Banner');
    const unit = await all.findOne({ siteId: app?._id, name: BANNER_UNIT });
    expect(unit).toMatchObject({ format: 'banner', sizes: [{ width: 320, height: 50 }] });
    await expect(code.getByText('implementation("com.adspherio:sdk:')).toBeVisible();
    await code.getByRole('tab', { name: 'Kotlin' }).click();
    await expect(
      code.getByText(`Adspherio.initialize(this, "${String(app?.publicId)}"`),
    ).toBeVisible();
    await expect(
      code.getByText(`BannerView(this, "${String(unit?.publicId)}", AdSize.BANNER_320x50)`),
    ).toBeVisible();
    await expect(code.getByText('YOUR_APP_KEY').first()).toBeVisible();
    expect(await code.innerText()).not.toContain(key);
    // Android apps get only the Android tabs.
    await expect(code.getByRole('tab', { name: 'Swift' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(code).toBeHidden();
  }
  if (!(await all.findOne({ siteId: app?._id, name: INTER_UNIT }))) {
    const code = await createUnit(page, INTER_UNIT, 'Interstitial');
    const unit = await all.findOne({ siteId: app?._id, name: INTER_UNIT });
    expect(unit?.interstitial?.minIntervalSeconds).toBe(60);
    expect(
      unit?.sizes.map((size) => `${String(size.width)}x${String(size.height)}`).sort(),
    ).toEqual(['1024x768', '320x480', '480x320', '768x1024']);
    await code.getByRole('tab', { name: 'Kotlin' }).click();
    await expect(
      code.getByText(`InterstitialAd.load(this, "${String(unit?.publicId)}"`),
    ).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await expect(page.getByRole('row').filter({ hasText: BANNER_UNIT })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: INTER_UNIT })).toBeVisible();

  // The new app gets paid ads at once (the app-only Diwali campaign has no placement rules).
  const banner = await all.findOne({ siteId: app?._id, name: BANNER_UNIT });
  await moveLoginsAway(await publisherId());
  const sdk = new FakeSdk({ id: String(app?.publicId), key, bundle: PACKAGE, platform: 'android' });
  // The ad server answers from its snapshot; the first call after a change may still use the old
  // one (see the report), so the init is retried for a few seconds.
  await eventually(async () => ((await sdk.init()).body as { ok?: boolean }).ok, 20_000, 'init');
  await signalServingChanged();
  const answer = await eventually(
    async () => {
      const next = await sdk.request(String(banner?.publicId));
      return next.fill ? next : null;
    },
    20_000,
    'a paid ad for the new app',
  );
  expect(answer).toMatchObject({ fill: true, kind: 'paid', format: 'banner' });
  expect(decodeAdToken(String(answer.token)).s).toBe(String(app?._id));
});

let impressionId = '';
/** Viewable impressions of the demo app today in the rollup, before this run's ad. */
let viewableBefore = -1;
async function demoViewableToday(): Promise<number> {
  const site = await (await sites()).findOne({ publicId: DEMO_APP });
  const rows = await (
    await db()
  )
    .collection<{ viewableImpressions: number }>('statsDaily')
    .find({ date: istToday(), siteId: site?._id })
    .toArray();
  return rows.reduce((sum, row) => sum + row.viewableImpressions, 0);
}

test('a signed SDK client: init → request → rendered → viewable → click for the demo Android app', async ({
  browser,
}) => {
  const page = await publisherPage(browser);
  const list = page.waitForResponse((res) => /\/api\/v1\/publisher\/apps$/.test(res.url()));
  await page.goto('/publisher/apps');
  const rows = ((await (await list).json()) as { data: AppRow[] }).data;
  const key = rows.find((row) => row.publicId === DEMO_APP)?.keys[0]?.key;
  test.skip(!key, 'Needs the demo apps (pnpm --filter @adspherio/api db:seed:apps)');

  const database = await db();
  const site = await (await sites()).findOne({ publicId: DEMO_APP });
  const campaign = await database.collection('campaigns').findOne({ name: APP_CAMPAIGN });
  expect(campaign?.status).toBe('active');
  // Not self-traffic (the publisher's logins share this IP) and not a repeat click of earlier
  // local runs from the same IP.
  await moveLoginsAway(await publisherId());
  await forgetRepeatClicks(String(campaign?._id));
  await signalServingChanged();

  const sdk = new FakeSdk({
    id: DEMO_APP,
    key: String(key),
    bundle: DEMO_BUNDLE,
    platform: 'android',
  });
  viewableBefore = await demoViewableToday();
  const init = await eventually(
    async () => {
      const res = await sdk.init();
      return (res.body as { ok?: boolean }).ok ? res : null;
    },
    20_000,
    'init',
  );
  expect(init.status).toBe(200);
  expect(init.body).toMatchObject({ ok: true, v: 1, testOnly: false, minSdkWarning: 'none' });

  const answer = await sdk.request(DEMO_BANNER);
  expect(answer).toMatchObject({ fill: true, kind: 'paid', format: 'banner' });
  expect(answer.banner).toMatchObject({ width: 320, height: 50 });
  const token = decodeAdToken(String(answer.token));
  expect(token).toMatchObject({ s: String(site?._id), c: String(campaign?._id), m: 'cpm' });
  expect(token.o).toBeUndefined();
  impressionId = token.i;

  expect(await sdk.events([[String(answer.token), 'rendered']])).toBe(204);
  // Viewable: 1 s on screen (R12); the server checks the time since the ad was served.
  await sleep(1_500);
  expect(await sdk.events([[String(answer.token), 'viewable']])).toBe(204);
  // A real tap opens the click URL in the phone's browser, more than 1 s after the render.
  await sleep(1_500);
  const click = await fetch(String(answer.clickUrl), {
    redirect: 'manual',
    headers: { 'User-Agent': PHONE_BROWSER_UA },
  });
  expect(click.status).toBe(302);
  expect(click.headers.get('location')).toContain('shreefashion.example/diwali');

  const events = database.collection<EventDoc>('events');
  const stored = await eventually(
    async () => {
      const rows = await events.find({ impressionId }).toArray();
      return rows.length >= 3 ? rows : null;
    },
    60_000,
    'the three events to be stored',
  );
  const byType = Object.fromEntries(stored.map((row) => [row.type, row]));
  const cpmMicros = ((campaign?.bidPaise as number) * 10_000) / 1_000;
  expect(byType.rendered).toMatchObject({ billable: false, costMicros: 0 });
  expect(byType.viewable).toMatchObject({
    billable: true,
    costMicros: cpmMicros,
    pricingModel: 'cpm',
    device: 'mobile',
    os: 'android',
  });
  // A CPM campaign pays for viewable impressions; the click is valid and not billed.
  expect(byType.click).toMatchObject({ billable: false, costMicros: 0 });
  for (const row of stored) expect(row.invalidReason).toBeUndefined();
});

test('after the rollup the publisher report shows the demo app under Apps with earnings', async ({
  browser,
}) => {
  test.skip(!impressionId, 'Needs the billed impression from the step before');
  const site = await (await sites()).findOne({ publicId: DEMO_APP });
  const today = istToday();
  const daily = (await db()).collection<{
    viewableImpressions: number;
    clicks: number;
    publisherRevenueMicros: number;
  }>('statsDaily');
  const appSites = await (
    await sites()
  )
    .find({ kind: 'app', publisherId: await publisherId() })
    .map((row) => row._id)
    .toArray();
  /** The publisher's app totals today, straight from the rollup. */
  const totals = async () => {
    const rows = await daily.find({ date: today, siteId: { $in: appSites } }).toArray();
    return rows.reduce(
      (sum, row) => ({
        viewable: sum.viewable + row.viewableImpressions,
        clicks: sum.clicks + row.clicks,
        earningsMicros: sum.earningsMicros + row.publisherRevenueMicros,
      }),
      { viewable: 0, clicks: 0, earningsMicros: 0 },
    );
  };
  // The rollup runs every minute, for events older than 30 s.
  await eventually(
    async () => (await demoViewableToday()) > viewableBefore,
    240_000,
    'the rollup to count this run’s billed impression',
  );

  const page = await publisherPage(browser);
  const rupees = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  await page.goto(`/publisher/reports?groupBy=channel&from=${today}&to=${today}`);
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
  // The numbers can move while other local traffic is rolled up: compare with a fresh read.
  await expect(async () => {
    await page.reload();
    const expected = await totals();
    const apps = page.getByRole('row').filter({ hasText: /^Apps/ });
    await expect(apps).toBeVisible({ timeout: 5_000 });
    const text = await apps.innerText();
    expect(text).toContain(expected.viewable.toLocaleString('en-IN'));
    expect(text).toContain(rupees.format(expected.earningsMicros / 1_000_000));
    expect(expected.earningsMicros).toBeGreaterThan(0);
  }).toPass({ timeout: 90_000 });

  // Grouped by website or app, the demo app is named with its platform.
  await page.goto(`/publisher/reports?groupBy=site&from=${today}&to=${today}`);
  await expect(
    page.getByRole('row').filter({ hasText: `${String(site?.name)} (Android)` }),
  ).toBeVisible();
});
