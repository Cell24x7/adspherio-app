/**
 * A/B testing (M11, ABT-01 to ABT-04), on the local stack with the demo data:
 * the demo advertiser makes a pay-per-click banner campaign with two 300×250 ads and one 728×90
 * ad, and an admin approves them. On the campaign's "A/B test" tab the advertiser starts a test of
 * the two 300×250 ads (the 728×90 one cannot be picked once Ad A is chosen). Visitors on the demo
 * publisher page, each with their own first-party id, see only the two variants, each person
 * always the same one (the variant the hash split predicts), and the events carry the experiment
 * and its epoch.
 *
 * Nobody waits 24 hours for a winner: the test adds the day's numbers for the current epoch (a
 * clearly better click rate for Ad B, on a made-up site so the rollup never merges into them) and
 * queues the real hourly check for the running worker twice. The first check makes Ad B the
 * leader; then the leader streak is moved back 25 hours and the numbers grow (new data, review
 * L8), and the second check declares the winner and pauses Ad A. The advertiser sees the result,
 * the paused ad and the notification; the admin sees the same numbers read only.
 *
 * The campaign bids ₹50 per click so that it wins the demo ad space; it is paused at the end.
 */
import { createHash } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';
import { ObjectId, type Document } from 'mongodb';

import {
  DEMO,
  DEMO_PASSWORD,
  choose,
  closeDb,
  db,
  eventually,
  login,
  loginAsAdmin,
  queueExperimentsCheck,
  sleep,
} from '../helpers';

const AD_SERVER = process.env.E2E_AD_SERVER_URL ?? 'http://localhost:4000';
// E2E_RUN reuses the campaign and test of an earlier run (to rerun one step with --grep).
const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const CAMPAIGN = `E2E AB testing ${RUN}`;
const EXPERIMENT = `E2E AB test ${RUN}`;
const AD = {
  a: { name: `AB A 300x250 ${RUN}`, alt: `E2E AB A ${RUN}`, size: [300, 250], colour: '#1d4ed8' },
  b: { name: `AB B 300x250 ${RUN}`, alt: `E2E AB B ${RUN}`, size: [300, 250], colour: '#16a34a' },
  c: { name: `AB C 728x90 ${RUN}`, alt: `E2E AB C ${RUN}`, size: [728, 90], colour: '#ea580c' },
} as const;
/** Any of this run's banners, by image description. */
const OUR_ALT = new RegExp(`^E2E AB [ABC] ${RUN}$`);
const LANDING = `https://shop-ab-${RUN}.example/offer`;
/** ₹50 per click: well above the demo CPM campaigns once the default CTR is applied. */
const BID_RUPEES = 50;
const MIN_SAMPLE = 500;
/** A real visitor, not an automated one: the tag and the ad server drop automated traffic. */
const VISITOR_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOUR_MS = 3_600_000;

test.describe.configure({ mode: 'serial' });
test.setTimeout(8 * 60_000);

/** The fields of the stored experiment the steps read (experiment.model.ts). */
interface ExperimentDoc {
  _id: ObjectId;
  advertiserId: ObjectId;
  status: string;
  goal: string;
  minImpressions: number;
  autoApply: boolean;
  epoch: number;
  startedAt: Date;
  variants: { label: string; adId: ObjectId }[];
  leaderAdId?: ObjectId;
  leaderSince?: Date;
  lastCheckedAt?: Date;
  lastTrials?: number[];
  appliedAt?: Date;
  applySkipReason?: string;
  pendingFollowUp?: boolean;
  result?: {
    winnerAdId?: ObjectId;
    minimumReached: boolean;
    leaderSignificant: boolean;
  };
}
interface AdDoc {
  _id: ObjectId;
  name: string;
  status: string;
  pausedBy?: string;
}

const findCampaign = async () => (await db()).collection('campaigns').findOne({ name: CAMPAIGN });
const experiments = async () => (await db()).collection<ExperimentDoc>('experiments');
const findExperiment = async () => (await experiments()).findOne({ name: EXPERIMENT });
const findAd = async (name: string) => (await db()).collection<AdDoc>('ads').findOne({ name });

test.afterAll(async () => {
  const database = await db();
  // A ₹50 CPC campaign left running would win the demo ad space in later runs (local data only).
  const campaign = await findCampaign();
  if (campaign && ['active', 'scheduled'].includes(String(campaign.status)))
    await database
      .collection('campaigns')
      .updateOne({ _id: campaign._id }, { $set: { status: 'paused', updatedAt: new Date() } });
  // A test that a failed step left open is stopped, so the hourly job leaves it alone.
  const now = new Date();
  await database.collection('experiments').updateOne(
    { name: EXPERIMENT, status: { $in: ['running', 'paused'] } },
    {
      $set: { status: 'stopped', stopReason: 'advertiser', endedAt: now, updatedAt: now },
      $push: { statusHistory: { status: 'stopped', at: now, reason: 'advertiser' } } as Document,
    },
  );
  await closeDb();
});

/** A plain one-colour PNG banner of the given size, drawn by the browser. */
async function bannerPng(browser: Browser, width: number, height: number, colour: string) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 400 } });
  await page.setContent(
    `<div id="b" style="width:${String(width)}px;height:${String(height)}px;background:${colour}"></div>`,
  );
  const buffer = await page.locator('#b').screenshot();
  await page.close();
  return buffer;
}

test('the advertiser makes a CPC banner campaign with three ads', async ({ page, browser }) => {
  test.skip(Boolean(await findCampaign()), 'Made by an earlier run (E2E_RUN)');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto('/advertiser/campaigns/new');

  // 1. Basics: banner, pay per click.
  await page.getByLabel('Campaign name').fill(CAMPAIGN);
  await page.getByRole('radio', { name: /Banner/ }).check();
  await page.getByRole('radio', { name: /CPC/ }).check();
  await page.getByLabel('Your bid (per click)').fill(String(BID_RUPEES));
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/setup/);

  // 2. Two 300×250 ads (the ones to compare) and one 728×90 ad.
  for (const ad of [AD.a, AD.b, AD.c]) {
    await page.getByRole('button', { name: 'Add banner ad' }).click();
    const editor = page.getByRole('dialog', { name: 'New banner ad' });
    await editor.getByLabel('Ad name').fill(ad.name);
    await choose(page, 'Ad category', 'Fashion');
    await editor.getByLabel('Landing page').fill(LANDING);
    const sizes = editor.getByRole('combobox', { name: 'Sizes' });
    if (ad.size[0] !== 300) {
      await sizes.click();
      await page.getByRole('option', { name: /^728×90/ }).click();
      await page.keyboard.press('Escape');
      await expect(editor).toBeVisible();
      await editor.getByRole('button', { name: /^Remove 300×250/ }).click();
    }
    await expect(sizes).toHaveText('1 selected');
    await editor
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: `banner-${String(ad.size[0])}x${String(ad.size[1])}.png`,
        mimeType: 'image/png',
        buffer: await bannerPng(browser, ad.size[0], ad.size[1], ad.colour),
      });
    await expect(editor.getByRole('button', { name: 'Replace image' })).toBeVisible({
      timeout: 60_000,
    });
    await editor.getByLabel('Image description').fill(ad.alt);
    await editor.getByRole('checkbox', { name: /ad content policy/ }).check();
    await editor.getByRole('button', { name: 'Add ad' }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByText(ad.name).first()).toBeVisible();
  }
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
  expect(campaign.status).toBe('pending_review');
  expect(campaign.pricingModel).toBe('cpc');
  expect(campaign.bidPaise).toBe(BID_RUPEES * 100);
  const ads = await (
    await db()
  )
    .collection<AdDoc>('ads')
    .find({ campaignId: campaign._id })
    .toArray();
  expect(ads.map((ad) => ad.name).sort()).toEqual([AD.a.name, AD.b.name, AD.c.name].sort());
});

test('an admin approves the three ads and the campaign runs', async ({ page }) => {
  const campaign = await findCampaign();
  const pending = await (
    await db()
  )
    .collection('ads')
    .find({ campaignId: campaign?._id, status: 'pending_review' })
    .toArray();
  test.skip(pending.length === 0, 'Approved by an earlier run (E2E_RUN)');
  await loginAsAdmin(page);
  for (const ad of pending) {
    await page.goto(`/admin/ads/${String(ad._id)}`);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await page
      .locator('[role=alertdialog], [role=dialog]')
      .getByRole('button', { name: 'Approve' })
      .click();
    await expect(page.getByText('Approved').first()).toBeVisible();
  }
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
  expect(
    await (
      await db()
    )
      .collection('ads')
      .countDocuments({ campaignId: running._id, status: 'approved' }),
  ).toBe(3);
});

/** The A/B test tab of the campaign, as the advertiser. */
async function openAbTab(page: Page) {
  const campaign = await findCampaign();
  await page.goto(`/advertiser/campaigns/${String(campaign?._id)}`);
  await page.getByRole('tab', { name: 'A/B test' }).click();
  return page.getByRole('tabpanel', { name: 'A/B test' });
}

test('the advertiser starts an A/B test of the two 300×250 ads', async ({ page }) => {
  test.skip(Boolean(await findExperiment()), 'Started by an earlier run (E2E_RUN)');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  const tab = await openAbTab(page);
  await expect(tab.getByRole('heading', { name: 'Start an A/B test' })).toBeVisible();
  await tab.getByLabel('Name', { exact: true }).fill(EXPERIMENT);

  const pick = (name: string) => tab.getByRole('checkbox', { name, exact: true });
  // Nothing chosen yet: every approved ad can be picked.
  await expect(pick(AD.c.name)).toBeEnabled();
  await pick(AD.a.name).check();
  // With Ad A chosen, the 728×90 ad is disabled and says why.
  await expect(pick(AD.c.name)).toBeDisabled();
  await expect(pick(AD.c.name)).toHaveAccessibleDescription(
    'Sizes 728×90. Sizes 728×90; Ad A has 300×250. Ads in a test need the same sizes.',
  );
  await pick(AD.b.name).check();
  const row = (name: string) => tab.getByRole('listitem').filter({ hasText: name });
  await expect(row(AD.a.name)).toContainText('Ad A');
  await expect(row(AD.b.name)).toContainText('Ad B');

  // Goal: click rate (the default for a banner campaign); view rate is only for video.
  await expect(tab.getByRole('radio', { name: /Click rate \(CTR\)/ })).toBeChecked();
  await expect(tab.getByRole('radio', { name: /View rate/ })).toBeDisabled();
  await tab.getByLabel('Minimum impressions per ad').fill(String(MIN_SAMPLE));
  await expect(
    tab.getByRole('switch', { name: 'Pause the other ads when a winner is found' }),
  ).toBeChecked();
  await tab.getByRole('button', { name: 'Start test' }).click();
  await expect(
    page.getByText('A/B test started. Each person now sees one of the ads.'),
  ).toBeVisible();

  // The running test: its name and status, the goal, Ad A / Ad B and the minimum sample.
  const card = tab
    .locator('[data-slot=card]')
    .filter({ has: page.getByRole('heading', { name: new RegExp(EXPERIMENT) }) });
  await expect(card.getByRole('heading', { name: new RegExp(EXPERIMENT) })).toContainText(
    'Running',
  );
  await expect(card).toContainText('Goal: Click rate (CTR)');
  await expect(card).toContainText(`Each ad needs ${String(MIN_SAMPLE)} impressions`);
  const table = card.getByRole('table', { name: `Numbers for each ad in ${EXPERIMENT}` });
  await expect(table.getByRole('rowheader', { name: `Ad A ${AD.a.name}` })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: `Ad B ${AD.b.name}` })).toBeVisible();
  await expect(card.getByText('Not enough data yet', { exact: true }).first()).toBeVisible();
  const progress = card.getByRole('progressbar', { name: 'Progress to the minimum sample' });
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute('aria-valuenow', '0');
  await expect(card.getByRole('button', { name: 'Pause test' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Stop test' })).toBeVisible();

  const experiment = await eventually(findExperiment, 10_000, 'the experiment');
  const [a, b] = [await findAd(AD.a.name), await findAd(AD.b.name)];
  expect(experiment).toMatchObject({
    status: 'running',
    goal: 'ctr',
    minImpressions: MIN_SAMPLE,
    autoApply: true,
    epoch: 1,
  });
  expect(experiment.variants).toEqual([
    { label: 'A', adId: a?._id },
    { label: 'B', adId: b?._id },
  ]);
});

/** The ad server's person key for a first-party id (frequencyCap.personKey). */
const personKey = (fp: string) =>
  createHash('sha256').update(`id:${fp}`).digest('base64url').slice(0, 22);

/** The variant (0 = Ad A) the hash split gives this first-party id (serving/split.ts). */
const predictedVariant = (experimentId: string, epoch: number, fp: string, variants: number) =>
  createHash('sha256')
    .update(`${experimentId}:${epoch.toString()}:${personKey(fp)}`)
    .digest()
    .readUInt32BE(0) % variants;

/** A visitor with its own first-party id (the tag keeps it in localStorage as `adsp_fp`). */
async function visitor(browser: Browser, fp: string) {
  const context = await browser.newContext({
    userAgent: VISITOR_UA,
    viewport: { width: 1366, height: 900 },
  });
  await context.addInitScript((id) => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    try {
      window.localStorage.setItem('adsp_fp', id);
    } catch {
      // Sandboxed ad frames have no storage of their own.
    }
  }, fp);
  return { context, page: await context.newPage() };
}

/** The image description of the banner the demo page shows (one of this run's ads), or null. */
async function servedAlt(page: Page, url: string, reload = false): Promise<string | null> {
  if (reload) await page.reload();
  else await page.goto(url);
  await page.locator('#banner-slot').scrollIntoViewIfNeeded();
  const img = page.frameLocator('#banner-slot iframe').getByRole('img', { name: OUR_ALT });
  return img
    .waitFor({ timeout: 20_000 })
    .then(() => img.getAttribute('alt'))
    .catch(() => null);
}

/** Polls `check` for up to `ms`; null when nothing turned up. */
async function within<T>(check: () => Promise<T | null>, ms: number): Promise<T | null> {
  const until = Date.now() + ms;
  do {
    const value = await check();
    if (value) return value;
    await sleep(2_000);
  } while (Date.now() < until);
  return null;
}

test('visitors see only the two variants, each person always the same one', async ({ browser }) => {
  const database = await db();
  const experiment = await findExperiment();
  test.skip(experiment?.status !== 'running', 'Needs the running test from the step before');
  const campaign = await findCampaign();
  const site = await database.collection('sites').findOne({ domain: 'demo.localhost' });
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  const unit = await database
    .collection('adUnits')
    .findOne({ siteId: site?._id, format: 'banner', status: 'active' });
  expect(unit).toBeTruthy();
  const url = `http://demo.localhost:4600/?site=${String(site?.publicId)}&banner=${String(unit?.publicId)}&server=${encodeURIComponent(AD_SERVER)}`;
  const experimentId = experiment?._id as ObjectId;
  const epoch = Number(experiment?.epoch);
  const variantAlts = [AD.a.alt, AD.b.alt];

  // The ad server's snapshot picks up the test quickly (serving change), but wait until an
  // impression of the test is stored, so the checks below see the split and not the old rotation.
  let warm = 0;
  await eventually(
    async () => {
      warm += 1;
      const { context, page } = await visitor(browser, `e2ewarm${RUN}x${String(warm)}`);
      const alt = await servedAlt(page, url);
      await context.close();
      if (!alt) return false;
      return within(
        () =>
          database
            .collection('events')
            .findOne({ campaignId: campaign?._id, experimentId, type: 'rendered' }),
        20_000,
      );
    },
    240_000,
    'an impression of the A/B test',
  );

  // Two people for each variant, chosen by the same hash as the ad server.
  const people: { fp: string; variant: number }[] = [];
  for (let i = 0; people.length < 4; i += 1) {
    const fp = `e2e${RUN}p${String(i)}`;
    const variant = predictedVariant(experimentId.toHexString(), epoch, fp, 2);
    if (people.filter((person) => person.variant === variant).length < 2)
      people.push({ fp, variant });
  }
  for (const person of people) {
    const { context, page } = await visitor(browser, person.fp);
    const expected = variantAlts[person.variant];
    // The first load and two reloads: always the same ad, the one the split gives this person.
    expect(await servedAlt(page, url), `first load for ${person.fp}`).toBe(expected);
    expect(await servedAlt(page, url, true), `reload 1 for ${person.fp}`).toBe(expected);
    expect(await servedAlt(page, url, true), `reload 2 for ${person.fp}`).toBe(expected);
    await context.close();
  }

  // The impressions of the test carry its id and epoch, and are only of the two variants.
  const [a, b, c] = [await findAd(AD.a.name), await findAd(AD.b.name), await findAd(AD.c.name)];
  const tagged = await eventually(
    async () => {
      const events = await database
        .collection('events')
        .find({ campaignId: campaign?._id, experimentId, type: 'rendered' })
        .toArray();
      const ads = new Set(events.map((event) => String(event.adId)));
      return ads.has(String(a?._id)) && ads.has(String(b?._id)) ? events : null;
    },
    120_000,
    'impressions of both variants with the experiment id',
  );
  for (const event of tagged) {
    expect(event.experimentEpoch).toBe(epoch);
    expect([String(a?._id), String(b?._id)]).toContain(String(event.adId));
  }
  expect(tagged.length).toBeGreaterThanOrEqual(people.length * 3);
  // The 728×90 ad is not in the test and never shown while it runs.
  expect(
    await database
      .collection('events')
      .countDocuments({ adId: c?._id, type: 'rendered', at: { $gte: experiment?.startedAt } }),
  ).toBe(0);
});

test('the admin sees the running test read only', async ({ page }) => {
  const campaign = await findCampaign();
  test.skip((await findExperiment())?.status !== 'running', 'Needs the running test');
  await loginAsAdmin(page);
  await page.goto(`/admin/campaigns/${String(campaign?._id)}`);
  const card = page
    .locator('[data-slot=card]')
    .filter({ has: page.getByRole('heading', { name: 'A/B tests', exact: true }) });
  const heading = card.getByRole('heading', { name: new RegExp(EXPERIMENT) });
  await expect(heading).toContainText('Running');
  await expect(card).toContainText('Goal: Click rate (CTR)');
  await expect(card).toContainText('Pause the other ads when a winner is found: yes.');
  await expect(
    card.getByRole('table', { name: `Numbers for each ad in ${EXPERIMENT}` }),
  ).toBeVisible();
  await expect(card.getByText('Not enough data yet', { exact: true }).first()).toBeVisible();
  // Read only: no actions and no settings.
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByRole('switch')).toHaveCount(0);
});

/** Today in India (the rollup's date). */
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** Queues the hourly check and waits until the worker has checked this experiment. */
async function runHourlyCheck(experimentId: ObjectId) {
  const queuedAt = new Date();
  await queueExperimentsCheck();
  return eventually(
    async () => {
      const now = await (await experiments()).findOne({ _id: experimentId });
      if (!now) throw new Error('The experiment is gone');
      const checked = now.lastCheckedAt instanceof Date && now.lastCheckedAt >= queuedAt;
      return checked || now.status !== 'running' ? now : null;
    },
    180_000,
    'the hourly check to run',
  );
}

test('the hourly check finds Ad B the winner and pauses Ad A', async () => {
  const database = await db();
  const experiment = await findExperiment();
  test.skip(experiment?.status !== 'running', 'Decided by an earlier run (E2E_RUN)');
  const campaign = await findCampaign();
  const [a, b] = [await findAd(AD.a.name), await findAd(AD.b.name)];
  const experimentId = experiment?._id as ObjectId;
  const stats = database.collection('experimentStatsDaily');
  // A made-up site, so the rollup of real traffic never adds to these rows.
  const siteId = new ObjectId();
  const key = (adId: unknown) => ({
    date: istToday(),
    experimentId,
    epoch: experiment?.epoch,
    adId,
    siteId,
  });
  const add = async (adId: unknown, impressions: number, clicks: number) =>
    stats.updateOne(
      key(adId),
      {
        $inc: { impressions, viewableImpressions: impressions, clicks },
        $setOnInsert: {
          advertiserId: campaign?.advertiserId,
          campaignId: campaign?._id,
          videoStarts: 0,
          videoViews: 0,
          videoCompletes: 0,
        },
        $currentDate: { updatedAt: true },
      },
      { upsert: true },
    );
  // Both past the minimum sample: Ad A 1% click rate, Ad B 2%.
  await add(a?._id, 5_000, 50);
  await add(b?._id, 5_000, 100);

  // Check 1: Ad B leads significantly; the 24-hour streak starts now.
  const first = await runHourlyCheck(experimentId);
  expect(first.status).toBe('running');
  expect(String(first.leaderAdId)).toBe(String(b?._id));
  expect(first.leaderSince).toBeInstanceOf(Date);
  expect(first.lastTrials).toHaveLength(2);

  // 25 hours later, with new data since the last check (review L8).
  const now = Date.now();
  await database.collection('experiments').updateOne(
    { _id: experimentId, status: 'running', leaderAdId: b?._id },
    {
      $set: { leaderSince: new Date(now - 25 * HOUR_MS), lastCheckedAt: new Date(now - HOUR_MS) },
    },
  );
  await add(a?._id, 1_000, 10);
  await add(b?._id, 1_000, 20);

  // Check 2: the winner.
  const decided = await runHourlyCheck(experimentId);
  expect(decided.status).toBe('winner_found');
  expect(String(decided.result?.winnerAdId)).toBe(String(b?._id));
  expect(decided.result?.minimumReached).toBe(true);
  expect(decided.result?.leaderSignificant).toBe(true);
  // Auto-apply: Ad A is paused by the test, Ad B keeps running.
  const applied = await eventually(
    async () => {
      const now = await findExperiment();
      return now?.appliedAt && !now.pendingFollowUp ? now : null;
    },
    60_000,
    'the winner to be applied',
  );
  expect(applied.applySkipReason).toBeUndefined();
  expect(await findAd(AD.a.name)).toMatchObject({ status: 'paused', pausedBy: 'experiment' });
  expect((await findAd(AD.b.name))?.status).toBe('approved');

  // The advertiser is told.
  const notification = await eventually(
    () =>
      database.collection('notifications').findOne({
        userId: experiment?.advertiserId,
        type: 'experiment.winner_found',
        title: `Ad B won "${EXPERIMENT}"`,
      }),
    30_000,
    'the winner notification',
  );
  expect(notification.body).toMatch(
    /^Ad B gets \d+% more clicks than Ad A\. We are 99\.9% sure this is not chance\.$/,
  );
  expect(notification.link).toBe(`/advertiser/campaigns/${String(campaign?._id)}`);
});

test('the advertiser sees the winner and Ad A paused by the test', async ({ page }) => {
  test.skip((await findExperiment())?.status !== 'winner_found', 'Needs the decided test');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  const tab = await openAbTab(page);

  // Past tests: the result, open, with the plain sentence.
  const past = tab
    .locator('[data-slot=card]')
    .filter({ has: page.getByRole('heading', { name: 'Past tests' }) });
  const item = past.getByRole('listitem').filter({ hasText: EXPERIMENT });
  await expect(item).toContainText('Winner found');
  const won = item.getByRole('status').filter({ hasText: 'Ad B won' });
  await expect(won).toBeVisible();
  await expect(won).toContainText(
    /Ad B gets \d+% more clicks than Ad A\. We are 99\.9% sure this is not chance\./,
  );
  await expect(won).toContainText('Ad A was paused on');
  await expect(item.getByRole('button', { name: 'Apply winner' })).toHaveCount(0);
  const table = item.getByRole('table', { name: `Numbers for each ad in ${EXPERIMENT}` });
  await expect(table.getByRole('row').filter({ hasText: `Ad B ${AD.b.name}` })).toContainText(
    'Winner',
  );
  await expect(table.getByRole('row').filter({ hasText: `Ad A ${AD.a.name}` })).toContainText(
    'Paused by A/B test',
  );

  // A new test can start, but Ad A is out until it is resumed.
  await expect(tab.getByRole('heading', { name: 'Start an A/B test' })).toBeVisible();
  const pickA = tab.getByRole('checkbox', { name: AD.a.name, exact: true });
  await expect(pickA).toBeDisabled();
  await expect(pickA).toHaveAccessibleDescription(
    /Paused by an earlier A\/B test\. Resume it on the Ads tab to use it\./,
  );

  // Ads tab: Ad A is labelled "Paused by A/B test", Ad B still runs.
  await page.getByRole('tab', { name: /^Ads/ }).click();
  const ads = page.getByRole('tabpanel', { name: /^Ads/ });
  const header = (name: string) =>
    ads
      .locator('div')
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Edit' }) })
      .last();
  await expect(header(AD.a.name)).toContainText('Paused by A/B test');
  await expect(header(AD.a.name).getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect(header(AD.b.name)).not.toContainText('Paused');
  await expect(header(AD.b.name).getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('the admin sees the result read only', async ({ page }) => {
  const campaign = await findCampaign();
  test.skip((await findExperiment())?.status !== 'winner_found', 'Needs the decided test');
  await loginAsAdmin(page);
  await page.goto(`/admin/campaigns/${String(campaign?._id)}`);
  const card = page
    .locator('[data-slot=card]')
    .filter({ has: page.getByRole('heading', { name: 'A/B tests', exact: true }) });
  await expect(card.getByRole('heading', { name: 'Past tests' })).toBeVisible();
  const item = card.getByRole('listitem').filter({ hasText: EXPERIMENT });
  await expect(item).toContainText('Winner found');
  await expect(item.getByRole('status').filter({ hasText: 'Ad B won' })).toContainText(
    /Ad B gets \d+% more clicks than Ad A\./,
  );
  await expect(card.getByRole('button')).toHaveCount(0);
  // The ads list of the campaign shows the loser paused by the test.
  const adsCard = page
    .locator('[data-slot=card]')
    .filter({ has: page.getByRole('heading', { name: 'Ads', exact: true }) });
  await expect(adsCard.getByRole('listitem').filter({ hasText: AD.a.name })).toContainText(
    'Paused by A/B test',
  );
});
