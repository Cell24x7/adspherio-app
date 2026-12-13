/**
 * Native ads (M12, NAT-01 and NAT-02, plan 14 Part A and Batch 5 step 1), on the local stack:
 * - the demo advertiser makes a native CPM campaign and uploads a native ad (headline, text,
 *   brand, button, a 1200×628 image and a logo drawn by the browser); a wrong-size image is refused
 *   before upload; an admin approves the ad
 * - the demo publisher makes two native units on the demo site: in the feed (with allowed CSS;
 *   CSS that hides or fades the label is refused in the dialog) and a recommended ads row
 * - a visitor on the demo blog page `/native` sees the cards inside the tag's shadow root with the
 *   "Sponsored" label visible and unstyled by the publisher's CSS; `rendered` and `viewable` are
 *   stored (and the viewable billed) per card, and a click lands on the landing page
 * - test cards (`adspherio_test=1`) fill the four places of the recommended row, never stored
 * - with the admin switch `nativeAdsEnabled` off, native units answer "no ad"; on again, they fill
 *
 * The dev database has no other native campaigns, so each answer has one card (one per advertiser,
 * N9) even where the unit asks for more. At the end the campaign is paused, the units archived and
 * the switch is on.
 */
import { randomBytes } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';
import type { ObjectId } from 'mongodb';

import {
  AD_SERVER,
  DEMO,
  DEMO_PASSWORD,
  FEATURE_SWITCHES,
  VISITOR_UA,
  choose,
  closeDb,
  db,
  decodeAdToken,
  eventually,
  featureSwitchOn,
  imagePng,
  login,
  loginAsAdmin,
  moveLoginsAway,
  restoreFeatureSwitch,
  resumeForRerun,
  setFeatureSwitch,
  sleep,
} from '../helpers';

// E2E_RUN reuses the campaign and units of an earlier run (to rerun one step with --grep).
const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const CAMPAIGN = `E2E Native ${RUN}`;
const AD_NAME = `Native card ${RUN}`;
const HEADLINE = `Monsoon jackets ${RUN}`;
const BODY = 'Light, waterproof jackets for weekend treks in the Ghats. Free delivery.';
const BRAND = 'E2E Outdoors';
const CTA = 'Shop now';
const SHOP = `https://shop-native-${RUN}.example`;
const LANDING = `${SHOP}/offer`;
const FEED_UNIT = `E2E native feed ${RUN}`;
const RECS_UNIT = `E2E native recs ${RUN}`;
const RECS_TITLE = 'More from our partners';
const PLAIN_UNIT = `E2E native plain ${RUN}`;
/**
 * Product bug (found here): the unit dialog posts the form schema's output, where an empty title
 * or CSS is `null`, and the API refuses `null` there. Until it is fixed, the units of the main flow
 * fill in both a title and CSS; the last test shows the bug.
 */
const FEED_TITLE = 'Sponsored stories';
const RECS_CSS = '.adsp-heading{text-transform:uppercase;letter-spacing:1px}';
/** Allowed: borders, spacing and a title colour with enough contrast on the page's background. */
const UNIT_CSS =
  '.adsp-card{border:1px solid #e6dccb;padding:12px;border-radius:6px}\n.adsp-title{color:#1d6b4f;font-size:19px}';
const BID_RUPEES = 40;
/** CPM: the bid is per 1,000 viewable impressions, in micros per impression. */
const VIEWABLE_MICROS = (BID_RUPEES * 100 * 10_000) / 1_000;
const LABEL_REFUSED = 'The "Sponsored"/"Ad" label (.adsp-label) cannot be styled';

test.describe.configure({ mode: 'serial' });
test.setTimeout(8 * 60_000);

interface UnitDoc {
  _id: ObjectId;
  publicId: string;
  name: string;
  status: string;
  native?: { layout: string; count: number; label: string; title?: string; css?: string };
}
interface NativeImageDoc {
  size: { width: number; height: number };
  small: { key: string };
}
interface NativeCreativeDoc {
  headline: string;
  body: string;
  brandName: string;
  ctaKey: string;
  image: NativeImageDoc;
  logo: NativeImageDoc;
  squareImage?: NativeImageDoc;
}
interface EventDoc {
  type: string;
  impressionId: string;
  campaignId: ObjectId;
  adUnitId: ObjectId;
  billable: boolean;
  costMicros: number;
  invalidReason?: string;
  ipMismatch?: boolean;
  interest?: string;
  clickId?: string;
}
interface NativeAnswer {
  fill: boolean;
  kind?: string;
  format?: string;
  reason?: string;
  native?: {
    layout: string;
    label: string;
    title: string | null;
    css: string | null;
    ads: { token: string; clickUrl: string; headline: string }[];
  };
}

const findCampaign = async () => (await db()).collection('campaigns').findOne({ name: CAMPAIGN });
const findUnit = async (name: string) =>
  (await db()).collection<UnitDoc>('adUnits').findOne({ name });
const demoSite = async () => (await db()).collection('sites').findOne({ domain: 'demo.localhost' });
const events = async () => (await db()).collection<EventDoc>('events');

test.afterAll(async () => {
  const database = await db();
  const campaign = await findCampaign();
  if (campaign && ['active', 'scheduled'].includes(String(campaign.status)))
    await database
      .collection('campaigns')
      .updateOne({ _id: campaign._id }, { $set: { status: 'paused', updatedAt: new Date() } });
  // The units stay in the publisher's list as archived, so the demo site is as before.
  await database
    .collection('adUnits')
    .updateMany(
      { name: { $in: [FEED_UNIT, RECS_UNIT, PLAIN_UNIT] }, status: { $ne: 'archived' } },
      { $set: { status: 'archived', updatedAt: new Date() } },
    );
  // A switch a failed step left off is turned on again.
  await restoreFeatureSwitch('nativeAdsEnabled');
  await closeDb();
});

test('NAT-01: the advertiser makes a native campaign and uploads a native ad', async ({
  page,
  browser,
}) => {
  test.skip(Boolean(await findCampaign()), 'Made by an earlier run (E2E_RUN)');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto('/advertiser/campaigns/new');

  // 1. Basics: native, pay per 1,000 viewable impressions.
  await page.getByLabel('Campaign name').fill(CAMPAIGN);
  await page.getByRole('radio', { name: /^Native/ }).check();
  await expect(page.getByRole('radio', { name: /^CPM/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /^CPC/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /^CPV/ })).toHaveCount(0);
  await page.getByRole('radio', { name: /^CPM/ }).check();
  await page.getByLabel('Your bid (per 1,000 impressions)').fill(String(BID_RUPEES));
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/setup/);

  // 2. One native ad.
  await page.getByRole('button', { name: 'Add native ad' }).click();
  const editor = page.getByRole('dialog', { name: 'New native ad' });
  await editor.getByLabel('Ad name').fill(AD_NAME);
  await choose(page, 'Ad category', 'Fashion');
  await editor.getByLabel('Landing page').fill(LANDING);
  await editor.getByLabel('Headline').fill(HEADLINE);
  await expect(editor.getByText(`${String(HEADLINE.length)} of 50 characters`)).toBeVisible();
  await editor.getByLabel('Text', { exact: true }).fill(BODY);
  await expect(editor.getByText(`${String(BODY.length)} of 120 characters`)).toBeVisible();
  await editor.getByLabel('Brand name').fill(BRAND);
  await editor.getByRole('combobox', { name: 'Button' }).click();
  await page.getByRole('option', { name: CTA, exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Button' })).toHaveText(CTA);

  // The main image must be exactly 1200×628: a 1200×600 one is refused before upload.
  const mainImage = editor.getByLabel('Drop the main image here, or click to choose');
  await mainImage.setInputFiles({
    name: 'wrong-size.png',
    mimeType: 'image/png',
    buffer: await imagePng(browser, 1200, 600, '#7c2d12', 'Wrong'),
  });
  await expect(
    editor.getByRole('alert').filter({ hasText: 'This image is 1200×600.' }),
  ).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Replace the main image' })).toHaveCount(0);

  // The right sizes: 1200×628 main image and a 256×256 logo. The square image is optional.
  await mainImage.setInputFiles({
    name: 'main-1200x628.png',
    mimeType: 'image/png',
    buffer: await imagePng(browser, 1200, 628, '#1d6b4f', 'Monsoon jackets'),
  });
  await expect(editor.getByRole('button', { name: 'Replace the main image' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(editor.getByText('1200×628', { exact: false }).first()).toBeVisible();
  await editor.getByLabel('Drop the logo here, or click to choose').setInputFiles({
    name: 'logo-256.png',
    mimeType: 'image/png',
    buffer: await imagePng(browser, 256, 256, '#ea580c', 'E2E'),
  });
  await expect(editor.getByRole('button', { name: 'Replace the logo' })).toBeVisible({
    timeout: 60_000,
  });
  // The live preview uses the texts.
  await expect(editor.getByText(HEADLINE).first()).toBeVisible();
  await expect(editor.getByText(BRAND).first()).toBeVisible();

  await editor.getByRole('checkbox', { name: /ad content policy/ }).check();
  await editor.getByRole('button', { name: 'Add ad' }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByText(AD_NAME).first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 3. Budget, starting now (the default start is the next full hour), 4. placement, 5. targeting.
  await page.locator('#total-budget').fill('2000');
  await page.locator('#daily-budget').fill('500');
  const nowIst = new Date(Date.now() - 2 * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await page.getByLabel('Start (India time)').fill(nowIst);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 6. Review and submit.
  await expect(page.getByText('Review and submit').first()).toBeVisible();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText(/Sent for review/)).toBeVisible();

  const campaign = await eventually(findCampaign, 10_000, 'the campaign');
  expect(campaign).toMatchObject({
    status: 'pending_review',
    format: 'native',
    pricingModel: 'cpm',
    bidPaise: BID_RUPEES * 100,
  });
  const ad = await (await db()).collection('ads').findOne({ campaignId: campaign._id });
  expect(ad).toMatchObject({ name: AD_NAME, format: 'native', status: 'pending_review' });
  const native = ad?.native as NativeCreativeDoc;
  expect(native).toMatchObject({
    headline: HEADLINE,
    body: BODY,
    brandName: BRAND,
    ctaKey: 'shop_now',
  });
  // Re-encoded and copied small under creatives/images/native/ (N4).
  expect(native.image.size).toEqual({ width: 1200, height: 628 });
  expect(native.image.small.key).toMatch(/native\//);
  expect(native.logo.size).toEqual({ width: 256, height: 256 });
  expect(native.logo.small.key).toMatch(/native\//);
  expect(native.squareImage).toBeUndefined();
});

test('NAT-01: an admin reviews the native ad and approves it', async ({ page }) => {
  const campaign = await findCampaign();
  const ad = await (await db()).collection('ads').findOne({ campaignId: campaign?._id });
  test.skip(ad?.status !== 'pending_review', 'Approved by an earlier run (E2E_RUN)');
  await loginAsAdmin(page);
  await page.goto(`/admin/ads/${String(ad?._id)}`);
  // The review shows the texts and each image with its size (N6).
  await expect(page.getByText(HEADLINE).first()).toBeVisible();
  await expect(page.getByText(/Main image: 1200×628/)).toBeVisible();
  await expect(page.getByText(/Logo: 256×256/)).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page
    .locator('[role=alertdialog], [role=dialog]')
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByText('Approved').first()).toBeVisible();
  const running = await eventually(
    async () => {
      const now = await findCampaign();
      return now?.status === 'active' ? now : null;
    },
    // Scheduled campaigns start with the job that runs every minute.
    150_000,
    'the campaign to run',
  );
  expect(running.status).toBe('active');
});

/** Opens the "New ad unit" dialog on the demo site's Ad units tab. */
async function newUnitDialog(page: Page, siteId: string) {
  await page.goto(`/publisher/sites/${siteId}`);
  await page.getByRole('tab', { name: 'Ad units' }).click();
  await page.getByRole('button', { name: 'New ad unit' }).click();
  return page.getByRole('dialog', { name: 'New ad unit' });
}

test('NAT-02: the publisher makes native units; CSS that hides the label is refused', async ({
  page,
}) => {
  test.skip(
    Boolean((await findUnit(FEED_UNIT)) && (await findUnit(RECS_UNIT))),
    'Made by an earlier run (E2E_RUN)',
  );
  const site = await demoSite();
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  await login(page, DEMO.publisher, DEMO_PASSWORD);

  // In the feed, 2 ads, "Sponsored", with CSS.
  let dialog = await newUnitDialog(page, String(site?._id));
  await dialog.getByLabel('Name', { exact: true }).fill(FEED_UNIT);
  await dialog.getByRole('radio', { name: 'Native' }).check();
  await expect(dialog.getByRole('radio', { name: /^In the feed/ })).toBeChecked();
  await dialog.getByRole('combobox', { name: 'Number of ads' }).click();
  await page.getByRole('option', { name: '2 ads' }).click();
  await expect(dialog.getByRole('radio', { name: 'Sponsored' })).toBeChecked();
  await expect(dialog.getByText('Always shown, and cannot be hidden with CSS.')).toBeVisible();

  const css = dialog.getByLabel(/^Your CSS/);
  const refused: [string, string | RegExp][] = [
    ['.adsp-label{display:none}', LABEL_REFUSED],
    ['.adsp-card .adsp-label{visibility:hidden}', LABEL_REFUSED],
    // White on white would hide the label's card text: refused for contrast (review H1).
    ['.adsp-card{color:#fff;background-color:#fff}', /is too close to the background/],
    ['.adsp-card{display:none}', 'The property "display" is not allowed'],
    ['.adsp-card{opacity:0}', /"opacity" is not allowed/],
  ];
  for (const [text, message] of refused) {
    await css.fill(text);
    await expect(dialog.locator('#unit-native-css-errors')).toContainText(message);
    await expect(css).toHaveAttribute('aria-invalid', 'true');
  }
  // Saving with CSS that hides the label does not make a unit.
  await css.fill('.adsp-label{display:none}');
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await sleep(1_500);
  await expect(dialog).toBeVisible();
  expect(await findUnit(FEED_UNIT)).toBeNull();

  await css.fill(UNIT_CSS);
  await expect(dialog.getByText('The CSS is allowed.')).toBeVisible();
  // Not needed in the feed, but see FEED_TITLE.
  await dialog.getByLabel(/^Title above the ads/).fill(FEED_TITLE);
  await expect(css).not.toHaveAttribute('aria-invalid', 'true');
  // The preview with sample ads shows the label.
  await expect(dialog.getByText('Sponsored', { exact: false }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await expect(page.getByText('Ad unit created')).toBeVisible();
  const code = page.getByRole('dialog', { name: 'Add the code to your website' });
  await expect(code).toBeVisible();
  await expect(code.getByText(/data-unit/).first()).toBeVisible();
  await code.getByRole('button', { name: 'Done' }).click();

  const feed = await eventually(() => findUnit(FEED_UNIT), 10_000, 'the feed unit');
  expect(feed).toMatchObject({ status: 'active', format: 'native' });
  expect(feed.native).toMatchObject({
    layout: 'in_feed',
    count: 2,
    label: 'sponsored',
    title: FEED_TITLE,
  });
  // Only the re-serialised CSS is stored (N8); this one is already in that form.
  expect(feed.native?.css).toBe(UNIT_CSS);

  // A recommended ads row: 4 ads to start with, and a title.
  dialog = await newUnitDialog(page, String(site?._id));
  await dialog.getByLabel('Name', { exact: true }).fill(RECS_UNIT);
  await dialog.getByRole('radio', { name: 'Native' }).check();
  await dialog.getByRole('radio', { name: /^Recommended ads row/ }).check();
  await expect(dialog.getByRole('combobox', { name: 'Number of ads' })).toHaveText('4 ads');
  await dialog.getByLabel(/^Title above the ads/).fill(RECS_TITLE);
  // Not needed here, but see FEED_TITLE.
  await dialog.getByLabel(/^Your CSS/).fill(RECS_CSS);
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await expect(page.getByText('Ad unit created')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Add the code to your website' })
    .getByRole('button', { name: 'Done' })
    .click();
  const recs = await eventually(() => findUnit(RECS_UNIT), 10_000, 'the recommendations unit');
  expect(recs.native).toMatchObject({
    layout: 'content_recommendation',
    count: 4,
    label: 'sponsored',
    title: RECS_TITLE,
    css: RECS_CSS,
  });
});

/** A visitor with a new first-party id on every page load, and the shop answered locally. */
async function visitor(browser: Browser) {
  const context = await browser.newContext({
    userAgent: VISITOR_UA,
    viewport: { width: 1366, height: 900 },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    try {
      window.localStorage.setItem('adsp_fp', `e2e${Math.random().toString(36).slice(2)}`);
    } catch {
      // No storage: the ad server then uses IP and user agent.
    }
  });
  await context.route(`${SHOP}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Shop</title><h1>Shop offer</h1>',
    }),
  );
  return context;
}

/** The ad server's answers on a page, by unit public id (the tag posts JSON as text/plain). */
function collectAnswers(page: Page): Map<string, NativeAnswer> {
  const answers = new Map<string, NativeAnswer>();
  page.on('response', (response) => {
    if (!response.url().startsWith(`${AD_SERVER}/ad/v1/request`)) return;
    const body = response.request().postData();
    const unit = body ? (JSON.parse(body) as { u: string }).u : '';
    void response
      .json()
      .then((json: NativeAnswer) => answers.set(unit, json))
      .catch(() => undefined);
  });
  return answers;
}

const nativePageUrl = (sitePublicId: string, units: Record<string, string>, extra = '') =>
  `http://demo.localhost:4600/native?site=${sitePublicId}&${Object.entries(units)
    .map(([slot, id]) => `${slot}=${id}`)
    .join('&')}&server=${encodeURIComponent(AD_SERVER)}${extra}`;

test('NAT-02: /native shows the cards with a visible "Sponsored" label; rendered, viewable and a click are stored per card', async ({
  browser,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [FEED_UNIT, RECS_UNIT, PLAIN_UNIT]);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign from the steps before');
  const [feed, recs, site] = [
    await findUnit(FEED_UNIT),
    await findUnit(RECS_UNIT),
    await demoSite(),
  ];
  test.skip(!feed || !recs || !site, 'Needs the native units from the step before');
  await moveLoginsAway(site?.publisherId);

  const context = await visitor(browser);
  const page = await context.newPage();
  const answers = collectAnswers(page);
  const url = nativePageUrl(String(site?.publicId), {
    feed: String(feed?.publicId),
    recs: String(recs?.publicId),
  });
  const ours = (answer: NativeAnswer | undefined) => {
    const card = answer?.native?.ads[0];
    if (!answer?.fill || !card) return false;
    const token = decodeAdToken(card.token);
    // The new campaign is in the snapshot and the visitor is not taken for the publisher.
    return token.c === String(campaign?._id) && token.o === undefined;
  };
  // The ad server's snapshot is rebuilt in the background: load until both units show our card.
  await eventually(
    async () => {
      answers.clear();
      await page.goto(url);
      await page.locator('[data-slot=recs]').scrollIntoViewIfNeeded();
      const both = await eventually(
        () => Promise.resolve(answers.size >= 2 ? true : null),
        15_000,
        'both answers',
      ).catch(() => false);
      if (
        both &&
        ours(answers.get(String(feed?.publicId))) &&
        ours(answers.get(String(recs?.publicId)))
      )
        return true;
      await sleep(3_000);
      return false;
    },
    150_000,
    'this run’s native ad in both units',
  );
  const feedAnswer = answers.get(String(feed?.publicId))!;
  const recsAnswer = answers.get(String(recs?.publicId))!;
  expect(feedAnswer).toMatchObject({ fill: true, kind: 'paid', format: 'native' });
  expect(feedAnswer.native).toMatchObject({
    layout: 'in_feed',
    label: 'sponsored',
    title: FEED_TITLE,
    css: UNIT_CSS,
  });
  expect(recsAnswer.native).toMatchObject({
    layout: 'content_recommendation',
    title: RECS_TITLE,
  });
  // One ad per advertiser in an answer (N9): one card although the units ask for 2 and 4.
  expect(feedAnswer.native?.ads).toHaveLength(1);
  expect(recsAnswer.native?.ads).toHaveLength(1);
  const feedToken = decodeAdToken(feedAnswer.native!.ads[0]!.token);
  const recsToken = decodeAdToken(recsAnswer.native!.ads[0]!.token);
  // Each card has its own impression and token (N10).
  expect(feedToken.i).not.toBe(recsToken.i);
  expect(feedToken).toMatchObject({ f: 'native', z: 'native:in_feed', k: 'paid', m: 'cpm' });
  expect(recsToken).toMatchObject({ f: 'native', z: 'native:content_recommendation' });

  // The cards are drawn in the tag's shadow root (Playwright's CSS locators go into open ones).
  const feedCards = page.locator('[data-slot=feed] .adsp-card');
  const recsCards = page.locator('[data-slot=recs] .adsp-card');
  await expect(feedCards).toHaveCount(1);
  await expect(recsCards).toHaveCount(1);
  const inShadow = await page
    .locator('[data-slot=feed] .adsp-label')
    .evaluate((el) => el.getRootNode() instanceof ShadowRoot);
  expect(inShadow).toBe(true);
  await expect(page.locator('[data-slot=recs] .adsp-heading')).toHaveText(RECS_TITLE);

  for (const cards of [feedCards, recsCards]) {
    const card = cards.first();
    await card.scrollIntoViewIfNeeded();
    const label = card.locator('.adsp-label');
    await expect(label).toBeVisible();
    await expect(label).toHaveText(/^Sponsored/);
    await expect(label.getByRole('link', { name: 'ⓘ' })).toHaveAttribute('title', 'About this ad');
    // The label's own fixed style wins over the publisher's CSS (N12, review H1).
    await expect(label).toHaveCSS('visibility', 'visible');
    await expect(label).toHaveCSS('opacity', '1');
    await expect(label).toHaveCSS('display', 'inline-block');
    await expect(label).toHaveCSS('color', 'rgb(95, 99, 104)');
    await expect(label).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(label).toHaveCSS('font-size', '11px');
    const box = await label.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(20);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(11);
    // Advertiser text as text, the image's description is the headline.
    await expect(card.locator('.adsp-title')).toHaveText(HEADLINE);
    await expect(card.locator('.adsp-brand')).toHaveText(BRAND);
    await expect(card.getByRole('img', { name: HEADLINE })).toBeVisible();
    const link = card.locator('a.adsp-link');
    await expect(link).toHaveAttribute('href', /\/ad\/v1\/click\?t=/);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener sponsored');
  }
  // In the feed: the text and the button; the page's font; the publisher's CSS.
  const feedCard = feedCards.first();
  await expect(feedCard.locator('.adsp-body')).toHaveText(BODY);
  await expect(feedCard.locator('.adsp-cta')).toHaveText(CTA);
  await expect(feedCard).toHaveCSS('font-family', /Georgia/);
  await expect(feedCard).toHaveCSS('border-top-color', 'rgb(230, 220, 203)');
  await expect(feedCard).toHaveCSS('padding-top', '12px');
  await expect(feedCard.locator('.adsp-title')).toHaveCSS('color', 'rgb(29, 107, 79)');
  await expect(feedCard.locator('.adsp-title')).toHaveCSS('font-size', '19px');
  await expect(feedCard.locator('a.adsp-link')).toHaveAttribute(
    'href',
    feedAnswer.native!.ads[0]!.clickUrl,
  );
  // The recommended row hides the text and the button.
  await expect(recsCards.first().locator('.adsp-body')).toBeHidden();

  // Each card on screen for more than a second (one at a time on this page).
  await feedCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2_500);
  await recsCards.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(2_500);

  const stored = async (impressionId: string, type: string) =>
    eventually(
      () => events().then((c) => c.findOne({ impressionId, type })),
      90_000,
      `${type} of impression ${impressionId}`,
    );
  for (const [token, unit] of [
    [feedToken, feed],
    [recsToken, recs],
  ] as const) {
    const rendered = await stored(token.i, 'rendered');
    const viewable = await stored(token.i, 'viewable');
    for (const event of [rendered, viewable]) {
      expect(event.invalidReason, `${event.type} of ${String(unit?.name)}`).toBeUndefined();
      expect(event.ipMismatch).toBeUndefined();
      expect(String(event.campaignId)).toBe(String(campaign?._id));
      expect(String(event.adUnitId)).toBe(String(unit?._id));
    }
    // CPM bills the viewable impression, each card on its own.
    expect(viewable).toMatchObject({ billable: true, costMicros: VIEWABLE_MICROS });
    expect(rendered).toMatchObject({ billable: false, costMicros: 0 });
  }

  // A click on the feed card opens the landing page in a new tab.
  await feedCard.scrollIntoViewIfNeeded();
  const [landing] = await Promise.all([
    context.waitForEvent('page'),
    feedCard.locator('.adsp-title').click(),
  ]);
  await landing.waitForURL(`${SHOP}/**`, { timeout: 30_000 });
  const landed = new URL(landing.url());
  expect(`${landed.origin}${landed.pathname}`).toBe(LANDING);
  await expect(landing.getByRole('heading', { name: 'Shop offer' })).toBeVisible();
  const click = await stored(feedToken.i, 'click');
  expect(click.invalidReason).toBeUndefined();
  expect(click).toMatchObject({ billable: false, costMicros: 0 });
  // Only the card that was clicked.
  expect(await (await events()).countDocuments({ impressionId: recsToken.i, type: 'click' })).toBe(
    0,
  );
  await context.close();
});

test('NAT-02: test cards fill every place of the recommended row, each with the label', async ({
  browser,
}) => {
  await resumeForRerun(CAMPAIGN, [FEED_UNIT, RECS_UNIT, PLAIN_UNIT]);
  const [recs, site] = [await findUnit(RECS_UNIT), await demoSite()];
  test.skip(!recs || !site, 'Needs the native units');
  const context = await visitor(browser);
  const page = await context.newPage();
  const answers = collectAnswers(page);
  await page.goto(
    nativePageUrl(String(site?.publicId), { recs: String(recs?.publicId) }, '&adspherio_test=1'),
  );
  const cards = page.locator('[data-slot=recs] .adsp-card');
  await cards.first().scrollIntoViewIfNeeded();
  await expect(cards).toHaveCount(4);
  for (const card of await cards.all()) {
    await expect(card.locator('.adsp-label')).toHaveText(/^Sponsored/);
    await expect(card.locator('.adsp-label')).toBeVisible();
    await expect(card.locator('.adsp-title')).toHaveText('Test ad: your native unit works');
  }
  const answer = answers.get(String(recs?.publicId));
  expect(answer).toMatchObject({ fill: true, kind: 'test', format: 'native' });
  const ids = answer!.native!.ads.map((card) => decodeAdToken(card.token));
  expect(ids.every((token) => token.k === 'test')).toBe(true);
  // Test cards are never stored or billed (N14).
  await page.waitForTimeout(4_000);
  expect(
    await (await events()).countDocuments({ impressionId: { $in: ids.map((token) => token.i) } }),
  ).toBe(0);
  await context.close();
});

/** One ad request for a unit, as the tag sends it from the demo blog page. */
async function requestAd(sitePublicId: string, unitPublicId: string, test = false) {
  const res = await fetch(`${AD_SERVER}/ad/v1/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'User-Agent': VISITOR_UA },
    body: JSON.stringify({
      s: sitePublicId,
      u: unitPublicId,
      url: 'http://demo.localhost:4600/native',
      pt: 'Slow Travel Journal: monsoon weekends near Pune | Demo Blog',
      w: 760,
      fp: `e2e${randomBytes(6).toString('hex')}`,
      ...(test ? { test: true } : {}),
    }),
  });
  return (await res.json()) as NativeAnswer;
}

test('S7: with native ads switched off, native units get no ad; on again, they fill', async ({
  page,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [FEED_UNIT, RECS_UNIT, PLAIN_UNIT]);
  const [feed, site] = [await findUnit(FEED_UNIT), await demoSite()];
  test.skip(!feed || !site || feed.status !== 'active', 'Needs the native feed unit');
  test.skip(campaign?.status !== 'active', 'Needs the running campaign');
  const ask = (test = false) => requestAd(String(site?.publicId), String(feed?.publicId), test);
  expect((await ask()).fill, 'the unit fills before the switch').toBe(true);

  await loginAsAdmin(page);
  await page.goto('/admin/settings');
  // The three plan 14 switches, on.
  for (const name of Object.values(FEATURE_SWITCHES)) {
    const toggle = page.getByRole('switch', { name, exact: true });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  }
  try {
    await setFeatureSwitch(page, 'nativeAdsEnabled', false);
    expect(await featureSwitchOn('nativeAdsEnabled')).toBe(false);
    // Settings are cached for 30 s and the snapshot for 30 s more.
    const off = await eventually(
      async () => {
        const answer = await ask();
        if (!answer.fill) return answer;
        await sleep(3_000);
        return null;
      },
      150_000,
      'native units to answer "no ad"',
    );
    expect(off.reason).toBe('native_disabled');
    // Test cards too.
    expect(await ask(true)).toMatchObject({ fill: false, reason: 'native_disabled' });
  } finally {
    await setFeatureSwitch(page, 'nativeAdsEnabled', true);
  }
  expect(await featureSwitchOn('nativeAdsEnabled')).toBe(true);
  const on = await eventually(
    async () => {
      const answer = await ask();
      if (answer.fill) return answer;
      await sleep(3_000);
      return null;
    },
    150_000,
    'native units to fill again',
  );
  expect(on).toMatchObject({ fill: true, format: 'native' });
});

test('NAT-02: a native unit can be saved without a title or CSS (both optional)', async ({
  page,
}) => {
  test.skip(Boolean(await findUnit(PLAIN_UNIT)), 'Made by an earlier run (E2E_RUN)');
  const site = await demoSite();
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  await login(page, DEMO.publisher, DEMO_PASSWORD);
  const dialog = await newUnitDialog(page, String(site?._id));
  await dialog.getByLabel('Name', { exact: true }).fill(PLAIN_UNIT);
  await dialog.getByRole('radio', { name: 'Native' }).check();
  await dialog.getByRole('radio', { name: /^Side card/ }).check();
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' && /\/publisher\/sites\/[^/]+\/units$/.test(res.url()),
    ),
    dialog.getByRole('button', { name: 'Create unit' }).click(),
  ]);
  // Today the API answers 400 and the dialog shows "Invalid input: expected string, received
  // null" under the title and the CSS: it sends `title: null` and `css: null`.
  expect(response.status(), `API answer: ${await response.text()}`).toBeLessThan(300);
  await expect(page.getByText('Ad unit created')).toBeVisible();
  const plain = await eventually(() => findUnit(PLAIN_UNIT), 10_000, 'the unit');
  expect(plain.native).toMatchObject({ layout: 'side_card', count: 1 });
  expect(plain.native?.title ?? null).toBeNull();
  expect(plain.native?.css ?? null).toBeNull();
});
