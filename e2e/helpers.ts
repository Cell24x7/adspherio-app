/** Helpers for the end-to-end test: local database, Mailpit and two-factor codes. */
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

/** The newest email to `to` whose subject matches, from Mailpit. */
export async function latestEmail(to: string, subject: RegExp) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const list = (await res.json()) as MailpitList;
    const found = list.messages.find((m) => subject.test(m.Subject));
    if (found) {
      const message = await fetch(`${MAILPIT}/api/v1/message/${found.ID}`);
      return (await message.json()) as { Subject: string; Text: string; HTML: string };
    }
    await sleep(1_000);
  }
  throw new Error(`No email "${subject.source}" to ${to}`);
}

/** The first link in an email that contains `path`. */
export function linkIn(
  email: { Subject: string; Text: string; HTML: string },
  path: string,
): string {
  const links = [...`${email.Text}\n${email.HTML}`.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) =>
    m[0].replace(/&amp;/g, '&'),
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
