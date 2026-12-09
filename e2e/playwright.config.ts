/**
 * End-to-end test (QA-03) against the local stack. Before running:
 *   pnpm infra:up && pnpm --filter @adspherio/api db:seed:demo && pnpm dev
 * then: pnpm --filter @adspherio/e2e e2e
 * The main flow uses the installed Google Chrome. The ad tag check (QA-02) also runs in
 * Firefox, Safari (WebKit) and phone sizes: `npx playwright install firefox webkit` once.
 * Local only: it resets the demo admin's two-factor login and reads emails from Mailpit.
 */
import { existsSync } from 'node:fs';

import { defineConfig, devices } from '@playwright/test';

/** Edge runs only where it is installed (it is Chromium inside, so Chrome covers it elsewhere). */
const hasEdge = existsSync('/Applications/Microsoft Edge.app') || process.env.E2E_EDGE === '1';
const TAG = /ad-tag-browsers/;

export default defineConfig({
  testDir: './tests',
  // One flow, step by step: the steps share accounts and data.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'results',
  use: {
    baseURL: process.env.E2E_WEB_URL ?? 'http://localhost:5173',
    headless: true,
    viewport: { width: 1366, height: 900 },
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'flow', testIgnore: TAG, use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
    {
      name: 'tag-chrome',
      testMatch: TAG,
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    },
    ...(hasEdge
      ? [
          {
            name: 'tag-edge',
            testMatch: TAG,
            use: { ...devices['Desktop Edge'], channel: 'msedge' },
          },
        ]
      : []),
    { name: 'tag-firefox', testMatch: TAG, use: { ...devices['Desktop Firefox'] } },
    { name: 'tag-safari', testMatch: TAG, use: { ...devices['Desktop Safari'] } },
    {
      name: 'tag-mobile-chrome',
      testMatch: TAG,
      use: { ...devices['Pixel 7'], channel: 'chrome' },
    },
    { name: 'tag-mobile-safari', testMatch: TAG, use: { ...devices['iPhone 15'] } },
  ],
  webServer: {
    // The publisher's page with the real ad tag (packages/ad-tag/demo).
    command: 'node ../packages/ad-tag/demo/serve.mjs',
    url: 'http://localhost:4600/',
    reuseExistingServer: true,
  },
});
