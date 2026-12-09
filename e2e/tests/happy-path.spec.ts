/**
 * The main flow across all three panels (QA-03), on the local stack with the demo data:
 * a new advertiser signs up, confirms the email, fills the profile and is approved by an admin,
 * then adds funds. A publisher page with the real tag shows a paid ad; the impression is billed by
 * the minute job, and the advertiser's and publisher's reports open. Month close and payouts are
 * covered by the API tests (they need a finished month).
 */
import { expect, test } from '@playwright/test';

import {
  DEMO,
  DEMO_PASSWORD,
  choose,
  closeDb,
  db,
  eventually,
  latestEmail,
  linkIn,
  login,
  loginAsAdmin,
  sleep,
} from '../helpers';

/** The API that serves the tag and the ads locally. */
const AD_SERVER = process.env.E2E_AD_SERVER_URL ?? 'http://localhost:4000';
const RUN = Date.now().toString(36);
const ADVERTISER = {
  name: 'Meera Iyer',
  email: `e2e-${RUN}@example.com`,
  password: 'E2e test pass 1',
  business: `E2E Sweets ${RUN}`,
};
const startedAt = new Date();

test.describe.configure({ mode: 'serial' });
test.afterAll(closeDb);

test('a new advertiser signs up, confirms the email and fills the profile', async ({ page }) => {
  await page.goto('/signup?role=advertiser');
  await page.getByLabel('Your name').fill(ADVERTISER.name);
  await page.getByLabel('Work email').fill(ADVERTISER.email);
  await page.getByLabel('Mobile number').fill('9876543210');
  await page.getByRole('textbox', { name: 'Password' }).fill(ADVERTISER.password);
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/check-email/);

  const email = await latestEmail(ADVERTISER.email, /confirm|verify/i);
  await page.goto(linkIn(email, '/verify-email'));
  await expect(page.getByText(/confirmed|verified/i).first()).toBeVisible();

  await login(page, ADVERTISER.email, ADVERTISER.password);
  await expect(page).toHaveURL(/onboarding/);
  await page.getByLabel('Business or brand name').fill(ADVERTISER.business);
  await page.getByLabel('Contact person').fill(ADVERTISER.name);
  await page.getByLabel('Phone').fill('9876543210');
  await choose(page, 'Industry');
  await page.getByLabel('Address line 1').fill('12 Residency Road');
  await page.getByLabel('City').fill('Bengaluru');
  await choose(page, 'State', 'Karnataka');
  await page.getByLabel('Pincode').fill('560025');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page).toHaveURL(/pending/);
});

test('an admin approves the advertiser', async ({ page }) => {
  await loginAsAdmin(page);
  const user = await (await db()).collection('users').findOne({ email: ADVERTISER.email });
  expect(user?.status).toBe('pending_approval');
  await page.goto(`/admin/users/${String(user?._id)}`);
  await expect(page.getByRole('heading', { name: ADVERTISER.business })).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await page
    .locator('[role=alertdialog], [role=dialog]')
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByText('Account approved')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(ADVERTISER.email).first()).toBeVisible();
  await eventually(
    async () =>
      (
        await (
          await db()
        )
          .collection('users')
          .findOne({ email: ADVERTISER.email, status: 'active' })
      )?._id,
    10_000,
    'the account to be active',
  );
});

test('the advertiser adds funds through the payment window', async ({ page }) => {
  await login(page, ADVERTISER.email, ADVERTISER.password);
  await page.goto('/advertiser/wallet');
  await page.getByRole('button', { name: 'Add funds' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount to add to your wallet').fill('2000');
  await dialog.getByRole('button', { name: /^Pay / }).click();
  // Local test gateway (Razorpay Checkout in staging and production).
  await dialog.getByRole('button', { name: /^Pay / }).click();
  await expect(
    page.getByText(/added to your wallet|payment received|successful/i).first(),
  ).toBeVisible();
  await page.goto('/advertiser/wallet');
  await expect(page.getByText('₹2,000.00').first()).toBeVisible();
  const invoice = await eventually(
    async () => {
      const user = await (await db()).collection('users').findOne({ email: ADVERTISER.email });
      return (await db()).collection('invoices').findOne({ advertiserId: user?._id });
    },
    30_000,
    'the GST invoice',
  );
  expect(invoice.number).toBeTruthy();
});

test('a publisher page shows a paid ad, and the impression is billed', async ({ browser }) => {
  const database = await db();
  const site = await database.collection('sites').findOne({ domain: 'demo.localhost' });
  test.skip(!site, 'Run the M6 demo setup first (site demo.localhost)');
  const unit = await database
    .collection('adUnits')
    .findOne({ siteId: site?._id, format: 'banner', status: 'active' });
  expect(unit).toBeTruthy();

  // Locally the visitor and the publisher share one IP, and views from the publisher's own login
  // IPs are never billed (FRD-04). Move the publisher's past logins to another IP, then give the
  // ad server's snapshot time to see it: it is rebuilt in the background by the first request
  // after 30 s, so the page is opened twice (the first view warms the API and the worker).
  await database
    .collection('sessions')
    .updateMany({ userId: site?.publisherId }, { $set: { ipHash: 'e2e-elsewhere' } });
  await sleep(35_000);

  // A real visitor, not an automated one: the tag drops automated traffic (TAG-06).
  const visitor = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
  });
  const page = await visitor.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  const pageUrl = `http://demo.localhost:4600/?site=${String(site?.publicId)}&banner=${String(unit?.publicId)}&server=${encodeURIComponent(AD_SERVER)}`;
  for (const view of [1, 2]) {
    await page.goto(pageUrl);
    const slot = page.locator('#banner-slot');
    await slot.scrollIntoViewIfNeeded();
    await expect(slot.locator('iframe, img').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(view === 1 ? 6_000 : 3_000);
  }
  await visitor.close();

  const billed = await eventually(
    () =>
      database.collection('events').findOne({
        siteId: site?._id,
        at: { $gte: startedAt },
        billable: true,
        billingBatchId: { $exists: true },
      }),
    150_000,
    'the impression to be billed by the minute job',
  );
  expect(billed.costMicros).toBeGreaterThan(0);
});

test('the reports open for the advertiser and the publisher', async ({ browser }) => {
  for (const [email, path, heading] of [
    [DEMO.advertiser, '/advertiser/reports', 'Reports'],
    [DEMO.publisher, '/publisher/reports', 'Reports'],
    [DEMO.publisher, '/publisher/payouts', 'Payouts'],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await login(page, email, DEMO_PASSWORD);
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
    await context.close();
  }
});
