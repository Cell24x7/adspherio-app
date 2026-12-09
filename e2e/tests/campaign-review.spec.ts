/**
 * An advertiser's campaign from draft to running (QA-03), on the local stack with the demo data:
 * the demo advertiser makes a banner campaign in the wizard (name, a 300×250 image, budget,
 * placement, targeting), submits it, and an admin approves the ad. The campaign then runs.
 */
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import {
  DEMO,
  DEMO_PASSWORD,
  choose,
  closeDb,
  db,
  eventually,
  login,
  loginAsAdmin,
} from '../helpers';

const RUN = process.env.E2E_RUN ?? Date.now().toString(36);
const CAMPAIGN = `E2E Diwali ${RUN}`;
const BANNER = fileURLToPath(new URL('../fixtures/banner-300x250.png', import.meta.url));

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);
test.afterAll(closeDb);

const findCampaign = async () => (await db()).collection('campaigns').findOne({ name: CAMPAIGN });

test('the advertiser makes a banner campaign in the wizard and submits it', async ({ page }) => {
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto('/advertiser/campaigns/new');

  // 1. Basics: banner, pay per click at the suggested bid.
  await page.getByLabel('Campaign name').fill(CAMPAIGN);
  await page.getByRole('radio', { name: /Banner/ }).check();
  await page.getByRole('button', { name: 'Use suggested' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/setup/);

  // 2. Ads: one banner in 300×250.
  await page.getByRole('button', { name: 'Add banner ad' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Ad name').fill('Diwali 300x250');
  await choose(page, 'Ad category', 'Fashion');
  await editor.getByLabel('Landing page').fill('https://shreefashion.example/diwali');
  // 300×250 is chosen to start with.
  await expect(editor.getByRole('combobox', { name: 'Sizes' })).toHaveText('1 selected');
  await editor.locator('input[type=file]').first().setInputFiles(BANNER);
  // Uploaded (to storage) once it can be replaced.
  await expect(editor.getByRole('button', { name: 'Replace image' })).toBeVisible();
  await editor.getByLabel('Image description').fill('Diwali sale: 40% off ethnic wear');
  await editor.getByRole('checkbox', { name: /ad content policy/ }).check();
  await editor.getByRole('button', { name: 'Add ad' }).click();
  await expect(page.getByText('Diwali 300x250').first()).toBeVisible();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 3. Budget: ₹2,000 in total, ₹500 a day, from now.
  await page.locator('#total-budget').fill('2000');
  await page.locator('#daily-budget').fill('500');
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 4. Placement and 5. targeting: the defaults (all websites, everyone).
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // 6. Review and submit.
  await expect(page.getByText('Review and submit').first()).toBeVisible();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText(/Sent for review/)).toBeVisible();
  const campaign = await eventually(findCampaign, 10_000, 'the campaign');
  expect(campaign.status).toBe('pending_review');
});

test('an admin approves the ad and the campaign runs', async ({ page }) => {
  const campaign = await findCampaign();
  const ad = await (await db()).collection('ads').findOne({ campaignId: campaign?._id });
  expect(ad?.status).toBe('pending_review');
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
      return now && ['active', 'scheduled'].includes(String(now.status)) ? now : null;
    },
    15_000,
    'the campaign to run',
  );
  expect(['active', 'scheduled']).toContain(running.status);

  await page.context().clearCookies();
  await login(page, DEMO.advertiser, DEMO_PASSWORD);
  await page.goto(`/advertiser/campaigns/${String(campaign?._id)}`);
  await expect(page.getByRole('heading', { name: CAMPAIGN })).toBeVisible();
  await expect(page.getByText(/active|scheduled|running/i).first()).toBeVisible();
});
