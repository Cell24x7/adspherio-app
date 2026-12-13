/**
 * Interest targeting (M12, INT-01 and INT-02, plan 14 A.2, review M2 and Batch 5 step 1), on the
 * local stack:
 * - the demo advertiser makes a pay-per-click banner campaign that targets Sports (Interests in
 *   the Targeting step) and an admin approves it
 * - the demo pages `/cricket` and `/hindi-cricket` match Sports and `/recipe` matches Food: the tag
 *   sends the page title, description and keywords with the URL without its query string, and the
 *   interest on each answer's token (`n`) and on its stored events is the page's
 * - the Sports campaign serves on `/cricket` and never on `/recipe`
 * - with the admin switch `interestTargetingEnabled` off, the Sports campaign does not serve at all;
 *   on again, it serves on `/cricket`
 *
 * The page cache stores a page's interests only once 3 different IP hashes agree (review M2), and
 * every request here comes from one IP, so nothing is cached: each request is matched on its own
 * texts, which is why the interest is checked per request. The campaign bids ₹50 per click so
 * that it wins the demo banner over the CPM campaigns; it is paused at the end.
 */
import { randomBytes } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';
import type { ObjectId } from 'mongodb';

import {
  AD_SERVER,
  DEMO,
  DEMO_PASSWORD,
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
  type AdToken,
} from '../helpers';

// E2E_RUN reuses the campaign of an earlier run (to rerun one step with --grep).
const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const CAMPAIGN = `E2E Sports interest ${RUN}`;
const AD_NAME = `Sports 300x250 ${RUN}`;
const AD_ALT = `E2E sports banner ${RUN}`;
const LANDING = `https://shop-sports-${RUN}.example/cricket-bats`;
const BID_RUPEES = 50;

/** The demo pages' texts as the tag reads them (packages/ad-tag/demo/serve.mjs). */
const PAGES = {
  cricket: {
    path: '/cricket',
    interest: 'sports',
    pt: 'India beat Australia by 6 wickets in the second ODI | Demo Sports',
    pd: 'Virat Kohli scores a century as India chase 289 at the Wankhede stadium. Full scorecard, wickets and highlights of the cricket match.',
    pk: 'cricket, ODI, India vs Australia, Virat Kohli, scorecard',
  },
  recipe: {
    path: '/recipe',
    interest: 'food',
    pt: 'Paneer butter masala recipe: restaurant style at home | Demo Kitchen',
    pd: 'Easy paneer butter masala with tomato gravy, butter, cream and kasuri methi. Step-by-step recipe for a rich curry to serve with naan or rice.',
    pk: 'recipe, paneer, curry, Indian food, cooking',
  },
  hindiCricket: {
    path: '/hindi-cricket',
    interest: 'sports',
    pt: 'भारत ने ऑस्ट्रेलिया को 6 विकेट से हराया, कोहली का शतक | डेमो खेल',
    pd: 'दूसरे वनडे में विराट कोहली के शतक से भारत ने 289 रन का लक्ष्य हासिल किया। क्रिकेट मैच का पूरा स्कोरकार्ड और विकेट।',
    pk: 'क्रिकेट, वनडे, भारत बनाम ऑस्ट्रेलिया, विराट कोहली',
  },
} as const;
type PageKey = keyof typeof PAGES;

test.describe.configure({ mode: 'serial' });
test.setTimeout(8 * 60_000);

interface EventDoc {
  type: string;
  impressionId: string;
  campaignId: ObjectId;
  interest?: string;
  invalidReason?: string;
}
interface Answer {
  fill: boolean;
  kind?: string;
  token?: string | null;
  reason?: string;
}

const findCampaign = async () => (await db()).collection('campaigns').findOne({ name: CAMPAIGN });
const demoSite = async () => (await db()).collection('sites').findOne({ domain: 'demo.localhost' });
const bannerUnit = async (siteId: unknown) =>
  (await db()).collection('adUnits').findOne({ siteId, format: 'banner', status: 'active' });
const events = async () => (await db()).collection<EventDoc>('events');

test.afterAll(async () => {
  // A ₹50 CPC campaign left running would win the demo ad space in later runs (local data only).
  const campaign = await findCampaign();
  if (campaign && ['active', 'scheduled'].includes(String(campaign.status)))
    await (
      await db()
    )
      .collection('campaigns')
      .updateOne({ _id: campaign._id }, { $set: { status: 'paused', updatedAt: new Date() } });
  // A switch a failed step left off is turned on again.
  await restoreFeatureSwitch('interestTargetingEnabled');
  await closeDb();
});

test('INT-02: the advertiser makes a CPC banner campaign that targets Sports', async ({
  page,
  browser,
}) => {
  test.skip(Boolean(await findCampaign()), 'Made by an earlier run (E2E_RUN)');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto('/advertiser/campaigns/new');

  // 1. Basics: banner, pay per click.
  await page.getByLabel('Campaign name').fill(CAMPAIGN);
  await page.getByRole('radio', { name: /^Banner/ }).check();
  await page.getByRole('radio', { name: /^CPC/ }).check();
  await page.getByLabel('Your bid (per click)').fill(String(BID_RUPEES));
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/setup/);

  // 2. One 300×250 banner.
  await page.getByRole('button', { name: 'Add banner ad' }).click();
  const editor = page.getByRole('dialog', { name: 'New banner ad' });
  await editor.getByLabel('Ad name').fill(AD_NAME);
  await choose(page, 'Ad category', 'Fashion');
  await editor.getByLabel('Landing page').fill(LANDING);
  await expect(editor.getByRole('combobox', { name: 'Sizes' })).toHaveText('1 selected');
  await editor
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'sports-300x250.png',
      mimeType: 'image/png',
      buffer: await imagePng(browser, 300, 250, '#0f766e', 'Cricket bats'),
    });
  await expect(editor.getByRole('button', { name: 'Replace image' })).toBeVisible({
    timeout: 60_000,
  });
  await editor.getByLabel('Image description').fill(AD_ALT);
  await editor.getByRole('checkbox', { name: /ad content policy/ }).check();
  await editor.getByRole('button', { name: 'Add ad' }).click();
  await expect(editor).toBeHidden();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 3. Budget, starting now, 4. placement (all websites).
  await page.locator('#total-budget').fill('2000');
  await page.locator('#daily-budget').fill('500');
  const nowIst = new Date(Date.now() - 2 * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await page.getByLabel('Start (India time)').fill(nowIst);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 5. Targeting: pages about Sports (searchable in English or Hindi).
  await expect(page.getByText(/We read the topic from the page and the website/)).toBeVisible();
  const interests = page.getByRole('combobox', { name: /^Interests/ });
  await expect(interests).toHaveText('Pages about any topic');
  await interests.click();
  await page.keyboard.type('खेल');
  await page.getByRole('option', { name: /^Sports/ }).click();
  await page.keyboard.press('Escape');
  await expect(interests).toHaveText(/^1 selected/);
  await expect(page.getByRole('button', { name: 'Remove Sports' })).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 6. Review and submit.
  await expect(page.getByText('Review and submit').first()).toBeVisible();
  await expect(page.getByText('Sports', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText(/Sent for review/)).toBeVisible();
  const campaign = await eventually(findCampaign, 10_000, 'the campaign');
  expect(campaign).toMatchObject({
    status: 'pending_review',
    format: 'banner',
    pricingModel: 'cpc',
    bidPaise: BID_RUPEES * 100,
  });
  expect((campaign.targeting as { interests?: string[] }).interests).toEqual(['sports']);
});

test('INT-02: an admin approves the ad and the campaign runs', async ({ page }) => {
  const campaign = await findCampaign();
  const ad = await (await db()).collection('ads').findOne({ campaignId: campaign?._id });
  test.skip(ad?.status !== 'pending_review', 'Approved by an earlier run (E2E_RUN)');
  await loginAsAdmin(page);
  await page.goto(`/admin/ads/${String(ad?._id)}`);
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
    150_000,
    'the campaign to run',
  );
  expect(running.status).toBe('active');
});

/** A visitor with a new first-party id on every page load (no frequency cap in the way). */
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
      // Sandboxed ad frames have no storage of their own.
    }
  });
  return { context, page: await context.newPage() };
}

interface Visit {
  /** What the tag sent (`/ad/v1/request` body). */
  sent: { url?: string; pt?: string; pd?: string; pk?: string };
  answer: Answer;
  token: AdToken | null;
}

/** Opens a demo page with the banner unit and returns the tag's request and the answer. */
async function visit(page: Page, key: PageKey, query: string): Promise<Visit> {
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().startsWith(`${AD_SERVER}/ad/v1/request`)),
    page.goto(`http://demo.localhost:4600${PAGES[key].path}?${query}`),
  ]);
  const sent = JSON.parse(response.request().postData() ?? '{}') as Visit['sent'];
  const answer = (await response.json()) as Answer;
  return { sent, answer, token: answer.token ? decodeAdToken(answer.token) : null };
}

/** One ad request for the banner unit with a demo page's texts, as the tag sends it. */
async function requestAd(sitePublicId: string, unitPublicId: string, key: PageKey) {
  const { path, pt, pd, pk } = PAGES[key];
  const res = await fetch(`${AD_SERVER}/ad/v1/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'User-Agent': VISITOR_UA },
    body: JSON.stringify({
      s: sitePublicId,
      u: unitPublicId,
      url: `http://demo.localhost:4600${path}`,
      pt,
      pd,
      pk,
      w: 680,
      fp: `e2e${randomBytes(6).toString('hex')}`,
    }),
  });
  const answer = (await res.json()) as Answer;
  return { answer, token: answer.token ? decodeAdToken(answer.token) : null };
}

/**
 * Waits until the impression's `rendered` and `viewable` are stored, before the page is left:
 * events the tag still has to send when the page unloads go as beacons, and Chrome sends those
 * without Playwright's user agent override (HeadlessChrome), so they would count as bot traffic.
 */
async function settle(seen: Visit) {
  if (!seen.token || seen.answer.kind !== 'paid') return;
  const impressionId = seen.token.i;
  await eventually(
    async () =>
      (await (
        await events()
      ).countDocuments({
        impressionId,
        type: { $in: ['rendered', 'viewable'] },
      })) >= 2,
    30_000,
    `the events of impression ${impressionId}`,
  );
}

/** The stored `rendered` event of an impression. */
const renderedOf = (impressionId: string) =>
  eventually(
    () => events().then((c) => c.findOne({ impressionId, type: 'rendered' })),
    90_000,
    `the impression ${impressionId}`,
  );

test('INT-01/02: /cricket is Sports and /recipe is Food per request; the Sports campaign serves only on /cricket', async ({
  browser,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign from the steps before');
  const site = await demoSite();
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  const unit = await bannerUnit(site?._id);
  expect(unit).toBeTruthy();
  const ourId = String(campaign?._id);
  await moveLoginsAway(site?.publisherId);
  const query = `site=${String(site?.publicId)}&banner=${String(unit?.publicId)}&server=${encodeURIComponent(AD_SERVER)}`;
  const { context, page } = await visitor(browser);

  // The snapshot picks up the campaign (and the moved logins) in the background: load /cricket
  // until this run's campaign serves there to a visitor who is not the publisher.
  const first = await eventually(
    async () => {
      const seen = await visit(page, 'cricket', query);
      if (seen.token?.c === ourId && seen.token.o === undefined) return seen;
      await sleep(3_000);
      return null;
    },
    150_000,
    'the Sports campaign on /cricket',
  );

  // The tag sends the page's texts and its address without the query string (I6).
  expect(first.sent).toMatchObject({
    url: 'http://demo.localhost:4600/cricket',
    pt: PAGES.cricket.pt,
    pd: PAGES.cricket.pd,
    pk: PAGES.cricket.pk,
  });
  expect(first.token).toMatchObject({ k: 'paid', m: 'cpc', n: 'sports' });
  await expect(
    page.frameLocator('[data-slot=banner] iframe').getByRole('img', { name: AD_ALT }),
  ).toBeVisible();
  await settle(first);

  // Each page load: /cricket and /hindi-cricket are Sports and served by the Sports campaign;
  // /recipe is Food and never served by it. Checked on the answer and on the stored impression.
  const visits: { key: PageKey; seen: Visit }[] = [{ key: 'cricket', seen: first }];
  for (const key of [
    'recipe',
    'cricket',
    'recipe',
    'hindiCricket',
    'recipe',
    'cricket',
  ] as PageKey[]) {
    const seen = await visit(page, key, query);
    expect(seen.sent.url, `URL sent from ${key}`).toBe(
      `http://demo.localhost:4600${PAGES[key].path}`,
    );
    expect(seen.sent.pt).toBe(PAGES[key].pt);
    expect(seen.answer.fill, `${key} filled (${seen.answer.reason ?? ''})`).toBe(true);
    visits.push({ key, seen });
    await settle(seen);
  }
  for (const { key, seen } of visits) {
    const expected = PAGES[key].interest;
    if (key === 'recipe') expect(seen.token?.c, 'the Sports campaign on /recipe').not.toBe(ourId);
    else expect(seen.token?.c, `the Sports campaign on ${key}`).toBe(ourId);
    // A house ad has no token and no events; every paid or test answer carries the interest.
    if (!seen.token || seen.answer.kind !== 'paid') continue;
    expect(seen.token.n, `token interest on ${key}`).toBe(expected);
    const rendered = await renderedOf(seen.token.i);
    expect(rendered.interest, `stored interest on ${key}`).toBe(expected);
    expect(rendered.invalidReason).toBeUndefined();
  }
  expect(visits.filter((v) => v.key === 'recipe' && v.seen.answer.kind === 'paid').length).toBe(3);
  await context.close();

  // More requests with the pages' texts, as the tag sends them: the Sports campaign wins every
  // /cricket request (₹50 per click ranks above the CPM banners) and none on /recipe.
  for (let i = 0; i < 6; i += 1) {
    const cricket = await requestAd(String(site?.publicId), String(unit?.publicId), 'cricket');
    expect(cricket.token).toMatchObject({ c: ourId, n: 'sports' });
    const recipe = await requestAd(String(site?.publicId), String(unit?.publicId), 'recipe');
    expect(recipe.token?.c).not.toBe(ourId);
    if (recipe.token) expect(recipe.token.n).toBe('food');
  }

  // Every stored event of the campaign is on a Sports page.
  const ours = await (await events()).find({ campaignId: campaign?._id }).toArray();
  expect(ours.length).toBeGreaterThanOrEqual(3);
  expect(new Set(ours.map((event) => event.interest))).toEqual(new Set(['sports']));
});

test('S7: with interest targeting switched off, the Sports campaign stops; on again, it serves', async ({
  page,
}) => {
  const campaign = await findCampaign();
  test.skip(campaign?.status !== 'active', 'Needs the running campaign');
  const site = await demoSite();
  const unit = await bannerUnit(site?._id);
  const ourId = String(campaign?._id);
  const ask = () => requestAd(String(site?.publicId), String(unit?.publicId), 'cricket');
  expect((await ask()).token?.c, 'the Sports campaign serves before the switch').toBe(ourId);

  await loginAsAdmin(page);
  try {
    await setFeatureSwitch(page, 'interestTargetingEnabled', false);
    expect(await featureSwitchOn('interestTargetingEnabled')).toBe(false);
    // Campaigns that list interests do not serve while it is off (settings and snapshot caches).
    const off = await eventually(
      async () => {
        const seen = await ask();
        if (seen.token?.c !== ourId) return seen;
        await sleep(3_000);
        return null;
      },
      150_000,
      'the Sports campaign to stop serving',
    );
    // The page is still Sports on the events of other campaigns.
    if (off.token && off.answer.kind === 'paid') expect(off.token.n).toBe('sports');
    for (let i = 0; i < 3; i += 1) expect((await ask()).token?.c).not.toBe(ourId);
  } finally {
    await setFeatureSwitch(page, 'interestTargetingEnabled', true);
  }
  expect(await featureSwitchOn('interestTargetingEnabled')).toBe(true);
  const on = await eventually(
    async () => {
      const seen = await ask();
      if (seen.token?.c === ourId) return seen;
      await sleep(3_000);
      return null;
    },
    150_000,
    'the Sports campaign to serve again',
  );
  expect(on.token?.n).toBe('sports');
});
