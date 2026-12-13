/**
 * In-stream video through VAST (VST-01; plan 14 Batch 3): the XML writer and its escaping, every
 * answer kind against the VAST 4.2 / 3.0 structure, the ClickThrough, the tracking pings and the
 * events and charges they lead to, the token lifetime, every "no ad" reason, the unit and
 * placement rules, CORS and cookies, the test video, the `instreamVideoEnabled` switch, the unit
 * and campaign APIs and the `unitType` report grouping. Needs Redis (db 9).
 */
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

import { AccountStatus, Role, istDayKey } from '@adspherio/shared';
import type { Express } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { Migrator } from '@/db/migrator';
import type { EventsJobData } from '@/jobs/queues';
import { vastEmptyTotal, vastErrorsTotal, vastRequestFailuresTotal } from '@/lib/metrics';
import { closeRedis, getRedis } from '@/lib/redis';
import * as sentry from '@/lib/sentry';
import { MIGRATIONS } from '@/migrations';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { EventModel } from '@/modules/events/event.model';
import { chargeMicros, processEvents, tokenMaxAgeMs } from '@/modules/events/event.processor';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import { clearReportCache } from '@/modules/reports/reports.service';
import * as counters from '@/modules/serving/counters';
import { decide } from '@/modules/serving/decide';
import {
  refreshSnapshot,
  resetSnapshotForTests,
  videoRenditions,
} from '@/modules/serving/snapshot';
import { signAdToken, verifyAdToken, type AdTokenPayload } from '@/modules/serving/token';
import { adServerUrl } from '@/modules/serving/urls';
import { decideVast, vastPageUrl } from '@/modules/serving/vast';
import { VAST_EVENTS, reasonHeader } from '@/modules/serving/vast.routes';
import { emptyVast, vastTime, xmlText, xmlUrl } from '@/modules/serving/vastXml';
import { getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { rollUpEvents } from '@/modules/stats/rollup.service';
import { personKey, recordCapImpression } from '@/modules/targeting/frequencyCap';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { DESKTOP_UA, PAGE_URL, SITE_DOMAIN } from './helpers/serving';
import { isReachable, warnSkipped } from './helpers/services';
import {
  createUser,
  queuedEvents,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';
import { findAll, parseXml, vastProblems, type XmlNode } from './helpers/vastSchema';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);
// `countServe` can be made to fail in one test (an internal error must still give empty VAST).
vi.mock('@/modules/serving/counters', async (importOriginal) => {
  const actual = await importOriginal<typeof counters>();
  return { ...actual, countServe: vi.fn(actual.countServe) };
});
// Handled errors are reported to Sentry (review L6); here only recorded.
vi.mock('@/lib/sentry', async (importOriginal) => ({
  ...(await importOriginal<typeof sentry>()),
  captureHandledError: vi.fn(),
}));

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);

const app = testApp();
const systemCtx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const AD_SERVER = adServerUrl();
const ORIGIN = 'https://www.news.example';

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  if (redisUp) await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  resetSnapshotForTests();
  clearReportCache();
  queuedEvents.length = 0;
  if (redisUp) await getRedis().flushdb();
  await new Migrator(mongoose.connection.db!, mongoose.connection.getClient(), MIGRATIONS).up();
});

// ---------------------------------------------------------------------------------------------
// Set-up
// ---------------------------------------------------------------------------------------------

const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);

/**
 * An active publisher with an approved site on news.example and one video unit: in-stream with
 * the given settings, or outstream (`null`, no settings, as units saved before VST-01).
 */
async function publisherWithUnit(
  video: Record<string, unknown> | null = {},
  siteStatus: 'approved' | 'pending_approval' = 'approved',
) {
  const publisher = await createUser({ role: Role.Publisher, status: AccountStatus.Active });
  await PublisherProfileModel.create({
    userId: publisher._id,
    publisherType: 'business',
    displayName: 'News Example',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId: shortId(),
  });
  const site = await SiteModel.create({
    publisherId: publisher._id,
    domain: SITE_DOMAIN,
    name: 'News Example',
    primaryCategory: 'news',
    language: 'en',
    status: siteStatus,
    ...(siteStatus === 'approved' ? { approvedAt: new Date() } : {}),
    publicId: shortId(),
    verification: { token: randomUUID() },
  });
  const unit = await AdUnitModel.create({
    siteId: site._id,
    publisherId: publisher._id,
    publicId: shortId(),
    name: video ? 'Pre-roll' : 'In-article video',
    format: 'video',
    placement: 'other',
    noFill: { behavior: 'collapse' },
    ...(video
      ? {
          video: {
            placement: 'instream',
            position: 'pre_roll',
            skipAfterSeconds: 5,
            maxDurationSeconds: 30,
            ...video,
          },
        }
      : {}),
    status: 'active',
  });
  return { publisher, site, unit, token: (await startSession(publisher, systemCtx)).accessToken };
}

async function advertiser(walletPaise = 10_000_00) {
  const user = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
  await WalletModel.create({ advertiserId: user._id, paidPaise: walletPaise });
  return { user, token: (await startSession(user, systemCtx)).accessToken };
}

interface VideoAdInput {
  name?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  size?: { width: number; height: number };
  durationMs?: number;
  codec?: 'h264' | 'vp9';
  /** A 720p H.264 copy beside the upload. */
  transcoded?: boolean;
}

interface CampaignInput {
  owner?: Awaited<ReturnType<typeof advertiser>>;
  pricingModel?: 'cpm' | 'cpv';
  bidPaise?: number;
  dailyBudgetPaise?: number;
  videoPlacements?: ('outstream' | 'instream')[];
  targeting?: Record<string, unknown>;
  ads?: VideoAdInput[];
}

const LANDING = 'https://shop.example/new-collection?utm_source=adspherio&secret_offer=1';

/** An active video campaign with approved, processed video ads, straight into the database. */
async function videoCampaign(input: CampaignInput = {}) {
  const owner = input.owner ?? (await advertiser());
  const campaign = await CampaignModel.create({
    advertiserId: owner.user._id,
    name: 'New collection video',
    format: 'video',
    pricingModel: input.pricingModel ?? 'cpm',
    bidPaise: input.bidPaise ?? 3_000,
    dailyBudgetPaise: input.dailyBudgetPaise ?? 1_000_00,
    totalBudgetPaise: 10_000_00,
    pacing: 'asap',
    status: 'active',
    schedule: { startAt: new Date(Date.now() - 86_400_000) },
    placement: {
      type: 'all',
      ...(input.videoPlacements ? { videoPlacements: input.videoPlacements } : {}),
    },
    ...(input.targeting ? { targeting: input.targeting } : {}),
  });
  const ads = await AdModel.create(
    (input.ads ?? [{}]).map((ad, index) => {
      const codec = ad.codec ?? 'h264';
      const size = ad.size ?? { width: 1280, height: 720 };
      const key = `creatives/videos/2026/12/${randomUUID()}`;
      return {
        campaignId: campaign._id,
        advertiserId: owner.user._id,
        name: ad.name ?? `Collection ${index.toString()}`,
        format: 'video' as const,
        status: 'approved' as const,
        landingUrl: LANDING,
        landingDomain: 'shop.example',
        categorySlug: 'fashion',
        video: {
          file: {
            bucket: 'public' as const,
            key: `${key}.${codec === 'h264' ? 'mp4' : 'webm'}`,
            url: `https://cdn.example/${key}.${codec === 'h264' ? 'mp4' : 'webm'}`,
            mime: codec === 'h264' ? 'video/mp4' : 'video/webm',
            bytes: 1_875_000,
          },
          ...(ad.transcoded
            ? {
                transcoded: {
                  bucket: 'public' as const,
                  key: `${key}-720.mp4`,
                  url: `https://cdn.example/${key}-720.mp4`,
                  mime: 'video/mp4',
                  bytes: 1_500_000,
                },
              }
            : {}),
          durationMs: ad.durationMs ?? 15_000,
          size,
          aspectRatio: ad.aspectRatio ?? '16:9',
          codec,
          processing: 'ready' as const,
          skippable: true,
          skipAfterSeconds: 5,
        },
      };
    }),
  );
  return { owner, campaign, ads };
}

async function setGroup(group: 'business' | 'fraud', values: Record<string, unknown>) {
  const current = await getSettingsGroup(group);
  await updateSettings(
    group,
    { version: current.version, values: { ...current.values, ...values } },
    systemCtx,
  );
  await refreshSnapshot();
}

/** The response body as text (superagent does not buffer XML on its own). */
const asText = ((res: NodeJS.ReadableStream, done: (error: Error | null, body: string) => void) => {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => {
    body += chunk;
  });
  res.on('end', () => done(null, body));
}) as unknown as (
  res: request.Response,
  done: (error: Error | null, body: unknown) => void,
) => void;

function askVast(
  unit: { publicId: string },
  query: Record<string, string> = {},
  headers: Record<string, string> = {},
  target: Express = app,
) {
  return request(target)
    .get('/ad/v1/vast')
    .query({ unit: unit.publicId, url: PAGE_URL, cb: String(Date.now()), ...query })
    .set('User-Agent', DESKTOP_UA)
    .set(headers)
    .buffer(true)
    .parse(asText);
}

let visitors = 0;
const nextIp = () =>
  `49.37.${(Math.floor(visitors / 250) % 250).toString()}.${((visitors++ % 250) + 1).toString()}`;

/** decideVast with a fresh visitor IP (so the per-IP limit stays out of the way). */
const vastFor = (
  unit: { publicId: string },
  query: Record<string, string> = {},
  meta: Partial<{ ip: string; userAgent: string; referer: string }> = {},
) =>
  decideVast(
    { unit: unit.publicId, url: PAGE_URL, ...query },
    {
      ip: meta.ip ?? nextIp(),
      userAgent: meta.userAgent ?? DESKTOP_UA,
      referer: meta.referer,
    },
  );

const text = (root: XmlNode, name: string) => findAll(root, name)[0]?.text.trim() ?? '';
const urlPath = (url: string) => {
  const parsed = new URL(url.replace('[ERRORCODE]', '405'));
  return `${parsed.pathname}${parsed.search}`;
};
const tokenOf = (url: string) => new URL(url).searchParams.get('t') ?? '';
const payloadOf = (token: string): AdTokenPayload => {
  const check = verifyAdToken(token, 60 * 60_000);
  if (!check.ok) throw new Error('bad token');
  return check.payload;
};

/** Tracking URLs of an answer by their `y` code (the error URL under `error`). */
function trackingUrls(root: XmlNode): Record<string, string> {
  const urls: Record<string, string> = {};
  const all = [
    ...findAll(root, 'Impression'),
    ...findAll(root, 'Error'),
    ...findAll(root, 'Viewable'),
    ...findAll(root, 'Tracking'),
  ];
  for (const node of all) {
    const url = node.text.trim();
    const code = new URL(url.replace('[ERRORCODE]', 'x')).searchParams.get('y') ?? '';
    urls[code] = url;
  }
  return urls;
}

const job = (events: EventsJobData['events'], ip = '49.36.10.20'): EventsJobData => ({
  events,
  ip,
  userAgent: DESKTOP_UA,
  pageDomain: null,
  webdriver: false,
  headless: false,
  receivedAt: Date.now(),
});

/**
 * Processes the queued pings as if the player sent them `playedMs` after the answer (30 s:
 * views sooner after serving than they can happen are invalid, plan 14 review M3).
 */
async function processQueued(now = Date.now(), playedMs = 30_000) {
  const jobs = queuedEvents.splice(0) as EventsJobData[];
  let billed = 0;
  for (const data of jobs)
    billed += (
      await processEvents(
        { ...data, receivedAt: data.receivedAt + playedMs },
        getRedis(),
        now + playedMs,
      )
    ).billed;
  return billed;
}

/** Pings a tracking URL as a player would; waits until the ping is queued (or dropped). */
async function ping(url: string, expectQueued = 1) {
  const before = queuedEvents.length;
  const res = await request(app).get(urlPath(url)).set('User-Agent', DESKTOP_UA);
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toBe('image/gif');
  if (expectQueued > 0)
    await vi.waitFor(() => expect(queuedEvents.length).toBe(before + expectQueued));
  return res;
}

// ---------------------------------------------------------------------------------------------
// The writer (V7, V8, S4) and small helpers
// ---------------------------------------------------------------------------------------------

describe('X-Adspherio-Reason (review L5)', () => {
  it('shows setup reasons to test requests only, fraud reasons only with AD_DEBUG_REASONS', () => {
    expect(reasonHeader(null, true, true)).toBeNull();
    expect(reasonHeader('domain_mismatch', false, false)).toBeNull();
    expect(reasonHeader('domain_mismatch', true, false)).toBe('domain_mismatch');
    for (const reason of ['ip_rate_limit', 'bot_user_agent', 'datacenter_ip', 'no_budget'])
      expect(reasonHeader(reason, true, false)).toBeNull();
    expect(reasonHeader('ip_rate_limit', false, true)).toBe('ip_rate_limit');
    expect(env.AD_DEBUG_REASONS).toBe(false);
  });
});

describe('VAST XML writer (plan 14 V7, V8, V14, S4)', () => {
  it('escapes text and removes characters XML cannot hold; keeps emoji', () => {
    expect(xmlText(`<script>alert("x")</script> & 'y' ]]>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &apos;y&apos; ]]&gt;',
    );
    expect(xmlText('a\u0000b\u0007c\u001Fd\u007Fe\u0085f￾😀\uD800')).toBe('abcdef😀');
    expect(xmlText('tab\tline\nok')).toBe('tab\tline\nok');
  });

  it('puts URLs in CDATA and splits ]]> so it cannot end the section', () => {
    expect(xmlUrl(' https://a.example/x?b=1&c=2 ')).toBe('<![CDATA[https://a.example/x?b=1&c=2]]>');
    const split = xmlUrl('https://a.example/]]><script>');
    expect(split).toBe('<![CDATA[https://a.example/]]]]><![CDATA[><script>]]>');
    const root = parseXml(`<VAST version="4.2"><Error>${split}</Error></VAST>`);
    expect(text(root, 'Error')).toBe('https://a.example/]]><script>');
  });

  it('writes times as HH:MM:SS.mmm', () => {
    expect(vastTime(2_000)).toBe('00:00:02.000');
    expect(vastTime(75_250)).toBe('00:01:15.250');
  });

  it('empty VAST of both versions passes the structure check', () => {
    for (const version of ['4.2', '3.0'] as const) {
      expect(vastProblems(emptyVast(version), version)).toEqual([]);
      expect(findAll(parseXml(emptyVast(version)), 'Ad')).toHaveLength(0);
    }
    expect(emptyVast('4.2')).toContain('xmlns="http://www.iab.com/VAST"');
    expect(emptyVast('3.0')).not.toContain('xmlns');
  });

  it('lists the files of a video ad with H.264 MP4 up to 720p first (V9)', () => {
    const files = videoRenditions({
      file: { url: 'https://cdn.example/a.webm', mime: 'video/webm', bytes: 3_000_000 },
      transcoded: { url: 'https://cdn.example/a-720.mp4', mime: 'video/mp4', bytes: 1_500_000 },
      codec: 'vp9',
      size: { width: 1920, height: 1080 },
      durationMs: 15_000,
    });
    expect(files).toEqual([
      {
        url: 'https://cdn.example/a-720.mp4',
        mime: 'video/mp4',
        codec: 'h264',
        width: 1280,
        height: 720,
        bitrateKbps: 800,
        bytes: 1_500_000,
      },
      {
        url: 'https://cdn.example/a.webm',
        mime: 'video/webm',
        codec: 'vp9',
        width: 1920,
        height: 1080,
        bitrateKbps: 1_600,
        bytes: 3_000_000,
      },
    ]);
  });

  it('takes the page from `url`, else the Referer, never a player host (V5)', () => {
    expect(vastPageUrl(PAGE_URL, 'https://other.example/')).toBe(PAGE_URL);
    expect(vastPageUrl(undefined, PAGE_URL)).toBe(PAGE_URL);
    expect(vastPageUrl(undefined, 'https://imasdk.googleapis.com/js/core/bridge3.html')).toBe(
      undefined,
    );
    expect(vastPageUrl(undefined, 'https://ssl.p.jwpcdn.com/player/v/8/jwplayer.html')).toBe(
      undefined,
    );
    expect(vastPageUrl(undefined, undefined)).toBeUndefined();
  });

  it('gives VAST tokens their own lifetime, at most an hour; clicks an hour', () => {
    expect(tokenMaxAgeMs('viewable', { l: 3_600 }, 900)).toBe(3_600_000);
    expect(tokenMaxAgeMs('viewable', { l: 99_999 }, 900)).toBe(3_600_000);
    expect(tokenMaxAgeMs('viewable', {}, 900)).toBe(900_000);
    expect(tokenMaxAgeMs('viewable', undefined, 900)).toBe(900_000);
    expect(tokenMaxAgeMs('click', {}, 900)).toBe(3_600_000);
  });

  it('maps each tracking code to its events (V10)', () => {
    expect(VAST_EVENTS).toEqual({
      imp: ['rendered'],
      start: ['video_start'],
      q1: ['video_q25'],
      mid: ['video_q50'],
      q3: ['video_q75'],
      complete: ['video_complete', 'video_view'],
      viewable: ['viewable'],
      view: ['video_view'],
      skip: ['video_skip'],
      mute: ['video_mute'],
      unmute: ['video_unmute'],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// GET /ad/v1/vast
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('GET /ad/v1/vast (VST-01)', () => {
  it('every answer kind passes the VAST 4.2 / 3.0 structure check', async () => {
    const pub = await publisherWithUnit();
    const live = await videoCampaign({
      ads: [{ codec: 'vp9', size: { width: 1920, height: 1080 }, transcoded: true }],
    });
    await refreshSnapshot();

    for (const [v, version] of [
      ['4', '4.2'],
      ['3', '3.0'],
    ] as const) {
      const paid = await askVast(pub.unit, { v });
      expect(paid.status).toBe(200);
      expect(paid.headers['content-type']).toBe('application/xml; charset=utf-8');
      expect(paid.headers['cache-control']).toBe('no-store');
      expect(paid.headers['x-adspherio-reason']).toBeUndefined();
      const xml = paid.body as string;
      expect(vastProblems(xml, version)).toEqual([]);
      const root = parseXml(xml);
      expect(root.attrs.version).toBe(version);
      expect(findAll(root, 'Ad')).toHaveLength(1);
      expect(text(root, 'Duration')).toBe('00:00:15.000');
      expect(findAll(root, 'Linear')[0]!.attrs.skipoffset).toBe('00:00:05.000');
      // V9: H.264 MP4 up to 720p first, then the upload.
      const media = findAll(root, 'MediaFile');
      expect(media.map((file) => [file.attrs.type, file.attrs.codec, file.attrs.height])).toEqual([
        ['video/mp4', 'avc1', '720'],
        ['video/webm', 'vp9', '1080'],
      ]);
      expect(media[0]!.attrs.bitrate).toBe('800');
      if (version === '4.2') {
        expect(media[0]!.attrs.fileSize).toBe('1500000');
        const token = tokenOf(text(root, 'Impression'));
        expect(text(root, 'AdServingId')).toBe(payloadOf(token).i);
        expect(text(root, 'UniversalAdId')).toBe(live.ads[0]!._id.toString());
      } else {
        expect(media[0]!.attrs.fileSize).toBeUndefined();
        expect(findAll(root, 'AdServingId')).toHaveLength(0);
        expect(findAll(root, 'ViewableImpression')).toHaveLength(0);
      }

      const test = await askVast(pub.unit, { v, test: '1' });
      expect(vastProblems(test.body as string, version)).toEqual([]);
      const testRoot = parseXml(test.body as string);
      expect(text(testRoot, 'AdTitle')).toBe(`Test ad for ${SITE_DOMAIN}`);
      expect(findAll(testRoot, 'MediaFile').map((file) => file.attrs.type)).toEqual([
        'video/mp4',
        'video/webm',
      ]);
      expect(payloadOf(tokenOf(text(testRoot, 'Impression')))).toMatchObject({ k: 'test' });

      const empty = await askVast(pub.unit, { v, url: 'https://copycat.example/video' });
      expect(empty.status).toBe(200);
      // The reason only for a test request (review L5).
      expect(empty.headers['x-adspherio-reason']).toBeUndefined();
      const testEmpty = await askVast(pub.unit, {
        v,
        url: 'https://copycat.example/video',
        test: '1',
      });
      expect(testEmpty.headers['x-adspherio-reason']).toBe('domain_mismatch');
      expect(empty.body).toBe(emptyVast(version));
      expect(vastProblems(empty.body as string, version)).toEqual([]);
    }
    // A bad request is an empty VAST too (V14), never a 4xx the player would retry.
    const bad = await request(app).get('/ad/v1/vast').buffer(true).parse(asText);
    expect(bad.status).toBe(200);
    expect(bad.headers['x-adspherio-reason']).toBeUndefined();
    const badTest = await request(app).get('/ad/v1/vast?test=1').buffer(true).parse(asText);
    expect(badTest.headers['x-adspherio-reason']).toBe('bad_request');
    expect(vastProblems(bad.body as string, '4.2')).toEqual([]);
  });

  it('ClickThrough is our signed redirect; the landing URL is never in the XML (V12)', async () => {
    const pub = await publisherWithUnit();
    const live = await videoCampaign();
    await refreshSnapshot();
    const res = await askVast(pub.unit);
    const xml = res.body as string;
    expect(xml).not.toContain('shop.example/new-collection');
    expect(xml).not.toContain('secret_offer');
    const click = text(parseXml(xml), 'ClickThrough');
    expect(click.startsWith(`${AD_SERVER}/ad/v1/click?t=`)).toBe(true);
    const payload = payloadOf(tokenOf(click));
    expect(payload).toMatchObject({
      c: live.campaign._id.toString(),
      a: live.ads[0]!._id.toString(),
      u: pub.unit._id.toString(),
      f: 'video',
      z: 'instream:pre_roll',
      k: 'paid',
      m: 'cpm',
      l: 3_600,
    });
    // The redirect looks the landing page up from the token.
    const redirect = await request(app).get(urlPath(click));
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toContain('https://shop.example/new-collection');
  });

  it('never shows the ad name, even a hostile one (S4, review L4)', async () => {
    const pub = await publisherWithUnit();
    const hostile = 'Sale <script>alert(1)</script> & "more" ]]> \u0001\u0008 😀 दिवाली';
    await videoCampaign({ ads: [{ name: hostile }] });
    await refreshSnapshot();
    for (const v of ['4', '3']) {
      const xml = (await askVast(pub.unit, { v })).body as string;
      expect(xml).not.toContain('<script>');
      expect(xml).not.toContain('\u0001');
      expect(vastProblems(xml, v === '4' ? '4.2' : '3.0')).toEqual([]);
      // The ad's own name is never in the XML (review L4): the title is the landing domain.
      expect(text(parseXml(xml), 'AdTitle')).toBe('shop.example');
      expect(xml).not.toContain('Sale');
    }
  });

  it('each tracking URL queues the right event, stored once per impression (V10, V13)', async () => {
    const pub = await publisherWithUnit();
    const live = await videoCampaign({ pricingModel: 'cpm', bidPaise: 3_000 });
    await refreshSnapshot();
    const root = parseXml((await askVast(pub.unit)).body as string);
    const urls = trackingUrls(root);
    expect(Object.keys(urls).sort()).toEqual(
      [
        'complete',
        'error',
        'imp',
        'mid',
        'mute',
        'q1',
        'q3',
        'skip',
        'start',
        'unmute',
        'view',
        'viewable',
      ].sort(),
    );
    // Progress trackers: viewable after 2 s (V11), the CPV view at cpvViewSeconds (10 s default).
    const progress = findAll(root, 'Tracking').filter((node) => node.attrs.event === 'progress');
    expect(
      progress.map((node) => [node.attrs.offset, new URL(node.text).searchParams.get('y')]),
    ).toEqual([
      ['00:00:02.000', 'viewable'],
      ['00:00:10.000', 'view'],
    ]);
    expect(text(root, 'Viewable')).toBe(urls.viewable);

    const expected: Record<string, string[]> = {
      imp: ['rendered'],
      start: ['video_start'],
      q1: ['video_q25'],
      mid: ['video_q50'],
      q3: ['video_q75'],
      viewable: ['viewable'],
      view: ['video_view'],
      complete: ['video_complete', 'video_view'],
      skip: ['video_skip'],
      mute: ['video_mute'],
      unmute: ['video_unmute'],
    };
    for (const [code, types] of Object.entries(expected)) {
      await ping(urls[code]!);
      const queued = queuedEvents.at(-1) as EventsJobData;
      expect(queued.events.map((event) => event.type)).toEqual(types);
      expect(queued.pageDomain).toBeNull();
      // A player pings again (a replay, a second listener): queued, then dropped as a repeat.
      await ping(urls[code]!);
    }
    await processQueued();
    const stored = await EventModel.find({ impressionId: payloadOf(tokenOf(urls.imp!)).i }).lean();
    expect(stored.map((event) => event.type).sort()).toEqual(
      [
        'rendered',
        'video_start',
        'video_q25',
        'video_q50',
        'video_q75',
        'viewable',
        'video_view',
        'video_complete',
        'video_skip',
        'video_mute',
        'video_unmute',
      ].sort(),
    );
    // No page domain on player events (V16), so none is flagged for it.
    expect(stored.every((event) => !event.invalidReason)).toBe(true);
    expect(stored.every((event) => event.adUnitId.equals(pub.unit._id))).toBe(true);
    expect(stored.find((event) => event.type === 'viewable')!.costMicros).toBe(
      chargeMicros('cpm', live.campaign.bidPaise!),
    );

    // Error pings: counted by code (Prometheus and the daily Redis hash), never stored as events.
    const before =
      (await vastErrorsTotal.get()).values.find((row) => row.labels.code === '405')?.value ?? 0;
    await ping(urls.error!, 0);
    await ping(urls.error!.replace('[ERRORCODE]', '%5BERRORCODE%5D'), 0);
    await vi.waitFor(async () => {
      const hash = await getRedis().hgetall(counters.counterKeys.vastErrors(istDayKey(new Date())));
      expect(hash).toEqual({ '405': '1', other: '1' });
    });
    const after = (await vastErrorsTotal.get()).values.find(
      (row) => row.labels.code === '405',
    )?.value;
    expect(after).toBe(before + 1);
    expect(await counters.topVastErrors(7, new Date())).toEqual([
      { code: '405', count: 1 },
      { code: 'other', count: 1 },
    ]);
    // A forged token is not counted.
    await request(app).get('/ad/v1/vt?t=forged.token-value&y=error&code=405');
    await new Promise((done) => setTimeout(done, 50));
    expect(await counters.topVastErrors(7, new Date())).toEqual([
      { code: '405', count: 1 },
      { code: 'other', count: 1 },
    ]);
    expect(queuedEvents).toHaveLength(0);
  });

  it('a CPM ad bills on 2 s of play; the view offset follows cpvViewSeconds (V10, V11)', async () => {
    const pub = await publisherWithUnit();
    const cpm = await videoCampaign({ pricingModel: 'cpm', bidPaise: 4_000 });
    await refreshSnapshot();
    const urls = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    // The impression alone bills nothing; 2 s of play does.
    await ping(urls.imp!);
    expect(await processQueued()).toBe(0);
    await ping(urls.viewable!);
    expect(await processQueued()).toBe(1);
    const viewable = await EventModel.findOne({ type: 'viewable' }).lean();
    expect(viewable).toMatchObject({ billable: true, costMicros: chargeMicros('cpm', 4_000) });
    expect(String(viewable?.campaignId)).toBe(cpm.campaign._id.toString());

    // CPV: the view is at `cpvViewSeconds` (here 7 s) and bills; shorter videos view at complete.
    await CampaignModel.updateOne({ _id: cpm.campaign._id }, { $set: { status: 'paused' } });
    const cpv = await videoCampaign({ pricingModel: 'cpv', bidPaise: 80 });
    await setGroup('business', { cpvViewSeconds: 7 });
    const root = parseXml((await askVast(pub.unit)).body as string);
    const progress = findAll(root, 'Tracking').filter((node) => node.attrs.event === 'progress');
    expect(progress.map((node) => node.attrs.offset)).toEqual(['00:00:02.000', '00:00:07.000']);
    const cpvUrls = trackingUrls(root);
    expect(payloadOf(tokenOf(cpvUrls.view!)).c).toBe(cpv.campaign._id.toString());
    await ping(cpvUrls.imp!);
    await ping(cpvUrls.view!);
    expect(await processQueued()).toBe(1);
    expect(await EventModel.findOne({ type: 'video_view', billable: true }).lean()).toMatchObject({
      costMicros: chargeMicros('cpv', 80),
    });

    await setGroup('business', { cpvViewSeconds: 20 });
    const short = parseXml((await askVast(pub.unit)).body as string);
    expect(
      findAll(short, 'Tracking')
        .filter((node) => node.attrs.event === 'progress')
        .map((node) => node.attrs.offset),
    ).toEqual(['00:00:02.000']);
    const shortUrls = trackingUrls(short);
    await ping(shortUrls.imp!);
    await ping(shortUrls.complete!);
    expect(await processQueued()).toBe(1);
  });

  it('/vt tracks only in-stream tokens, never banner or native ones (review M3)', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign();
    await refreshSnapshot();
    const urls = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    const instream = payloadOf(tokenOf(urls.imp!));
    expect(instream).toMatchObject({ f: 'video', z: 'instream:pre_roll' });
    for (const other of [
      { f: 'banner' as const, z: '300x250' },
      { f: 'native' as const, z: 'native:in_feed' },
      { f: 'video' as const, z: undefined },
    ]) {
      const token = signAdToken({ ...instream, i: `other-${String(other.z)}`, ...other });
      await ping(`${adServerUrl()}/ad/v1/vt?t=${encodeURIComponent(token)}&y=viewable`, 0);
      await ping(`${adServerUrl()}/ad/v1/vt?t=${encodeURIComponent(token)}&y=error&code=405`, 0);
    }
    await new Promise((done) => setTimeout(done, 50));
    expect(queuedEvents).toHaveLength(0);
    expect(await counters.topVastErrors(7, new Date())).toEqual([]);
  });

  it('in-stream views need the impression, 2 s for viewable and the view time (review M3)', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign({ pricingModel: 'cpm', bidPaise: 3_000 });
    await refreshSnapshot();
    // Viewable 1 s after the answer: too soon for 2 s of play.
    const quick = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    await ping(quick.imp!);
    await ping(quick.viewable!);
    expect(await processQueued(Date.now(), 1_000)).toBe(0);
    expect(await EventModel.findOne({ type: 'viewable' }).lean()).toMatchObject({
      invalidReason: 'event_too_fast',
      billable: false,
    });
    // Viewable without the impression ping: waits once, then invalid.
    const noImp = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    await ping(noImp.viewable!);
    const [waiting] = queuedEvents.splice(0) as EventsJobData[];
    const first = await processEvents(
      { ...waiting!, receivedAt: waiting!.receivedAt + 30_000 },
      getRedis(),
      Date.now() + 30_000,
    );
    expect(first.later).not.toBeNull();
    await processEvents(first.later!, getRedis(), Date.now() + 35_000);
    expect(
      await EventModel.findOne({
        type: 'viewable',
        impressionId: payloadOf(tokenOf(noImp.imp!)).i,
      }).lean(),
    ).toMatchObject({ invalidReason: 'view_without_impression', billable: false });

    // CPV at 10 s: a view 5 s after the answer is too soon; a short video's view at its end is fine.
    await CampaignModel.updateMany({}, { $set: { status: 'paused' } });
    await videoCampaign({ pricingModel: 'cpv', bidPaise: 80 });
    await refreshSnapshot();
    const cpv = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    await ping(cpv.imp!);
    await ping(cpv.view!);
    expect(await processQueued(Date.now(), 5_000)).toBe(0);
    expect(await EventModel.findOne({ type: 'video_view' }).lean()).toMatchObject({
      invalidReason: 'event_too_fast',
    });
    // The ad is 15 s long; with the view time at 20 s its view counts at complete, after 15 s.
    await setGroup('business', { cpvViewSeconds: 20 });
    const short = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    await ping(short.imp!);
    await ping(short.complete!);
    expect(await processQueued(Date.now(), 16_000)).toBe(1);
  });

  it('tracking tokens live 60 minutes (mid-rolls), banner tokens the fraud TTL', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign();
    await refreshSnapshot();
    const urls = trackingUrls(parseXml((await askVast(pub.unit)).body as string));
    const token = tokenOf(urls.imp!);
    const later = payloadOf(token).t + 50 * 60_000;
    const result = await processEvents(job([{ token, type: 'rendered' }]), getRedis(), later);
    expect(result).toMatchObject({ stored: 1, invalid: 0 });
    const tooLate = await processEvents(
      job([{ token, type: 'video_start' }]),
      getRedis(),
      payloadOf(token).t + 61 * 60_000,
    );
    expect(tooLate).toMatchObject({ stored: 1, invalid: 1 });
    expect(await EventModel.findOne({ type: 'video_start' }).lean()).toMatchObject({
      invalidReason: 'expired_token',
    });
    // The same age without `l` (a banner token) is past the 15-minute fraud TTL.
    const { l: _lifetime, ...rest } = payloadOf(token);
    const banner = signAdToken({ ...rest, i: 'banner-imp-1' });
    await processEvents(job([{ token: banner, type: 'rendered' }]), getRedis(), later);
    expect(await EventModel.findOne({ impressionId: 'banner-imp-1' }).lean()).toMatchObject({
      invalidReason: 'expired_token',
    });
  });

  it('targeting, budget, cap, per-IP limit, bot, datacentre and wrong domain give empty VAST', async () => {
    const pub = await publisherWithUnit();
    const live = await videoCampaign({ targeting: { devices: ['desktop'] } });
    await refreshSnapshot();
    expect(await vastFor(pub.unit)).toMatchObject({ fill: true, kind: 'paid' });

    // Wrong domain, bots and datacentres.
    expect(await vastFor(pub.unit, { url: 'https://copycat.example/' })).toMatchObject({
      fill: false,
      reason: 'domain_mismatch',
    });
    expect(await vastFor(pub.unit, {}, { userAgent: 'Googlebot/2.1' })).toMatchObject({
      reason: 'bot_user_agent',
    });
    expect(await vastFor(pub.unit, {}, { userAgent: '' })).toMatchObject({
      reason: 'bot_user_agent',
    });
    await BlocklistModel.create([
      { type: 'ip_range', value: '3.0.0.0/8', reason: 'datacenter:aws', active: true },
    ] as never);
    await refreshSnapshot();
    expect(await vastFor(pub.unit, {}, { ip: '3.4.5.6' })).toMatchObject({
      reason: 'datacenter_ip',
    });

    // Targeting: a mobile visitor does not match a desktop-only campaign.
    const phone =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    expect(await vastFor(pub.unit, {}, { userAgent: phone })).toMatchObject({
      reason: 'no_eligible_ads',
    });

    // Frequency cap: the person key is IP + user agent (V5).
    await CampaignModel.updateOne(
      { _id: live.campaign._id },
      { $set: { 'targeting.frequencyCap': { count: 1, periodHours: 24 } } },
    );
    await refreshSnapshot();
    const ip = '49.38.1.1';
    await recordCapImpression(
      live.campaign._id.toString(),
      personKey(undefined, ip, DESKTOP_UA),
      { count: 1, periodHours: 24 },
      getRedis(),
    );
    expect(await vastFor(pub.unit, {}, { ip })).toMatchObject({ reason: 'no_budget' });
    expect(await vastFor(pub.unit, {}, { ip: '49.38.1.2' })).toMatchObject({ fill: true });

    // Budget: today's spend has reached the daily budget.
    await getRedis().set(
      counters.counterKeys.day(live.campaign._id.toString(), new Date()),
      String(live.campaign.dailyBudgetPaise! * 10_000),
    );
    expect(await vastFor(pub.unit)).toMatchObject({ reason: 'no_budget' });

    // The `/request` per-IP limit (S3), over HTTP.
    await setGroup('fraud', { maxAdRequestsPerIpPerMinute: 2 });
    await askVast(pub.unit);
    await askVast(pub.unit);
    const limited = await askVast(pub.unit);
    expect(limited.body).toBe(emptyVast('4.2'));
    // A fraud reason is never sent, not even to a test request (review L5); it is counted.
    expect(limited.headers['x-adspherio-reason']).toBeUndefined();
    const limitedTest = await askVast(pub.unit, { test: '1' });
    expect(limitedTest.body).toBe(emptyVast('4.2'));
    expect(limitedTest.headers['x-adspherio-reason']).toBeUndefined();
    expect(
      (await vastEmptyTotal.get()).values.find((row) => row.labels.reason === 'ip_rate_limit')
        ?.value,
    ).toBeGreaterThanOrEqual(2);
  });

  it('serves only in-stream units; /request refuses them (V1)', async () => {
    const instream = await publisherWithUnit();
    const outstream = await publisherWithUnit(null);
    const banner = await AdUnitModel.create({
      siteId: outstream.site._id,
      publisherId: outstream.publisher._id,
      publicId: shortId(),
      name: 'Sidebar',
      format: 'banner',
      placement: 'sidebar',
      sizes: [{ width: 300, height: 250 }],
      status: 'active',
    });
    await videoCampaign();
    await refreshSnapshot();

    expect(await vastFor(outstream.unit)).toMatchObject({ reason: 'not_instream_unit' });
    expect(await vastFor(banner)).toMatchObject({ reason: 'not_instream_unit' });
    expect(await vastFor({ publicId: 'missing-unit' })).toMatchObject({ reason: 'unknown_unit' });

    const asTag = (setup: { site: { publicId: string }; unit: { publicId: string } }) =>
      decide(
        { s: setup.site.publicId, u: setup.unit.publicId, url: PAGE_URL },
        { ip: nextIp(), userAgent: DESKTOP_UA },
      );
    expect(await asTag(instream)).toEqual({
      fill: false,
      noFill: { behavior: 'collapse', html: null },
      reason: 'instream_unit',
    });
    // Outstream keeps working, with the same answer shape as before (no file list in it).
    const answer = await asTag(outstream);
    expect(answer).toMatchObject({ fill: true, format: 'video' });
    const video = answer.fill && 'video' in answer ? answer.video : undefined;
    expect(video && Object.keys(video).sort()).toEqual(
      [
        'companion',
        'ctaText',
        'durationMs',
        'height',
        'posterUrl',
        'skipAfterSeconds',
        'skippable',
        'url',
        'width',
      ].sort(),
    );
  });

  it('leaves out 9:16, too long and non-H.264-only ads (V3, V9)', async () => {
    const pub = await publisherWithUnit({ maxDurationSeconds: 20 });
    const outstream = await publisherWithUnit(null);
    const vertical = await videoCampaign({
      ads: [{ aspectRatio: '9:16', size: { width: 720, height: 1280 } }],
    });
    const long = await videoCampaign({ ads: [{ durationMs: 25_000 }] });
    const webmOnly = await videoCampaign({ ads: [{ codec: 'vp9' }] });
    await refreshSnapshot();
    expect(await vastFor(pub.unit)).toMatchObject({ reason: 'no_eligible_ads' });

    // Outstream units still take all three.
    const seen = new Set<string>();
    for (let i = 0; i < 30 && seen.size < 3; i++) {
      const answer = await decide(
        { s: outstream.site.publicId, u: outstream.unit.publicId, url: PAGE_URL },
        { ip: nextIp(), userAgent: DESKTOP_UA },
      );
      if (answer.fill && answer.token) seen.add(payloadOf(answer.token).c);
    }
    expect(seen).toEqual(
      new Set([vertical, long, webmOnly].map((item) => item.campaign._id.toString())),
    );

    // Within the limit (20.4 s, 0.5 s tolerance) it plays.
    const fits = await videoCampaign({ ads: [{ durationMs: 20_400 }] });
    await refreshSnapshot();
    const answer = await vastFor(pub.unit);
    expect(answer).toMatchObject({ fill: true });
    const xml = answer.fill ? answer.xml : '';
    expect(payloadOf(tokenOf(text(parseXml(xml), 'Impression'))).c).toBe(
      fits.campaign._id.toString(),
    );
  });

  it('follows the campaign video placements (V2)', async () => {
    const instream = await publisherWithUnit();
    const outstream = await publisherWithUnit(null);
    const pageOnly = await videoCampaign({ videoPlacements: ['outstream'] });
    await refreshSnapshot();
    expect(await vastFor(instream.unit)).toMatchObject({ reason: 'no_eligible_ads' });
    await CampaignModel.updateOne({ _id: pageOnly.campaign._id }, { $set: { status: 'paused' } });
    await videoCampaign({ videoPlacements: ['instream'] });
    await refreshSnapshot();
    expect(await vastFor(instream.unit)).toMatchObject({ fill: true });
    expect(
      await decide(
        { s: outstream.site.publicId, u: outstream.unit.publicId, url: PAGE_URL },
        { ip: nextIp(), userAgent: DESKTOP_UA },
      ),
    ).toMatchObject({ fill: false, reason: 'no_eligible_ads' });
  });

  it('uses the Referer when there is no url, but never a player host (V5)', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign();
    await refreshSnapshot();
    const withReferer = await request(app)
      .get(`/ad/v1/vast?unit=${pub.unit.publicId}`)
      .set('User-Agent', DESKTOP_UA)
      .set('Referer', PAGE_URL)
      .buffer(true)
      .parse(asText);
    expect(findAll(parseXml(withReferer.body as string), 'Ad')).toHaveLength(1);
    const ima = await request(app)
      .get(`/ad/v1/vast?unit=${pub.unit.publicId}&test=1`)
      .set('User-Agent', DESKTOP_UA)
      .set('Referer', 'https://imasdk.googleapis.com/js/core/bridge3.html')
      .buffer(true)
      .parse(asText);
    expect(ima.headers['x-adspherio-reason']).toBe('domain_mismatch');
  });

  it('answers empty VAST, never a 500, when something fails inside (V14)', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign();
    await refreshSnapshot();
    vi.mocked(counters.countServe).mockRejectedValueOnce(new Error('Redis down'));
    const failures = async () => (await vastRequestFailuresTotal.get()).values[0]?.value ?? 0;
    const before = await failures();
    const capture = vi.mocked(sentry.captureHandledError);
    capture.mockClear();
    const res = await askVast(pub.unit, { v: '3', test: '1' });
    expect(res.status).toBe(200);
    expect(res.headers['x-adspherio-reason']).toBe('error');
    expect(res.body).toBe(emptyVast('3.0'));
    // Counted in Prometheus and reported to Sentry like other handled errors (review L6).
    expect(await failures()).toBe(before + 1);
    expect(capture).toHaveBeenCalledWith(expect.any(Error), 'vast', expect.anything());
  });

  it('CORS: only /vast echoes the Origin with credentials; no response sets a cookie (V15)', async () => {
    const pub = await publisherWithUnit();
    await videoCampaign();
    await refreshSnapshot();
    const vast = await askVast(pub.unit, {}, { Origin: ORIGIN, Cookie: 'adsp_rt=abc; other=1' });
    expect(vast.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(vast.headers['access-control-allow-credentials']).toBe('true');
    expect(vast.headers.vary).toMatch(/Origin/);
    expect(vast.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(findAll(parseXml(vast.body as string), 'Ad')).toHaveLength(1);
    const preflight = await request(app)
      .options('/ad/v1/vast')
      .set('Origin', 'https://player.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://player.example');
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');

    const urls = trackingUrls(parseXml(vast.body as string));
    const others = [
      request(app).get(urlPath(urls.imp!)).set('Origin', ORIGIN),
      request(app)
        .get(urlPath(text(parseXml(vast.body as string), 'ClickThrough')))
        .set('Origin', ORIGIN),
      request(app).get('/ad/v1/test-ad/test-ad.mp4').set('Origin', ORIGIN),
      request(app).get('/ad/v1/house/300x250.svg').set('Origin', ORIGIN),
      request(app)
        .post('/ad/v1/request')
        .set('Content-Type', 'text/plain')
        .set('Origin', ORIGIN)
        .send(JSON.stringify({ s: pub.site.publicId, u: pub.unit.publicId, url: PAGE_URL })),
      request(app)
        .post('/ad/v1/events')
        .set('Content-Type', 'text/plain')
        .set('Origin', ORIGIN)
        .send(JSON.stringify({ e: [{ t: tokenOf(urls.imp!), y: 'rendered' }] })),
      request(app).get('/ad/v1/conv.gif?g=x').set('Origin', ORIGIN),
    ];
    for (const res of [vast, ...(await Promise.all(others))]) {
      expect(res.headers['set-cookie']).toBeUndefined();
      if (res !== vast) {
        expect(res.headers['access-control-allow-origin']).toBe('*');
        expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      }
    }
  });

  it('test=1 plays the 10-second test video, before approval too, never billed (V17)', async () => {
    const pub = await publisherWithUnit({}, 'pending_approval');
    await videoCampaign();
    await refreshSnapshot();
    expect(await vastFor(pub.unit)).toMatchObject({ fill: false, reason: 'site_not_approved' });
    const res = await askVast(pub.unit, { test: '1' });
    const root = parseXml(res.body as string);
    const files = findAll(root, 'MediaFile');
    expect(files.map((file) => file.text)).toEqual([
      `${AD_SERVER}/ad/v1/test-ad/test-ad.mp4`,
      `${AD_SERVER}/ad/v1/test-ad/test-ad.webm`,
    ]);
    expect(text(root, 'Duration')).toBe('00:00:10.000');
    for (const name of ['test-ad.mp4', 'test-ad.webm']) {
      const size = statSync(resolve(process.cwd(), 'assets/test-ad', name)).size;
      expect(size).toBeLessThan(300 * 1024);
      expect(files.find((file) => file.text.endsWith(name))!.attrs.fileSize).toBe(String(size));
    }
    const urls = trackingUrls(root);
    await ping(urls.imp!);
    await ping(urls.viewable!);
    const jobs = queuedEvents.splice(0);
    for (const data of jobs) {
      const result = await processEvents(data as never, getRedis());
      expect(result).toMatchObject({ stored: 0, billed: 0, dropped: 1 });
    }
    expect(await EventModel.countDocuments()).toBe(0);
  });

  it('serves the test video files with byte ranges', async () => {
    const mp4 = await request(app).get('/ad/v1/test-ad/test-ad.mp4');
    expect(mp4.status).toBe(200);
    expect(mp4.headers['content-type']).toBe('video/mp4');
    expect(mp4.headers['cross-origin-resource-policy']).toBe('cross-origin');
    const range = await request(app).get('/ad/v1/test-ad/test-ad.webm').set('Range', 'bytes=0-99');
    expect(range.status).toBe(206);
    expect(range.headers['content-type']).toBe('video/webm');
    expect(range.headers['content-length']).toBe('100');
    expect((await request(app).get('/ad/v1/test-ad/..%2F..%2Fpackage.json')).status).toBe(404);
    expect((await request(app).get('/ad/v1/test-ad/other.mp4')).status).toBe(404);
  });

  it('instreamVideoEnabled off: empty VAST (test too), no new in-stream units or placements (S7)', async () => {
    const pub = await publisherWithUnit();
    const live = await videoCampaign({ videoPlacements: ['outstream', 'instream'] });
    const pageOnly = await videoCampaign({ videoPlacements: ['outstream'] });
    await refreshSnapshot();
    expect(await vastFor(pub.unit)).toMatchObject({ fill: true });

    await setGroup('business', { instreamVideoEnabled: false });
    expect(await vastFor(pub.unit)).toMatchObject({ reason: 'instream_disabled' });
    const test = await askVast(pub.unit, { test: '1' });
    expect(test.headers['x-adspherio-reason']).toBe('instream_disabled');
    expect(test.body).toBe(emptyVast('4.2'));

    // No new in-stream units; outstream units are not affected.
    const create = (video: Record<string, unknown>) =>
      request(app)
        .post(`/api/v1/publisher/sites/${pub.site._id.toString()}/units`)
        .set(bearer(pub.token))
        .send({ name: 'Mid-roll', format: 'video', placement: 'other', video });
    const refused = await create({ placement: 'instream' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.details[0].path).toBe('video.placement');
    expect((await create({ placement: 'outstream' })).status).toBe(201);
    // The existing in-stream unit can still be edited.
    const edit = await request(app)
      .put(`/api/v1/publisher/units/${pub.unit._id.toString()}`)
      .set(bearer(pub.token))
      .send({
        name: 'Pre-roll 2',
        format: 'video',
        placement: 'other',
        video: { placement: 'instream', skipAfterSeconds: null },
      });
    expect(edit.status).toBe(200);

    // Campaigns cannot newly add `instream`; keeping it (or leaving the list out) is fine.
    const patch = (campaign: { _id: { toString(): string } }, placement: object) =>
      request(app)
        .patch(`/api/v1/advertiser/campaigns/${campaign._id.toString()}`)
        .set(bearer(live.owner.token))
        .send({ placement });
    const add = await request(app)
      .patch(`/api/v1/advertiser/campaigns/${pageOnly.campaign._id.toString()}`)
      .set(bearer(pageOnly.owner.token))
      .send({ placement: { type: 'all', videoPlacements: ['outstream', 'instream'] } });
    expect(add.status).toBe(400);
    expect(add.body.error.details[0].path).toBe('placement.videoPlacements');
    expect(
      (await patch(live.campaign, { type: 'all' })).body.data.placement.videoPlacements,
    ).toEqual(['outstream', 'instream']);
    expect(
      (await patch(live.campaign, { type: 'all', videoPlacements: ['instream', 'outstream'] }))
        .status,
    ).toBe(200);
    // New campaigns start with outstream only; the limits tell the wizard.
    const created = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(live.owner.token))
      .send({ name: 'Another video', format: 'video', pricingModel: 'cpm', bidPaise: 5_000 });
    expect(created.status).toBe(201);
    expect(created.body.data.placement.videoPlacements).toEqual(['outstream']);
    const limits = await request(app)
      .get('/api/v1/advertiser/campaigns/limits')
      .set(bearer(live.owner.token));
    expect(limits.body.data.instreamVideoEnabled).toBe(false);

    await setGroup('business', { instreamVideoEnabled: true });
    expect(await vastFor(pub.unit)).toMatchObject({ fill: true });
  });
});

// ---------------------------------------------------------------------------------------------
// Units and campaigns in the API (V1, V2, V20)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('in-stream units and video placements in the API (V1, V2, V20)', () => {
  it('creates an in-stream unit with defaults, its VAST tag URL, audited; the placement is fixed', async () => {
    const pub = await publisherWithUnit(null);
    const create = (body: Record<string, unknown>) =>
      request(app)
        .post(`/api/v1/publisher/sites/${pub.site._id.toString()}/units`)
        .set(bearer(pub.token))
        .send({ name: 'Pre-roll', format: 'video', placement: 'other', ...body });
    const res = await create({ video: { placement: 'instream' } });
    expect(res.status).toBe(201);
    expect(res.body.data.video).toEqual({
      placement: 'instream',
      position: 'pre_roll',
      skipAfterSeconds: 5,
      maxDurationSeconds: 30,
    });
    const publicId = res.body.data.publicId as string;
    expect(res.body.data.code.vastUrl).toBe(`${AD_SERVER}/ad/v1/vast?unit=${publicId}`);
    const audit = await AuditLogModel.findOne({ action: 'ad_unit.create' }).lean();
    expect(audit?.changes?.after).toMatchObject({
      video: { placement: 'instream', position: 'pre_roll' },
    });

    const midroll = await create({
      video: {
        placement: 'instream',
        position: 'mid_roll',
        skipAfterSeconds: null,
        maxDurationSeconds: 15,
      },
    });
    expect(midroll.body.data.video).toEqual({
      placement: 'instream',
      position: 'mid_roll',
      skipAfterSeconds: null,
      maxDurationSeconds: 15,
    });
    // Not skippable: no skipoffset and no skip tracker.
    await videoCampaign({ ads: [{ durationMs: 15_000 }] });
    await refreshSnapshot();
    const answer = await vastFor({ publicId: midroll.body.data.publicId as string });
    const xml = answer.fill ? answer.xml : '';
    expect(findAll(parseXml(xml), 'Linear')[0]!.attrs.skipoffset).toBeUndefined();
    expect(xml).not.toContain('event="skip"');
    expect(payloadOf(tokenOf(text(parseXml(xml), 'Impression'))).z).toBe('instream:mid_roll');

    // Outstream units have no in-stream settings and no VAST URL.
    const plain = await create({});
    expect(plain.body.data.video).toEqual({
      placement: 'outstream',
      position: null,
      skipAfterSeconds: null,
      maxDurationSeconds: null,
    });
    expect(plain.body.data.code.vastUrl).toBeNull();
    for (const bad of [
      { video: { placement: 'outstream', position: 'pre_roll' } },
      { video: { placement: 'instream', skipAfterSeconds: 31 } },
      { video: { placement: 'instream', maxDurationSeconds: 5 } },
      { format: 'banner', sizes: ['300x250'], video: { placement: 'instream' } },
    ])
      expect((await create(bad)).status).toBe(400);

    // Where the video plays cannot change on edit (a new unit is needed).
    const edit = await request(app)
      .put(`/api/v1/publisher/units/${res.body.data.id as string}`)
      .set(bearer(pub.token))
      .send({ name: 'Pre-roll', format: 'video', placement: 'other' });
    expect(edit.status).toBe(400);
    const keep = await request(app)
      .put(`/api/v1/publisher/units/${res.body.data.id as string}`)
      .set(bearer(pub.token))
      .send({
        name: 'Pre-roll',
        format: 'video',
        placement: 'other',
        video: { placement: 'instream', maxDurationSeconds: 45 },
      });
    expect(keep.status).toBe(200);
    expect(keep.body.data.video.maxDurationSeconds).toBe(45);
    const toInstream = await request(app)
      .put(`/api/v1/publisher/units/${plain.body.data.id as string}`)
      .set(bearer(pub.token))
      .send({
        name: 'Video',
        format: 'video',
        placement: 'other',
        video: { placement: 'instream' },
      });
    expect(toInstream.status).toBe(400);
  });

  it('video campaigns choose where to play; both by default, kept when left out', async () => {
    const owner = await advertiser();
    const created = await request(app)
      .post('/api/v1/advertiser/campaigns')
      .set(bearer(owner.token))
      .send({ name: 'Video', format: 'video', pricingModel: 'cpv', bidPaise: 100 });
    expect(created.body.data.placement.videoPlacements).toEqual(['outstream', 'instream']);
    const id = created.body.data.id as string;
    const patch = (placement: object) =>
      request(app)
        .patch(`/api/v1/advertiser/campaigns/${id}`)
        .set(bearer(owner.token))
        .send({ placement });
    expect(
      (await patch({ type: 'all', videoPlacements: ['instream'] })).body.data.placement,
    ).toMatchObject({
      videoPlacements: ['instream'],
    });
    expect((await patch({ type: 'all' })).body.data.placement.videoPlacements).toEqual([
      'instream',
    ]);
    expect((await patch({ type: 'all', videoPlacements: [] })).status).toBe(400);
    expect((await patch({ type: 'all', videoPlacements: ['instream', 'instream'] })).status).toBe(
      400,
    );
    // Campaigns saved before VST-01 (no list) play on both.
    const old = await videoCampaign();
    const info = await request(app)
      .get(`/api/v1/advertiser/campaigns/${old.campaign._id.toString()}`)
      .set(bearer(old.owner.token));
    expect(info.body.data.placement.videoPlacements).toEqual(['outstream', 'instream']);
  });
});

// ---------------------------------------------------------------------------------------------
// Reports (V21)
// ---------------------------------------------------------------------------------------------

describe.skipIf(!redisUp)('unitType grouping and the video funnel filter (V21)', () => {
  it('splits banner, outstream and in-stream traffic; the rows add up to the totals', async () => {
    const instream = await publisherWithUnit();
    const { publisher, site } = instream;
    const outstream = await AdUnitModel.create({
      siteId: site._id,
      publisherId: publisher._id,
      publicId: shortId(),
      name: 'In-article video',
      format: 'video',
      placement: 'in_content',
      status: 'active',
    });
    const banner = await AdUnitModel.create({
      siteId: site._id,
      publisherId: publisher._id,
      publicId: shortId(),
      name: 'Sidebar',
      format: 'banner',
      placement: 'sidebar',
      sizes: [{ width: 300, height: 250 }],
      status: 'active',
    });
    const live = await videoCampaign();
    await refreshSnapshot();

    // Two in-stream impressions through the real path: VAST, pings, the event processor.
    for (let i = 0; i < 2; i++) {
      const urls = trackingUrls(parseXml((await askVast(instream.unit)).body as string));
      await ping(urls.imp!);
      await ping(urls.start!);
    }
    await processQueued();
    // Outstream and banner rows straight into the events.
    const at = new Date(Date.now() - 60_000);
    const event = (type: string, unitId: mongoose.Types.ObjectId) => ({
      type,
      at,
      impressionId: `imp-${randomUUID()}`,
      advertiserId: live.owner.user._id,
      campaignId: live.campaign._id,
      adId: live.ads[0]!._id,
      publisherId: publisher._id,
      siteId: site._id,
      adUnitId: unitId,
      pricingModel: 'cpm',
      billable: false,
      costMicros: 0,
      geo: { countryCode: 'IN' },
      device: 'desktop',
      os: 'windows',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await EventModel.insertMany([
      ...Array.from({ length: 3 }, () => event('rendered', outstream._id)),
      ...Array.from({ length: 5 }, () => event('video_start', outstream._id)),
      ...Array.from({ length: 4 }, () => event('rendered', banner._id)),
    ]);
    // The pings were processed as if sent 30 s after the answer (processQueued).
    await rollUpEvents({ at: { $lte: new Date(Date.now() + 60_000) } });

    const today = istDayKey(new Date());
    const report = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=unitType`)
      .set(bearer(instream.token));
    expect(report.status).toBe(200);
    const rows = report.body.data.rows as { key: string; label: string; impressions: number }[];
    expect(Object.fromEntries(rows.map((row) => [row.key, row.impressions]))).toEqual({
      banner: 4,
      video_outstream: 3,
      video_instream: 2,
    });
    expect(rows.find((row) => row.key === 'video_instream')!.label).toBe(
      'Video in the player (in-stream)',
    );
    expect(rows.reduce((sum, row) => sum + row.impressions, 0)).toBe(
      report.body.data.totals.impressions,
    );
    // Advertisers have the grouping too.
    const forAdvertiser = await request(app)
      .get(`/api/v1/reports?from=${today}&to=${today}&groupBy=unitType`)
      .set(bearer(live.owner.token));
    expect(forAdvertiser.body.data.totals.impressions).toBe(9);

    const funnel = (unitType?: string) =>
      request(app)
        .get(
          `/api/v1/reports/video-funnel?from=${today}&to=${today}${unitType ? `&unitType=${unitType}` : ''}`,
        )
        .set(bearer(instream.token));
    expect((await funnel()).body.data.totals.starts).toBe(7);
    expect((await funnel('video_instream')).body.data.totals.starts).toBe(2);
    expect((await funnel('video_outstream')).body.data.totals.starts).toBe(5);
    expect((await funnel('banner')).status).toBe(400);
  });
});
