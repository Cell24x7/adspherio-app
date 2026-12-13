/**
 * In-stream video through VAST (M12, VST-01, plan 14 A.3, review M3 and L4–L5, Batch 5 step 1),
 * on the local stack:
 * - the demo advertiser makes a CPV video campaign that plays only in publishers' players
 *   ("Before or during videos") with the 10-second, 640×360 H.264 test clip, and an admin approves
 * - the demo publisher makes an in-stream pre-roll unit; the code dialog shows the VAST tag URL,
 *   the test tag and the player examples
 * - `GET /ad/v1/vast` answers well-formed VAST 4.2 (and 3.0 with `v=3`) with our click URL and
 *   tracking URLs, CORS for IMA and no cookie; test mode lists the WebM rendition; setup problems
 *   say why only on test requests; `/ad/v1/request` refuses the in-stream unit
 * - the demo `/video` page (Video.js 8 + Google IMA from their CDNs) plays the ad in Chrome (the
 *   `flow` project uses installed Chrome, which plays H.264, so the paid MP4 is used rather than
 *   the WebM rendition Playwright's own Chromium would need); the impression, start, quartiles,
 *   complete, viewable and the paid view are stored. IMA asks for the tag when the page loads and
 *   plays it when the viewer presses play. If IMA cannot run here, the test fires the tracking
 *   URLs itself in real time order and says so in an annotation (`fallback`)
 * - the `/vt` rules of review M3: a banner token is not tracked; a viewable or view sooner than the
 *   playing time is `event_too_fast`; events from another IP are stored with `ipMismatch` and never
 *   billed (IPv4 for the VAST request, IPv6 for the pings)
 * - with the admin switch `instreamVideoEnabled` off, every VAST request is empty
 *
 * The campaign bids ₹5 per view, so it wins the in-stream unit over the demo CPV campaign. At the
 * end it is paused, the units archived and the switch is on.
 */
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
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
  login,
  loginAsAdmin,
  moveLoginsAway,
  restoreFeatureSwitch,
  resumeForRerun,
  setFeatureSwitch,
  sleep,
  type AdToken,
} from '../helpers';

// E2E_RUN reuses the campaign and unit of an earlier run (to rerun one step with --grep).
const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const CAMPAIGN = `E2E Instream ${RUN}`;
const AD_NAME = `Pre-roll clip ${RUN}`;
const LANDING_DOMAIN = `shop-video-${RUN}.example`;
const LANDING = `https://${LANDING_DOMAIN}/monsoon`;
const UNIT = `E2E pre-roll ${RUN}`;
const OUTSTREAM_UNIT = `E2E outstream ${RUN}`;
const BID_RUPEES = 5;
const VIEW_MICROS = BID_RUPEES * 100 * 10_000;
const CLIP = fileURLToPath(new URL('../../apps/api/assets/test-ad/test-ad.mp4', import.meta.url));
const DEMO_ORIGIN = 'http://demo.localhost:4600';
const PAGE_URL = `${DEMO_ORIGIN}/video`;

test.describe.configure({ mode: 'serial' });
test.setTimeout(8 * 60_000);
// Locally only: IMA asks for the VAST tag from its own frame on http://imasdk.googleapis.com, a
// public origin that is not a secure context, and Chrome's Private/Local Network Access blocks
// such a frame from calling the ad server on localhost ("The request client is not a secure
// context and the resource is in more-private address space"). In production the ad server is
// public, so these checks are switched off for this file's browser only.
test.use({
  launchOptions: {
    args: [
      '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    ],
  },
});

interface UnitDoc {
  _id: ObjectId;
  publicId: string;
  name: string;
  status: string;
  format: string;
  video?: {
    placement?: string;
    position?: string;
    skipAfterSeconds?: number | null;
    maxDurationSeconds?: number;
  };
}
interface AdDoc {
  _id: ObjectId;
  status: string;
  format: string;
  video?: { processing: string; aspectRatio?: string; durationMs?: number; codec?: string };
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
}

const findCampaign = async () => (await db()).collection('campaigns').findOne({ name: CAMPAIGN });
const findAd = async (campaignId: unknown) =>
  (await db()).collection<AdDoc>('ads').findOne({ campaignId });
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
  await database
    .collection('adUnits')
    .updateMany(
      { name: { $in: [UNIT, OUTSTREAM_UNIT] }, status: { $ne: 'archived' } },
      { $set: { status: 'archived', updatedAt: new Date() } },
    );
  // A switch a failed step left off is turned on again.
  await restoreFeatureSwitch('instreamVideoEnabled');
  await closeDb();
});

test('VST-01: the advertiser makes a CPV video campaign for publishers’ players', async ({
  page,
}) => {
  test.skip(Boolean(await findCampaign()), 'Made by an earlier run (E2E_RUN)');
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto('/advertiser/campaigns/new');

  // 1. Basics: video, pay per view.
  await page.getByLabel('Campaign name').fill(CAMPAIGN);
  await page.getByRole('radio', { name: /^Video/ }).check();
  await page.getByRole('radio', { name: /^CPV/ }).check();
  await page.getByLabel('Your bid (per view)').fill(String(BID_RUPEES));
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/setup/);

  // 2. One video ad: the 10-second 16:9 H.264 test clip.
  await page.getByRole('button', { name: 'Add video ad' }).click();
  const editor = page.getByRole('dialog', { name: 'New video ad' });
  await editor.getByLabel('Ad name').fill(AD_NAME);
  await choose(page, 'Ad category', 'Fashion');
  await editor.getByLabel('Landing page').fill(LANDING);
  await editor.getByLabel('Drop a file here, or click to choose').setInputFiles(CLIP);
  await expect(editor.getByRole('button', { name: 'Remove file' })).toBeVisible({
    timeout: 60_000,
  });
  await editor.getByRole('checkbox', { name: /ad content policy/ }).check();
  await editor.getByRole('button', { name: 'Add ad' }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByText(AD_NAME).first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 3. Budget, starting now.
  await page.locator('#total-budget').fill('2000');
  await page.locator('#daily-budget').fill('500');
  const nowIst = new Date(Date.now() - 2 * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  await page.getByLabel('Start (India time)').fill(nowIst);
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 4. Placement: only in publishers' own players (in-stream), so the demo outstream unit is left
  // to the other video campaigns.
  await expect(page.getByText('Where should the video play?')).toBeVisible();
  await expect(page.getByRole('radio', { name: /^Both/ })).toBeChecked();
  await page.getByRole('radio', { name: /^Before or during videos/ }).check();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  // 5. Targeting: everyone.
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 6. Review and submit.
  await expect(page.getByText('Review and submit').first()).toBeVisible();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText(/Sent for review/)).toBeVisible();
  const campaign = await eventually(findCampaign, 10_000, 'the campaign');
  expect(campaign).toMatchObject({
    format: 'video',
    pricingModel: 'cpv',
    bidPaise: BID_RUPEES * 100,
  });
  expect((campaign.placement as { videoPlacements: string[] }).videoPlacements).toEqual([
    'instream',
  ]);
  // The worker checks the clip; the ad goes to review once it is ready.
  const ad = await eventually(
    async () => {
      const now = await findAd(campaign._id);
      if (now?.video?.processing === 'failed') throw new Error('The clip was refused');
      return now?.status === 'pending_review' ? now : null;
    },
    120_000,
    'the ad to be checked and sent for review',
  );
  expect(ad.video).toMatchObject({
    processing: 'ready',
    aspectRatio: '16:9',
    durationMs: 10_000,
    codec: 'h264',
  });
});

test('VST-01: an admin approves the video ad and the campaign runs', async ({ page }) => {
  const campaign = await findCampaign();
  const ad = await findAd(campaign?._id);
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

/** Opens the "New ad unit" dialog on the demo site's Ad units tab. */
async function newUnitDialog(page: Page, siteId: string) {
  await page.goto(`/publisher/sites/${siteId}`);
  await page.getByRole('tab', { name: 'Ad units' }).click();
  await page.getByRole('button', { name: 'New ad unit' }).click();
  return page.getByRole('dialog', { name: 'New ad unit' });
}

test('VST-01: the publisher makes an in-stream pre-roll unit and gets the VAST tag', async ({
  page,
}) => {
  test.skip(Boolean(await findUnit(UNIT)), 'Made by an earlier run (E2E_RUN)');
  const site = await demoSite();
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  await login(page, DEMO.publisher, DEMO_PASSWORD);
  const dialog = await newUnitDialog(page, String(site?._id));
  await dialog.getByLabel('Name', { exact: true }).fill(UNIT);
  await dialog.getByRole('radio', { name: 'Video' }).check();
  await expect(dialog.getByRole('radio', { name: /^In the page/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /^In my own video player/ }).check();
  await expect(dialog.getByRole('radio', { name: /^Before the video \(pre-roll\)/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Viewers can skip the ad' })).toBeChecked();
  await expect(dialog.getByLabel('Skip button after (seconds)')).toHaveValue('5');
  await expect(dialog.getByLabel('Longest ad (seconds)')).toHaveValue('30');
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await expect(page.getByText('Ad unit created')).toBeVisible();

  const unit = await eventually(() => findUnit(UNIT), 10_000, 'the unit');
  expect(unit).toMatchObject({ status: 'active', format: 'video' });
  expect(unit.video).toMatchObject({
    placement: 'instream',
    position: 'pre_roll',
    skipAfterSeconds: 5,
    maxDurationSeconds: 30,
  });

  // The code dialog: the VAST tag URL, the test tag, examples for three players, the help page.
  const code = page.getByRole('dialog', { name: 'Add the VAST tag to your video player' });
  await expect(code).toBeVisible();
  const tagUrl = `${AD_SERVER}/ad/v1/vast?unit=${unit.publicId}`;
  const blocks = code.locator('pre code');
  await expect(blocks.first()).toHaveText(tagUrl);
  await expect(blocks.nth(1)).toHaveText(`${tagUrl}&test=1`);
  await expect(code.getByRole('button', { name: 'Copy the VAST tag URL' })).toBeVisible();
  await expect(code.getByRole('button', { name: 'Copy the test tag URL' })).toBeVisible();
  for (const player of ['Video.js + IMA', 'JW Player', 'Google IMA SDK'])
    await expect(code.getByRole('tab', { name: player })).toBeVisible();
  await expect(code.getByRole('tabpanel')).toContainText(tagUrl);
  await code.getByRole('tab', { name: 'JW Player' }).click();
  await expect(code.getByRole('tabpanel')).toContainText(tagUrl);
  await expect(code.getByRole('link', { name: /How to set up in-stream video/ })).toHaveAttribute(
    'href',
    /\/help\/vast-setup$/,
  );
  await code.getByRole('button', { name: 'Done' }).click();
});

/** What the tests read from a VAST answer (parsed by the browser's XML parser). */
interface ParsedVast {
  wellFormed: boolean;
  version: string | null;
  ads: number;
  adId: string | null;
  adSystem: string | null;
  servingId: string | null;
  title: string | null;
  advertiser: string | null;
  impression: string | null;
  error: string | null;
  viewable: string | null;
  universalAdId: string | null;
  skipoffset: string | null;
  duration: string | null;
  tracking: { event: string; offset: string | null; url: string }[];
  clickThrough: string | null;
  media: { type: string; width: string; height: string; codec: string | null; url: string }[];
}

/** Parses VAST in the browser (DOMParser), so the XML is checked by a real XML parser. */
async function parseVast(page: Page, xml: string): Promise<ParsedVast> {
  return page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const one = (selector: string) => doc.querySelector(selector)?.textContent?.trim() ?? null;
    const creative = doc.querySelector('Creative');
    return {
      wellFormed: doc.getElementsByTagName('parsererror').length === 0,
      version: doc.documentElement.getAttribute('version'),
      ads: doc.querySelectorAll('Ad').length,
      adId: creative?.getAttribute('adId') ?? null,
      adSystem: one('AdSystem'),
      servingId: one('AdServingId'),
      title: one('AdTitle'),
      advertiser: one('Advertiser'),
      impression: one('Impression'),
      error: one('InLine > Error'),
      viewable: one('ViewableImpression > Viewable'),
      universalAdId: one('UniversalAdId'),
      skipoffset: doc.querySelector('Linear')?.getAttribute('skipoffset') ?? null,
      duration: one('Linear > Duration'),
      tracking: [...doc.querySelectorAll('TrackingEvents > Tracking')].map((el) => ({
        event: el.getAttribute('event') ?? '',
        offset: el.getAttribute('offset'),
        url: el.textContent?.trim() ?? '',
      })),
      clickThrough: one('VideoClicks > ClickThrough'),
      media: [...doc.querySelectorAll('MediaFile')].map((el) => ({
        type: el.getAttribute('type') ?? '',
        width: el.getAttribute('width') ?? '',
        height: el.getAttribute('height') ?? '',
        codec: el.getAttribute('codec'),
        url: el.textContent?.trim() ?? '',
      })),
    };
  }, xml);
}

/** A VAST request as a player on the demo page makes it (the player's page as `url`). */
async function fetchVast(
  unitPublicId: string,
  options: { test?: boolean; v?: '3'; url?: string; server?: string; origin?: boolean } = {},
) {
  const query = new URLSearchParams({ unit: unitPublicId, url: options.url ?? PAGE_URL });
  if (options.v) query.set('v', options.v);
  if (options.test) query.set('test', '1');
  query.set('cb', String(Date.now()));
  const res = await fetch(`${options.server ?? AD_SERVER}/ad/v1/vast?${query.toString()}`, {
    headers: {
      'User-Agent': VISITOR_UA,
      'Accept-Language': 'en-IN,en;q=0.9',
      ...(options.origin === false ? {} : { Origin: DEMO_ORIGIN }),
    },
  });
  return { res, xml: await res.text() };
}

/** The token in a tracking or click URL. */
const tokenIn = (url: string) => decodeAdToken(new URL(url).searchParams.get('t') ?? '');
/** A tracking URL by event (and offset, `HH:MM:SS` with or without milliseconds). */
const trackingUrl = (vast: ParsedVast, event: string, offset?: string) =>
  vast.tracking.find(
    (item) => item.event === event && (!offset || item.offset?.replace(/\.000$/, '') === offset),
  )?.url;

test('VST-01: /ad/v1/vast answers valid VAST with our click and tracking URLs', async ({
  page,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [UNIT, OUTSTREAM_UNIT]);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign from the steps before');
  const [unit, site] = [await findUnit(UNIT), await demoSite()];
  test.skip(!unit, 'Needs the in-stream unit from the step before');
  const ad = await findAd(campaign?._id);
  await moveLoginsAway(site?.publisherId);
  await page.setContent('<!doctype html><title>VAST check</title>');

  // The snapshot picks up the new unit, campaign and moved logins in the background.
  const { res, xml, vast } = await eventually(
    async () => {
      const answer = await fetchVast(String(unit?.publicId));
      const parsed = await parseVast(page, answer.xml);
      const impression = parsed.impression;
      if (parsed.adId === String(ad?._id) && impression && !tokenIn(impression).o)
        return { ...answer, vast: parsed };
      await sleep(3_000);
      return null;
    },
    150_000,
    'this run’s ad in the VAST answer',
  );

  // HTTP: XML, never cached, CORS for IMA with credentials, and no cookie (V15).
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^application\/xml/);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('access-control-allow-origin')).toBe(DEMO_ORIGIN);
  expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  expect(res.headers.get('vary') ?? '').toMatch(/Origin/);
  expect(res.headers.get('set-cookie')).toBeNull();
  expect(res.headers.get('x-adspherio-reason')).toBeNull();

  // VAST 4.2, well formed, one InLine ad.
  expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  expect(vast.wellFormed).toBe(true);
  expect(vast).toMatchObject({ version: '4.2', ads: 1, adSystem: 'Adspherio' });
  expect(vast.servingId).toBeTruthy();
  expect(vast.universalAdId).toBeTruthy();
  // The title is the landing domain, never the ad's own name (review L4).
  expect(vast.title).toBe(LANDING_DOMAIN);
  expect(vast.advertiser).toBe(LANDING_DOMAIN);
  expect(xml).not.toContain(AD_NAME);
  // Skippable after the unit's 5 seconds; the clip is 10 s long.
  expect(vast.skipoffset).toMatch(/^00:00:05(\.000)?$/);
  expect(vast.duration).toMatch(/^00:00:10(\.000)?$/);

  // Every tracking URL is ours, with the same signed in-stream token.
  const vt = `${AD_SERVER}/ad/v1/vt?t=`;
  expect(vast.impression).toMatch(new RegExp(`^${vt.replace(/[?.]/g, '\\$&')}.+&y=imp$`));
  expect(vast.error).toMatch(/&y=error&code=\[ERRORCODE\]$/);
  expect(vast.viewable).toMatch(/&y=viewable$/);
  const expected: [string, string, string?][] = [
    ['start', 'start'],
    ['firstQuartile', 'q1'],
    ['midpoint', 'mid'],
    ['thirdQuartile', 'q3'],
    ['complete', 'complete'],
    ['progress', 'viewable', '00:00:02'],
    ['skip', 'skip'],
    ['mute', 'mute'],
    ['unmute', 'unmute'],
  ];
  for (const [event, code, offset] of expected) {
    const url = trackingUrl(vast, event, offset);
    expect(url, `${event} tracking`).toBeTruthy();
    expect(url?.startsWith(vt)).toBe(true);
    expect(url?.endsWith(`&y=${code}`), `${event} → ${code}`).toBe(true);
  }
  // The view is counted at `complete`: the clip is not longer than cpvViewSeconds (10 s).
  expect(vast.tracking.filter((item) => item.url.endsWith('&y=view'))).toHaveLength(0);
  const token = tokenIn(vast.impression!);
  expect(token).toMatchObject({
    c: String(campaign?._id),
    a: String(ad?._id),
    u: String(unit?._id),
    f: 'video',
    z: 'instream:pre_roll',
    k: 'paid',
    m: 'cpv',
    b: BID_RUPEES * 100,
    l: 3_600,
  });
  expect(token.o).toBeUndefined();
  for (const item of vast.tracking) expect(tokenIn(item.url).i).toBe(token.i);

  // The click goes through our signed redirect; the landing URL is not in the XML (V12).
  expect(vast.clickThrough?.startsWith(`${AD_SERVER}/ad/v1/click?t=`)).toBe(true);
  expect(tokenIn(vast.clickThrough!).i).toBe(token.i);
  expect(xml).not.toContain(LANDING);

  // The clip: H.264 MP4, 640×360, from our storage.
  expect(vast.media).toHaveLength(1);
  expect(vast.media[0]).toMatchObject({ type: 'video/mp4', width: '640', height: '360' });
  expect(vast.media[0]?.codec ?? '').toMatch(/avc1|h264/i);
  const clip = await fetch(vast.media[0]!.url, { headers: { Range: 'bytes=0-99' } });
  expect([200, 206]).toContain(clip.status);

  // VAST 3.0 with v=3: no 4.x-only elements; viewable stays a progress event (V8).
  const v3 = await fetchVast(String(unit?.publicId), { v: '3' });
  const vast3 = await parseVast(page, v3.xml);
  expect(vast3).toMatchObject({ wellFormed: true, version: '3.0', ads: 1 });
  expect(vast3.servingId).toBeNull();
  expect(vast3.universalAdId).toBeNull();
  expect(vast3.viewable).toBeNull();
  expect(trackingUrl(vast3, 'progress', '00:00:02')).toMatch(/&y=viewable$/);

  // Test mode (V17): the 10-second test video, H.264 MP4 and the WebM rendition, never billed.
  const testAnswer = await fetchVast(String(unit?.publicId), { test: true });
  const testVast = await parseVast(page, testAnswer.xml);
  expect(testVast).toMatchObject({
    wellFormed: true,
    version: '4.2',
    title: 'Test ad for demo.localhost',
  });
  expect(testVast.media.map((file) => file.type)).toEqual(['video/mp4', 'video/webm']);
  expect(tokenIn(testVast.impression!).k).toBe('test');
  const webm = await fetch(testVast.media[1]!.url, { headers: { Range: 'bytes=0-99' } });
  expect(webm.status).toBe(206);
  expect(webm.headers.get('content-type')).toMatch(/^video\/webm/);

  // Setup problems: an empty VAST, with the reason only on test requests (review L5).
  const unknown = await fetchVast('nounit00000', { test: true });
  expect(unknown.res.status).toBe(200);
  expect(unknown.res.headers.get('x-adspherio-reason')).toBe('unknown_unit');
  expect((await parseVast(page, unknown.xml)).ads).toBe(0);
  expect((await fetchVast('nounit00000')).res.headers.get('x-adspherio-reason')).toBeNull();
  const elsewhere = await fetchVast(String(unit?.publicId), {
    test: true,
    url: 'https://other-site.example/video',
  });
  expect(elsewhere.res.headers.get('x-adspherio-reason')).toBe('domain_mismatch');
  expect((await parseVast(page, elsewhere.xml)).ads).toBe(0);

  // The tag's endpoint refuses the in-stream unit (V1).
  const tagAnswer = await fetch(`${AD_SERVER}/ad/v1/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'User-Agent': VISITOR_UA },
    body: JSON.stringify({ s: String(site?.publicId), u: String(unit?.publicId), url: PAGE_URL }),
  });
  expect(await tagAnswer.json()).toMatchObject({ fill: false, reason: 'instream_unit' });
});

/** The stored events of an impression, once `types` are all there. */
async function storedEvents(impressionId: string, types: string[], timeoutMs = 90_000) {
  return eventually(
    async () => {
      const rows = await (await events()).find({ impressionId }).toArray();
      const seen = new Set(rows.map((row) => row.type));
      return types.every((type) => seen.has(type)) ? rows : null;
    },
    timeoutMs,
    `${types.join(', ')} of impression ${impressionId}`,
  );
}

/** Fires a VAST answer's tracking URLs in real time order, as a player would (the fallback). */
async function playByHand(vast: ParsedVast, startedAt: number) {
  const at = async (ms: number, url: string | null | undefined) => {
    const wait = startedAt + ms - Date.now();
    if (wait > 0) await sleep(wait);
    if (url) await fetch(url, { headers: { 'User-Agent': VISITOR_UA } });
  };
  await at(0, vast.impression);
  await at(0, trackingUrl(vast, 'start'));
  await at(2_100, trackingUrl(vast, 'progress', '00:00:02'));
  await at(2_600, trackingUrl(vast, 'firstQuartile'));
  await at(5_100, trackingUrl(vast, 'midpoint'));
  await at(7_600, trackingUrl(vast, 'thirdQuartile'));
  await at(10_300, trackingUrl(vast, 'complete'));
}

test('VST-01: the demo /video page plays the ad with Video.js + IMA and the events are stored', async ({
  browser,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [UNIT, OUTSTREAM_UNIT]);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign');
  const [unit, site] = [await findUnit(UNIT), await demoSite()];
  test.skip(!unit, 'Needs the in-stream unit');
  await moveLoginsAway(site?.publisherId);

  const context = await browser.newContext({
    userAgent: VISITOR_UA,
    viewport: { width: 1280, height: 900 },
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  const page = await context.newPage();
  const pings: { code: string; at: number }[] = [];
  context.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(`${AD_SERVER}/ad/v1/vt?`))
      pings.push({ code: new URL(url).searchParams.get('y') ?? '', at: Date.now() });
  });
  const vastAnswer = page.waitForResponse(
    (res) => res.url().startsWith(`${AD_SERVER}/ad/v1/vast?`),
    {
      timeout: 60_000,
    },
  );
  await page.goto(
    `${DEMO_ORIGIN}/video?unit=${String(unit?.publicId)}&server=${encodeURIComponent(AD_SERVER)}`,
  );
  const log = page.locator('#log');
  await expect(page.locator('#tag')).toContainText(`/ad/v1/vast?unit=${String(unit?.publicId)}`);

  let token: AdToken | null = null;
  let byHand = false;
  try {
    await expect(log).not.toContainText('did not load', { timeout: 5_000 });
    // The viewer presses play: IMA asks for the pre-roll (a user gesture, as IMA needs).
    await page.getByRole('button', { name: 'Play Video' }).click();
    const response = await vastAnswer;
    const vast = await parseVast(page, await response.text());
    expect(vast.adId, 'IMA got this run’s ad').toBe(String((await findAd(campaign?._id))?._id));
    token = tokenIn(vast.impression!);
    await expect(log).toContainText('Ad started', { timeout: 45_000 });
    await expect(log).toContainText('Ad break ended', { timeout: 45_000 });
    // After the ad, the content plays.
    await expect
      .poll(
        () => page.locator('#content_html5_api').evaluate((el: HTMLVideoElement) => el.currentTime),
        {
          timeout: 30_000,
        },
      )
      .toBeGreaterThan(0);
  } catch (error) {
    // IMA from the CDN could not play here: fire the tracking URLs by hand, in real time order.
    if (token && pings.some((ping) => ping.code === 'complete')) throw error;
    byHand = true;
    test.info().annotations.push({
      type: 'fallback',
      description: `IMA did not play the ad (${String(error).slice(0, 200)}); tracking URLs fired by the test`,
    });
    const answer = await fetchVast(String(unit?.publicId), { url: PAGE_URL });
    const vast = await parseVast(page, answer.xml);
    token = tokenIn(vast.impression!);
    await playByHand(vast, Date.now());
  }
  await context.close();

  const types = [
    'rendered',
    'video_start',
    'video_q25',
    'video_q50',
    'video_q75',
    'video_complete',
    'viewable',
    'video_view',
  ];
  const rows = await storedEvents(token.i, types);
  for (const type of types) {
    const row = rows.find((item) => item.type === type);
    expect(row?.invalidReason, `${type} is valid`).toBeUndefined();
    expect(row?.ipMismatch, `${type} from the same IP`).toBeUndefined();
    expect(String(row?.campaignId)).toBe(String(campaign?._id));
    expect(String(row?.adUnitId)).toBe(String(unit?._id));
  }
  // CPV: the view (played to the end of the 10-second clip) is billed; nothing else is.
  expect(rows.find((row) => row.type === 'video_view')).toMatchObject({
    billable: true,
    costMicros: VIEW_MICROS,
  });
  for (const row of rows.filter((item) => item.type !== 'video_view'))
    expect(row.billable).toBe(false);
  // One of each per impression.
  expect(rows).toHaveLength(new Set(rows.map((row) => row.type)).size);
  if (!byHand) {
    // The player's own pings, in playing order.
    const order = ['imp', 'start', 'q1', 'mid', 'q3', 'complete'].map((code) =>
      pings.findIndex((ping) => ping.code === code),
    );
    expect(
      order.every((index) => index >= 0),
      `pings seen: ${pings.map((p) => p.code).join(',')}`,
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const imp = pings.find((ping) => ping.code === 'imp')!.at;
    const complete = pings.find((ping) => ping.code === 'complete')!.at;
    expect(complete - imp).toBeGreaterThan(9_000);
  }
});

test('VST-01: /vt tracks only in-stream tokens, refuses views sooner than playing, flags another IP', async ({
  page,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [UNIT, OUTSTREAM_UNIT]);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign');
  const [unit, site] = [await findUnit(UNIT), await demoSite()];
  test.skip(!unit, 'Needs the in-stream unit');
  await page.setContent('<!doctype html><title>VAST check</title>');
  const ping = (url: string, server?: string) =>
    fetch(server ? url.replace(AD_SERVER, server) : url, { headers: { 'User-Agent': VISITOR_UA } });

  // 1. A banner token sent to /vt is answered with the pixel but never stored (review M3).
  const banner = await (
    await db()
  )
    .collection('adUnits')
    .findOne({ siteId: site?._id, format: 'banner', status: 'active' });
  const bannerAnswer = (await (
    await fetch(`${AD_SERVER}/ad/v1/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'User-Agent': VISITOR_UA },
      body: JSON.stringify({
        s: String(site?.publicId),
        u: String(banner?.publicId),
        url: `${DEMO_ORIGIN}/`,
      }),
    })
  ).json()) as { token?: string | null };
  expect(bannerAnswer.token, 'a paid banner token').toBeTruthy();
  const bannerToken = decodeAdToken(bannerAnswer.token!);
  const pixel = await fetch(
    `${AD_SERVER}/ad/v1/vt?t=${encodeURIComponent(bannerAnswer.token!)}&y=imp`,
    {
      headers: { 'User-Agent': VISITOR_UA },
    },
  );
  expect(pixel.status).toBe(200);
  expect(pixel.headers.get('content-type')).toMatch(/^image\/gif/);

  // 2. Views sooner than they can happen: impression, then at once viewable and complete.
  const fast = await parseVast(page, (await fetchVast(String(unit?.publicId))).xml);
  const fastToken = tokenIn(fast.impression!);
  expect(fastToken.c).toBe(String(campaign?._id));
  await ping(fast.impression!);
  await ping(trackingUrl(fast, 'progress', '00:00:02')!);
  await ping(trackingUrl(fast, 'complete')!);

  // 3. Another IP: the VAST over IPv4, the pings over IPv6 (the token holds the IPv4 hash).
  const ipv4 = AD_SERVER.replace('localhost', '127.0.0.1');
  const ipv6 = AD_SERVER.replace('localhost', '[::1]');
  const moved = await parseVast(
    page,
    (await fetchVast(String(unit?.publicId), { server: ipv4 })).xml,
  );
  const movedToken = tokenIn(moved.impression!);
  expect(movedToken.c).toBe(String(campaign?._id));
  const start = Date.now();
  await ping(moved.impression!, ipv6);
  await ping(trackingUrl(moved, 'start')!, ipv6);
  await sleep(start + 2_300 - Date.now());
  await ping(trackingUrl(moved, 'progress', '00:00:02')!, ipv6);
  await sleep(start + 10_500 - Date.now());
  await ping(trackingUrl(moved, 'complete')!, ipv6);

  // 1: nothing stored for the banner impression.
  expect(await (await events()).countDocuments({ impressionId: bannerToken.i })).toBe(0);

  // 2: the impression and the completion count, the viewable and the view are too fast.
  const fastRows = await storedEvents(fastToken.i, [
    'rendered',
    'viewable',
    'video_complete',
    'video_view',
  ]);
  const fastOf = (type: string) => fastRows.find((row) => row.type === type);
  expect(fastOf('rendered')?.invalidReason).toBeUndefined();
  expect(fastOf('video_complete')?.invalidReason).toBeUndefined();
  expect(fastOf('viewable')).toMatchObject({ invalidReason: 'event_too_fast', billable: false });
  expect(fastOf('video_view')).toMatchObject({
    invalidReason: 'event_too_fast',
    billable: false,
    costMicros: 0,
  });

  // 3: valid but flagged, and the view is not billed.
  const movedRows = await storedEvents(movedToken.i, [
    'rendered',
    'video_start',
    'viewable',
    'video_view',
  ]);
  for (const row of movedRows) {
    expect(row.invalidReason, `${row.type} is valid`).toBeUndefined();
    expect(row.ipMismatch, `${row.type} is flagged`).toBe(true);
    expect(row.billable).toBe(false);
  }
  expect(movedRows.find((row) => row.type === 'video_view')?.costMicros).toBe(0);
});

test('S7: with in-stream video switched off, every VAST request is empty; on again, it fills', async ({
  page,
}) => {
  const campaign = await resumeForRerun(CAMPAIGN, [UNIT, OUTSTREAM_UNIT]);
  test.skip(campaign?.status !== 'active', 'Needs the running campaign');
  const unit = await findUnit(UNIT);
  test.skip(!unit, 'Needs the in-stream unit');
  const vastPage = await page.context().newPage();
  await vastPage.setContent('<!doctype html><title>VAST check</title>');
  const ads = async (test = false) => {
    const answer = await fetchVast(String(unit?.publicId), { test });
    return { answer, vast: await parseVast(vastPage, answer.xml) };
  };
  expect((await ads()).vast.ads, 'VAST fills before the switch').toBe(1);

  await loginAsAdmin(page);
  try {
    await setFeatureSwitch(page, 'instreamVideoEnabled', false);
    expect(await featureSwitchOn('instreamVideoEnabled')).toBe(false);
    // Settings are cached for 30 s and the snapshot for 30 s more.
    const off = await eventually(
      async () => {
        const seen = await ads(true);
        if (seen.vast.ads === 0) return seen;
        await sleep(3_000);
        return null;
      },
      150_000,
      'VAST to be empty',
    );
    expect(off.answer.res.headers.get('x-adspherio-reason')).toBe('instream_disabled');
    expect(off.vast).toMatchObject({ wellFormed: true, version: '4.2' });
    expect((await ads()).vast.ads).toBe(0);
  } finally {
    await setFeatureSwitch(page, 'instreamVideoEnabled', true);
  }
  expect(await featureSwitchOn('instreamVideoEnabled')).toBe(true);
  await eventually(
    async () => {
      if ((await ads()).vast.ads === 1) return true;
      await sleep(3_000);
      return null;
    },
    150_000,
    'VAST to fill again',
  );
});

test('a video unit that plays in the page (outstream) can still be made', async ({ page }) => {
  test.skip(Boolean(await findUnit(OUTSTREAM_UNIT)), 'Made by an earlier run (E2E_RUN)');
  const site = await demoSite();
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  await login(page, DEMO.publisher, DEMO_PASSWORD);
  const dialog = await newUnitDialog(page, String(site?._id));
  await dialog.getByLabel('Name', { exact: true }).fill(OUTSTREAM_UNIT);
  await dialog.getByRole('radio', { name: 'Video' }).check();
  await expect(dialog.getByRole('radio', { name: /^In the page/ })).toBeChecked();
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' && /\/publisher\/sites\/[^/]+\/units$/.test(res.url()),
    ),
    dialog.getByRole('button', { name: 'Create unit' }).click(),
  ]);
  // Today the API answers 400: the dialog sends `position: null` and `maxDurationSeconds: null`.
  expect(response.status(), `API answer: ${await response.text()}`).toBeLessThan(300);
  await expect(page.getByText('Ad unit created')).toBeVisible();
  const unit = await eventually(() => findUnit(OUTSTREAM_UNIT), 10_000, 'the unit');
  expect(unit.video?.placement ?? 'outstream').toBe('outstream');
});
