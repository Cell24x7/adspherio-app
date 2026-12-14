/** Helpers for the end-to-end test: local database, Mailpit and two-factor codes. */
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, type Browser, type Page } from '@playwright/test';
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

/**
 * Runs a few lines of the API's own code with tsx in apps/api (its .env, local Redis). `env` adds
 * variables for this process only; they win over the same names in .env.
 */
export async function runApiCode(
  lines: string[],
  env: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await promisify(execFile)(
    'pnpm',
    ['exec', 'tsx', '--env-file-if-exists=.env', '--input-type=module', '--eval', lines.join('\n')],
    { cwd: API_DIR, timeout: 120_000, env: { ...process.env, ...env } },
  );
  return stdout;
}

/** A variable from apps/api/.env (local settings, never secrets here), or undefined. */
export function apiEnvValue(name: string): string | undefined {
  try {
    const text = readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8');
    const line = text.split('\n').find((row) => row.trim().startsWith(`${name}=`));
    return line?.slice(line.indexOf('=') + 1).trim() || undefined;
  } catch {
    return undefined;
  }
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

/** The local ad server (tag, /ad/v1/request, VAST). */
export const AD_SERVER = process.env.E2E_AD_SERVER_URL ?? 'http://localhost:4000';

/** A real visitor, not an automated one: the tag and the ad server drop automated traffic. */
export const VISITOR_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** The fields of a signed ad token the tests read (apps/api/src/modules/serving/token.ts). */
export interface AdToken {
  /** Impression id. */
  i: string;
  /** Campaign, ad, unit, site, publisher, advertiser ids (empty for test ads). */
  c: string;
  a: string;
  u: string;
  s: string;
  p: string;
  v: string;
  m: 'cpm' | 'cpc' | 'cpv';
  b: number;
  /** Issued at (ms). */
  t: number;
  /** First 12 characters of the visitor's keyed IP hash. */
  h: string;
  f: 'banner' | 'video' | 'native';
  k: 'paid' | 'house' | 'test';
  q: string;
  /** 1 when the visitor's IP is one the publisher logged in from (self-traffic). */
  o?: 1;
  z?: string;
  /** Interest of the page (plan 14 I10). */
  n?: string;
  /** Own lifetime in seconds (VAST). */
  l?: number;
}

/** The payload of a signed ad token (base64url JSON before the dot; the signature is not checked). */
export function decodeAdToken(token: string): AdToken {
  const [body] = token.split('.');
  return JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as AdToken;
}

/**
 * Locally the visitor and the publisher share one IP, and ads served to the publisher's own login
 * IPs are self-traffic (FRD-04): move the publisher's logins elsewhere and tell the ad server to
 * rebuild its snapshot (it reads the login IPs from it).
 */
export async function moveLoginsAway(userId: unknown): Promise<void> {
  await (
    await db()
  )
    .collection('sessions')
    .updateMany({ userId }, { $set: { ipHash: 'e2e-elsewhere' } });
  await signalServingChanged();
}

/**
 * Publishes the "serving data changed" signal the API's models send on every write
 * (serving/changes.ts), so the ad server rebuilds its snapshot now rather than within 30 s.
 */
export async function signalServingChanged(): Promise<void> {
  await runApiCode([
    "import { getRedis, closeRedis } from '@/lib/redis';",
    "import { SERVING_CHANNEL } from '@/modules/serving/changes';",
    'await getRedis().publish(SERVING_CHANNEL, String(Date.now()));',
    'await closeRedis();',
  ]);
}

/** A PNG of the given size, drawn by the browser: a colour with a short centred text. */
export async function imagePng(
  browser: Browser,
  width: number,
  height: number,
  colour: string,
  text = '',
): Promise<Buffer> {
  const page = await browser.newPage({
    viewport: { width: Math.max(width + 50, 400), height: Math.max(height + 50, 300) },
  });
  await page.setContent(
    `<div id="b" style="width:${String(width)}px;height:${String(height)}px;background:${colour};` +
      `display:flex;align-items:center;justify-content:center;color:#fff;` +
      `font:700 ${String(Math.round(height / 6))}px system-ui">${text}</div>`,
  );
  const buffer = await page.locator('#b').screenshot();
  await page.close();
  return buffer;
}

/** The plan 14 S7 switches on the admin settings page ("New features"). */
export const FEATURE_SWITCHES = {
  nativeAdsEnabled: 'Native ads',
  interestTargetingEnabled: 'Interest targeting',
  instreamVideoEnabled: 'Video in publishers’ players (in-stream)',
} as const;
export type FeatureSwitch = keyof typeof FEATURE_SWITCHES;

/**
 * Turns a plan 14 switch on or off on the admin settings page (the admin must be logged in).
 * Settings are cached for up to 30 s in each process, and the ad server's snapshot for 30 s more.
 */
export async function setFeatureSwitch(page: Page, key: FeatureSwitch, on: boolean) {
  await page.goto('/admin/settings');
  const toggle = page.getByRole('switch', { name: FEATURE_SWITCHES[key], exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-checked')) === String(on)) return;
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  await page
    .getByPlaceholder('Why are you changing this? (optional)')
    .fill(`E2E: ${key} ${on ? 'on' : 'off'}`);
  await page.getByRole('button', { name: 'Save changes' }).first().click();
  await expect(page.getByText('Settings saved')).toBeVisible();
}

/**
 * Safety net for afterAll: a switch a failed step left off is turned on again in the local
 * database (the settings cache clears itself within 30 s).
 */
export async function restoreFeatureSwitch(key: FeatureSwitch): Promise<boolean> {
  const settings = (await db()).collection<{ _id: string; values: Record<string, unknown> }>(
    'settings',
  );
  const result = await settings.updateOne(
    { _id: 'business', [`values.${key}`]: false },
    { $set: { [`values.${key}`]: true, updatedAt: new Date() } },
  );
  return result.modifiedCount === 1;
}

/** The current value of a business setting switch (missing = the default, on). */
export async function featureSwitchOn(key: FeatureSwitch): Promise<boolean> {
  const row = await (
    await db()
  )
    .collection<{ _id: string; values: Record<string, unknown> }>('settings')
    .findOne({ _id: 'business' });
  return row?.values[key] !== false;
}

/**
 * Reruns (E2E_RUN): the campaign (and the ad units) an earlier run paused and archived in its
 * afterAll run again, so its later steps can be repeated, and the ad server is told to rebuild its
 * snapshot. Local data only; returns the campaign as it is now.
 */
export async function resumeForRerun(name: string, unitNames: string[] = []) {
  const database = await db();
  const campaigns = database.collection('campaigns');
  if (process.env.E2E_RUN) {
    const now = new Date();
    const resumed = await campaigns.updateOne(
      { name, status: 'paused' },
      { $set: { status: 'active', updatedAt: now } },
    );
    const units = await database
      .collection('adUnits')
      .updateMany(
        { name: { $in: unitNames }, status: 'archived' },
        { $set: { status: 'active', updatedAt: now } },
      );
    if (resumed.modifiedCount + units.modifiedCount > 0) await signalServingChanged();
  }
  return campaigns.findOne({ name });
}

// ---------------------------------------------------------------------------------------------
// A fake SDK client (plan 15 R4, R14), ported from apps/api/test/helpers/fakeSdk.ts: signed calls
// to the running ad server, as the Android and iOS SDKs send them.
// ---------------------------------------------------------------------------------------------

/** `/ad/v1/app/*` paths and the signing headers (packages/shared/src/schemas/sdk.ts). */
export const SDK_PATHS = {
  init: '/ad/v1/app/init',
  request: '/ad/v1/app/request',
  events: '/ad/v1/app/events',
} as const;

/** base64url HMAC-SHA256 (key as UTF-8) of `ts \n METHOD \n path \n hex(sha256(body))`. */
export function sdkSignature(key: string, ts: number, method: string, path: string, body: string) {
  const hash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(`${String(ts)}\n${method.toUpperCase()}\n${path}\n${hash}`)
    .digest('base64url');
}

/** What `/ad/v1/app/request` answers (the fields the tests read). */
export interface SdkAnswer {
  fill: boolean;
  kind?: 'paid' | 'test';
  format?: 'banner' | 'video' | 'native';
  reason?: string;
  token?: string;
  clickUrl?: string;
  banner?: { url: string; width: number; height: number };
  interstitial?: { closeAfterMs: number; minIntervalSeconds: number };
}

export class FakeSdk {
  readonly install = randomUUID();
  readonly userAgent: string;

  constructor(
    private readonly app: { id: string; key: string; bundle: string; platform: 'android' | 'ios' },
  ) {
    this.userAgent =
      app.platform === 'android'
        ? 'AdspherioSDK/1.0.0 (Linux; Android 15; Mobile)'
        : 'AdspherioSDK/1.0.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)';
  }

  private base() {
    const android = this.app.platform === 'android';
    return {
      v: 1,
      app: { id: this.app.id, bundle: this.app.bundle, version: '1.0.0' },
      sdk: { platform: this.app.platform, version: '1.0.0' },
      device: {
        os: this.app.platform,
        osVersion: android ? '15' : '18.2',
        type: 'phone',
        screen: { w: 411, h: 914 },
        orientation: 'portrait',
        lang: ['en-IN'],
        conn: 'wifi',
        emu: false,
        root: false,
      },
      install: this.install,
    };
  }

  /** A signed POST of the exact bytes that were signed. */
  async post(path: string, payload: unknown): Promise<{ status: number; body: unknown }> {
    const body = JSON.stringify(payload);
    const ts = Date.now();
    const res = await fetch(`${AD_SERVER}${path}`, {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': this.userAgent,
        'X-Adspherio-App': this.app.id,
        'X-Adspherio-Ts': String(ts),
        'X-Adspherio-Sig': sdkSignature(this.app.key, ts, 'POST', path, body),
      },
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
  }

  init() {
    return this.post(SDK_PATHS.init, this.base());
  }

  async request(unit: string): Promise<SdkAnswer> {
    return (await this.post(SDK_PATHS.request, { ...this.base(), unit })).body as SdkAnswer;
  }

  /** `/app/events` with `[token, type]` pairs; answers 204. */
  async events(events: [token: string, type: string][]): Promise<number> {
    const base = this.base();
    const res = await this.post(SDK_PATHS.events, {
      v: 1,
      app: this.app.id,
      bundle: this.app.bundle,
      install: this.install,
      sdk: base.sdk,
      emu: false,
      root: false,
      e: events.map(([t, y]) => ({ t, y })),
    });
    return res.status;
  }
}

/** A phone's browser opening an ad's click URL (the SDK opens it in Custom Tabs/Safari). */
export const PHONE_BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/**
 * Locally every visitor has one IP, and a campaign counts one click per IP within the fraud
 * setting `repeatClickWindowMinutes` (60): this forgets the earlier local clicks on one campaign
 * (Redis keys `rc:<ipHash>:<campaignId>`, local Redis only), so a test's click is the first one.
 */
export async function forgetRepeatClicks(campaignId: string): Promise<void> {
  if (!/^[a-f0-9]{24}$/.test(campaignId)) throw new Error('Not a campaign id');
  await runApiCode([
    "import { getRedis, closeRedis } from '@/lib/redis';",
    'const redis = getRedis();',
    `const keys = await redis.keys('rc:*:${campaignId}');`,
    'if (keys.length) await redis.del(...keys);',
    'await closeRedis();',
  ]);
}

/** Today's date in India (YYYY-MM-DD), as reports and `statsDaily.date` use it. */
export const istToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
