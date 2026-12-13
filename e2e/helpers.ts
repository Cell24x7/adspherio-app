/** Helpers for the end-to-end test: local database, Mailpit and two-factor codes. */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, type Page } from '@playwright/test';
import { MongoClient, type Db } from 'mongodb';
import { Secret, TOTP } from 'otpauth';

export const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:5173';
export const API = `${WEB}/api/v1`;
export const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8026';
export const MONGO = 'mongodb://localhost:27017/adspherio?directConnection=true';
export const DEMO_PASSWORD = 'Demo@12345';
export const DEMO = {
  admin: 'admin@demo.adspherio.test',
  advertiser: 'advertiser@demo.adspherio.test',
  publisher: 'publisher@demo.adspherio.test',
};

let client: MongoClient | undefined;
export async function db(): Promise<Db> {
  client ??= await MongoClient.connect(MONGO);
  return client.db();
}
export async function closeDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function totp(secret: string): string {
  return new TOTP({
    secret: Secret.fromBase32(secret),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  }).generate();
}

/** The 30-second step of the last code sent: a code is never accepted twice. */
let lastStep = 0;
const stepNow = () => Math.floor(Date.now() / 30_000);

/** A code from a step not used yet; waits for the next step when needed. */
export async function freshTotp(secret: string): Promise<string> {
  while (stepNow() <= lastStep) await sleep(1_000);
  // Not in the last second of a step, so the server sees the same step.
  if (Date.now() % 30_000 > 29_000) await sleep(1_500);
  lastStep = stepNow();
  return totp(secret);
}

async function call<T>(path: string, init: { method?: string; body?: unknown; token?: string }) {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: T };
  if (!res.ok) throw new Error(`${path} → ${res.status.toString()} ${JSON.stringify(json)}`);
  return json.data as T;
}

/**
 * Gives the local demo admin a fresh two-factor secret (local database only) and returns it. The
 * code used to confirm it cannot be used again, so the first browser login waits for the next one.
 */
export async function resetDemoAdminTwoFactor(): Promise<string> {
  const users = (await db()).collection('users');
  await users.updateOne({ email: DEMO.admin }, { ['$' + 'unset']: { twoFactor: 1 } });
  const login = await call<{ accessToken: string }>('/auth/login', {
    method: 'POST',
    body: { email: DEMO.admin, password: DEMO_PASSWORD },
  });
  const { secret } = await call<{ secret: string }>('/me/2fa/setup', {
    method: 'POST',
    token: login.accessToken,
  });
  await call('/me/2fa/confirm', {
    method: 'POST',
    token: login.accessToken,
    body: { code: await freshTotp(secret) },
  });
  return secret;
}

let adminSecret: string | undefined;

/** Logs in as the demo admin (two-factor set up once per run). */
export async function loginAsAdmin(page: Page): Promise<void> {
  adminSecret ??= await resetDemoAdminTwoFactor();
  await login(page, DEMO.admin, DEMO_PASSWORD, adminSecret);
}

/** Picks from a searchable list (Combobox): type to filter, Enter takes the highlighted one. */
export async function choose(page: Page, label: string, search = '') {
  await page.getByRole('combobox', { name: label }).click();
  if (search) await page.keyboard.type(search);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: label })).not.toHaveText(/^Choose/);
}

/** Logs in through the login page; with a secret, answers the two-factor step. */
export async function login(page: Page, email: string, password: string, secret?: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[autocomplete=current-password]').fill(password);
  await page.locator('button[type=submit]').click();
  if (secret) {
    const code = page.locator('input[autocomplete=one-time-code]');
    await code.waitFor();
    await code.fill(await freshTotp(secret));
    await page.locator('button[type=submit]').click();
  }
  await expect(page).not.toHaveURL(/\/login/);
}

interface MailpitList {
  messages: { ID: string; To: { Address: string }[]; Subject: string }[];
}

/** An email as Mailpit returns it (the fields the tests read). */
export interface Email {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
  To: { Address: string }[];
  Attachments?: { FileName: string; ContentType: string; Size: number }[];
}

/** The newest email to `to` whose subject matches, from Mailpit. */
export async function latestEmail(to: string, subject: RegExp, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  do {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const list = (await res.json()) as MailpitList;
    const found = list.messages.find((m) => subject.test(m.Subject));
    if (found) {
      const message = await fetch(`${MAILPIT}/api/v1/message/${found.ID}`);
      return (await message.json()) as Email;
    }
    await sleep(1_000);
  } while (Date.now() < until);
  throw new Error(`No email "${subject.source}" to ${to}`);
}

/** How many emails to `to` have a subject that matches. */
export async function countEmails(to: string, subject: RegExp): Promise<number> {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
  const list = (await res.json()) as MailpitList;
  return list.messages.filter((m) => subject.test(m.Subject)).length;
}

const API_DIR = fileURLToPath(new URL('../apps/api/', import.meta.url));

/** Runs a few lines of the API's own code with tsx in apps/api (its .env, local Redis). */
async function runApiCode(lines: string[]): Promise<void> {
  await promisify(execFile)(
    'pnpm',
    ['exec', 'tsx', '--env-file-if-exists=.env', '--input-type=module', '--eval', lines.join('\n')],
    { cwd: API_DIR, timeout: 120_000 },
  );
}

/**
 * Queues one scheduled email report for the running worker, as the 08:00 IST job does
 * (reports.schedules → reports.scheduleSend, same job id). Runs the API's own queue code with tsx
 * in apps/api (its .env, local Redis); nothing else is started.
 */
export async function queueScheduledReport(scheduleId: string): Promise<void> {
  if (!/^[a-f0-9]{24}$/.test(scheduleId)) throw new Error('Not a schedule id');
  await runApiCode([
    "import { istDayKey } from '@adspherio/shared';",
    "import { SYSTEM_JOB, closeQueues, enqueueSystemJob } from '@/jobs/queues';",
    "import { closeRedis } from '@/lib/redis';",
    'const day = istDayKey(new Date());',
    `await enqueueSystemJob(SYSTEM_JOB.reportsScheduleSend, { scheduleId: '${scheduleId}', day },`,
    `  { jobId: 'report-schedule-${scheduleId}-' + day, attempts: 1 });`,
    'await closeQueues();',
    'await closeRedis();',
  ]);
}

/**
 * Queues one run of the hourly A/B test check (`experiments.check`, the job the `20 * * * *`
 * scheduler adds) for the running worker, with a job id of its own so it is never deduplicated.
 * Like the real job it checks every running experiment in the local database.
 */
export async function queueExperimentsCheck(): Promise<void> {
  const jobId = `experiments-check-e2e-${Date.now().toString(36)}`;
  await runApiCode([
    "import { SYSTEM_JOB, closeQueues, enqueueSystemJob } from '@/jobs/queues';",
    "import { closeRedis } from '@/lib/redis';",
    `await enqueueSystemJob(SYSTEM_JOB.experimentsCheck, {}, { jobId: '${jobId}', attempts: 1 });`,
    'await closeQueues();',
    'await closeRedis();',
  ]);
}

/** The first link in an email that contains `path`. */
export function linkIn(email: Pick<Email, 'Subject' | 'Text' | 'HTML'>, path: string): string {
  // A sentence's full stop after a link in the text part is not part of the link.
  const links = [...`${email.Text}\n${email.HTML}`.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) =>
    m[0].replace(/&amp;/g, '&').replace(/[.,;:!?]+$/, ''),
  );
  const link = links.find((url) => url.includes(path));
  if (!link) throw new Error(`No ${path} link in "${email.Subject}"`);
  return link;
}

/** Waits until `check` returns a value (polling), or fails after `timeoutMs`. */
export async function eventually<T>(
  check: () => Promise<T | null | undefined>,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await sleep(2_000);
  }
  throw new Error(`Timed out waiting for ${what}`);
}
