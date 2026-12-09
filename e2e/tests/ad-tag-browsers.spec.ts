/**
 * The ad tag in each browser (QA-02, TAG-01 to TAG-05): Chrome, Firefox, Safari (WebKit), Edge
 * when installed, and phone sizes of Chrome and Safari. On the publisher demo page it asks for the
 * banner and the video ad, shows them, and sends its events. Runs once per `tag-*` project.
 */
import { readFileSync } from 'node:fs';

import { expect, test, type Page, type Response, type Route } from '@playwright/test';

import { closeDb, db } from '../helpers';

/** The API that serves the tag and the ads locally. */
const AD_SERVER = process.env.E2E_AD_SERVER_URL ?? 'http://localhost:4000';

test.afterAll(closeDb);

/** A 4-second H.264 clip, served in place of the ad's video file (local data may point nowhere). */
const CLIP = readFileSync(new URL('../fixtures/sample.mp4', import.meta.url));

/** Serves the clip with byte ranges: Safari only plays video from servers that support them. */
async function serveClip(route: Route) {
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
  if (!range) {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' },
      body: CLIP,
    });
    return;
  }
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), CLIP.length - 1) : CLIP.length - 1;
  await route.fulfill({
    status: 206,
    headers: {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${CLIP.length}`,
    },
    body: CLIP.subarray(start, end + 1),
  });
}

interface Answer {
  fill: boolean;
  kind?: string;
  reason?: string;
}

/** Waits for the ad server's answer for one unit. */
function answerFor(page: Page, unitId: string): Promise<Response> {
  return page.waitForResponse(
    (res) =>
      res.url().includes('/ad/v1/request') && (res.request().postData() ?? '').includes(unitId),
    { timeout: 30_000 },
  );
}

const eventsSent = (page: Page) =>
  page.waitForResponse((res) => res.url().includes('/ad/v1/events'), { timeout: 30_000 });

test('the tag shows the banner and the video ad and sends its events', async ({ page }) => {
  const database = await db();
  const site = await database
    .collection('sites')
    .findOne({ domain: 'demo.localhost', status: 'approved' });
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  const units = await database
    .collection('adUnits')
    .find({ siteId: site?._id, status: 'active' })
    .toArray();
  const banner = units.find((unit) => unit.format === 'banner');
  const video = units.find((unit) => unit.format === 'video');
  expect(banner && video).toBeTruthy();

  // A real visitor, not an automated one: the tag drops automated traffic (TAG-06).
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  await page.route(/\.(mp4|webm)(\?|$)/, serveClip);

  // Both answers are watched from the start: on small screens the video is near enough to load
  // with the page.
  const bannerAnswer = answerFor(page, String(banner?.publicId));
  const videoAnswer = answerFor(page, String(video?.publicId));
  const firstEvents = eventsSent(page);
  await page.goto(
    `http://demo.localhost:4600/?site=${String(site?.publicId)}&banner=${String(banner?.publicId)}&video=${String(video?.publicId)}&server=${encodeURIComponent(AD_SERVER)}`,
  );

  // Banner: answered, shown in its sandboxed frame, and "rendered" sent.
  const bannerRes = await bannerAnswer;
  expect(bannerRes.status()).toBe(200);
  const bannerBody = (await bannerRes.json()) as Answer;
  expect(bannerBody.fill, `banner not filled: ${bannerBody.reason ?? ''}`).toBe(true);
  const bannerSlot = page.locator('#banner-slot');
  await expect(bannerSlot.locator('iframe').first()).toBeVisible({ timeout: 20_000 });
  expect((await bannerSlot.boundingBox())?.height ?? 0).toBeGreaterThan(40);
  expect((await firstEvents).ok()).toBe(true);

  // Video: loads when it comes near the screen.
  const videoSlot = page.locator('#video-slot');
  await videoSlot.scrollIntoViewIfNeeded();
  const videoRes = await videoAnswer;
  expect(videoRes.status()).toBe(200);
  const videoBody = (await videoRes.json()) as Answer;
  expect(videoBody.fill, `video not filled: ${videoBody.reason ?? ''}`).toBe(true);
  await expect.poll(async () => (await videoSlot.boundingBox())?.height ?? 0).toBeGreaterThan(100);
  // The player is in a shadow root; Playwright's locators look inside it. Muted autoplay starts.
  const player = videoSlot.locator('video');
  await expect(player).toBeVisible();
  await expect
    .poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(0.5);
  // A failed video would hide the slot: it must still be there after playing.
  await expect(videoSlot.locator('.adspherio-unit')).toBeVisible();
});
