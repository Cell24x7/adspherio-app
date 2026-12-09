/**
 * The publisher's way to money (QA-03), on the local stack:
 * a new publisher signs up and is approved, adds a website, proves ownership with the meta tag,
 * an admin approves the website, and the publisher creates an ad unit. Then the month is closed:
 * the admin makes the payouts, approves this one and marks it paid with the UTR, and the
 * publisher sees it paid.
 *
 * The site check is answered by a small server here (SITE_CHECK_DEV_ORIGIN, local only). A month
 * cannot pass in a test, so the finished month's earnings and the approved KYC are written to the
 * database; finalising after the hold and the KYC review are covered by the API tests.
 */
import { createServer, type Server } from 'node:http';

import { expect, test } from '@playwright/test';
import type { ObjectId } from 'mongodb';

import {
  choose,
  closeDb,
  db,
  eventually,
  latestEmail,
  linkIn,
  login,
  loginAsAdmin,
} from '../helpers';

// E2E_RUN reuses the accounts of an earlier run (to rerun one step with --grep).
const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const PUBLISHER = {
  name: 'Kavya Nair',
  email: `e2e-pub-${RUN}@example.com`,
  password: 'E2e test pass 2',
};
const DOMAIN = `e2e-${RUN}.com`;
/** Last digits of the bank account: tells this run's payout apart in the admin list. */
const LAST4 = String(Date.now() % 10_000).padStart(4, '0');
/** Where the API looks for the site locally (apps/api/.env SITE_CHECK_DEV_ORIGIN). */
const SITE_CHECK_PORT = Number(process.env.E2E_SITE_CHECK_PORT ?? 4599);

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

let siteServer: Server | undefined;

/** Answers the API's ownership check with the site's meta tag and its ads.txt line. */
test.beforeAll(async () => {
  siteServer = createServer((req, res) => {
    void (async () => {
      const domain = String(req.headers['x-adspherio-site'] ?? '');
      const site = await (
        await db()
      )
        .collection<{ verification?: { token?: string } }>('sites')
        .findOne({ domain });
      const token = site?.verification?.token ?? '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><meta name="adspherio-site-verification" content="${token}"></head><body>${token}</body></html>`,
      );
    })();
  });
  await new Promise<void>((resolve) => siteServer?.listen(SITE_CHECK_PORT, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  await new Promise((resolve) => siteServer?.close(resolve));
  await closeDb();
});

const userId = async () =>
  (await (await db()).collection('users').findOne({ email: PUBLISHER.email }))?._id as ObjectId;

test('a new publisher signs up, confirms the email and fills the profile', async ({ page }) => {
  await page.goto('/signup?role=publisher');
  await page.getByLabel('Your name').fill(PUBLISHER.name);
  await page.getByLabel(/email/i).first().fill(PUBLISHER.email);
  await page.getByLabel('Mobile number').fill('9876501234');
  await page.getByRole('textbox', { name: 'Password' }).fill(PUBLISHER.password);
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/check-email/);

  const email = await latestEmail(PUBLISHER.email, /confirm|verify/i);
  await page.goto(linkIn(email, '/verify-email'));
  await expect(page.getByText(/confirmed|verified/i).first()).toBeVisible();

  await login(page, PUBLISHER.email, PUBLISHER.password);
  await expect(page).toHaveURL(/onboarding/);
  await page.getByLabel('Full name').fill(PUBLISHER.name);
  await page.getByLabel('Phone').fill('9876501234');
  await page.getByLabel('Address line 1').fill('4 MG Road');
  await page.getByLabel('City').fill('Kochi');
  await choose(page, 'State', 'Kerala');
  await page.getByLabel('Pincode').fill('682011');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page).toHaveURL(/pending/);
});

test('an admin approves the publisher', async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto(`/admin/users/${String(await userId())}`);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page
    .locator('[role=alertdialog], [role=dialog]')
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(page.getByText('Account approved')).toBeVisible({ timeout: 45_000 });
});

test('the publisher adds a website and proves ownership with the meta tag', async ({ page }) => {
  await login(page, PUBLISHER.email, PUBLISHER.password);
  await page.goto('/publisher/sites');
  // Already there when an earlier run is repeated with E2E_RUN.
  if (!(await (await db()).collection('sites').findOne({ domain: DOMAIN }))) {
    await page.getByRole('button', { name: 'Add website' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Website address').fill(DOMAIN);
    await dialog.getByLabel('Name', { exact: true }).fill('Kochi Food Diaries');
    await choose(page, 'Main topic', 'Food');
    await dialog.getByRole('button', { name: 'Add website' }).click();
    await expect(page.getByText(`${DOMAIN} added`)).toBeVisible();
  }

  const site = await (await db()).collection('sites').findOne({ domain: DOMAIN });
  await page.goto(`/publisher/sites/${String(site?._id)}`);
  await page.getByRole('tab', { name: 'Verification and ads.txt' }).click();
  await page.getByRole('button', { name: 'Verify now' }).click();
  await expect(page.getByText(/reviewing your website/i).first()).toBeVisible();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
});

test('an admin approves the website', async ({ page }) => {
  const site = await (await db()).collection('sites').findOne({ domain: DOMAIN });
  expect(site?.status).toBe('pending_approval');
  await loginAsAdmin(page);
  await page.goto(`/admin/sites/${String(site?._id)}`);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page
    .locator('[role=alertdialog], [role=dialog]')
    .getByRole('button', { name: 'Approve' })
    .click();
  await eventually(
    async () => (await db()).collection('sites').findOne({ domain: DOMAIN, status: 'approved' }),
    15_000,
    'the website to be approved',
  );
});

test('the publisher creates a banner ad unit and gets its code', async ({ page }) => {
  await login(page, PUBLISHER.email, PUBLISHER.password);
  const site = await (await db()).collection('sites').findOne({ domain: DOMAIN });
  await page.goto(`/publisher/sites/${String(site?._id)}`);
  await page.getByRole('tab', { name: 'Ad units' }).click();
  await page.getByRole('button', { name: 'New ad unit' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Article top');
  await dialog.getByRole('button', { name: 'Create unit' }).click();
  await expect(page.getByText('Ad unit created')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Add the code to your website' })).toBeVisible();
  await expect(page.getByText(/data-unit|adspherio/).first()).toBeVisible();
  const unit = await (await db()).collection('adUnits').findOne({ siteId: site?._id });
  expect(unit?.status).toBe('active');
});

test('month close: the admin pays the month and the publisher sees it paid', async ({ page }) => {
  const database = await db();
  const publisherId = await userId();
  const site = await database.collection('sites').findOne({ domain: DOMAIN });
  // A finished month after its hold period: ₹1,500 earned, ready to pay, and approved KYC.
  await database.collection('kyc').insertOne({
    userId: publisherId,
    status: 'approved',
    statusHistory: [{ status: 'approved', at: new Date() }],
    pan: { numberEnc: 'e2e', last4: '234F', hash: `e2e-${RUN}`, name: PUBLISHER.name },
    bank: {
      accountNumberEnc: 'e2e',
      accountLast4: LAST4,
      ifsc: 'HDFC0001234',
      holderName: PUBLISHER.name,
      bankName: 'HDFC Bank',
    },
    preferredMethod: 'bank_transfer',
    documents: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await database.collection('publisherEarnings').insertMany(
    ['2026-10-10', '2026-10-11', '2026-10-12'].map((date) => ({
      publisherId,
      siteId: site?._id,
      date,
      month: '2026-10',
      grossRevenueMicros: 714_285_714,
      commissionBps: 3000,
      estimatedEarningMicros: 500_000_000,
      invalidDeductionMicros: 0,
      finalEarningPaise: 50_000,
      stage: 'available',
      finalisedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  );

  await loginAsAdmin(page);
  await page.goto('/admin/finance');
  await page.getByRole('tab', { name: 'Payouts' }).click();
  await page.getByRole('button', { name: 'Make payouts' }).click();
  await expect(page.getByText('Batch updated')).toBeVisible();
  const payout = await eventually(
    () => database.collection('payouts').findOne({ publisherId }),
    15_000,
    'the payout',
  );
  expect(payout.netPaise).toBeGreaterThan(0);

  const row = () => page.getByRole('row').filter({ hasText: `••••${LAST4}` });
  await page.reload();
  await page.getByRole('tab', { name: 'Payouts' }).click();
  await row().getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: 'Approve' }).click();
  await expect(page.getByText('Payout approved')).toBeVisible();
  await row().getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: 'Mark paid…' }).click();
  const ask = page.getByRole('dialog');
  await ask.getByLabel('UTR / reference').fill(`UTR${RUN.toUpperCase()}`);
  await ask.getByRole('button', { name: 'Mark paid' }).click();
  await expect(page.getByText('Marked paid')).toBeVisible();
  await expect(row().getByText(/paid/i).first()).toBeVisible();
  const paid = await database.collection('payouts').findOne({ _id: payout._id });
  expect(paid).toMatchObject({ status: 'paid', utr: `UTR${RUN.toUpperCase()}` });
  expect(
    await database.collection('publisherEarnings').countDocuments({ payoutId: payout._id }),
  ).toBe(3);

  await page.context().clearCookies();
  await login(page, PUBLISHER.email, PUBLISHER.password);
  await page.goto('/publisher/payouts');
  await expect(page.getByText(/paid/i).first()).toBeVisible();
  await expect(page.getByText(`UTR${RUN.toUpperCase()}`).first()).toBeVisible();
});
