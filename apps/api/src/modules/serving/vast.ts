/**
 * In-stream video through VAST (VST-01, plan 14 V1–V6, V9–V12, V17, S2, S3, S7). The publisher's
 * player asks `GET /ad/v1/vast?unit=…&url=…`; there is no tag, so the signals come from the
 * request (V5) and every check of `/request` runs here too: the domain, bots and datacentres, the
 * per-IP limit, self-traffic, then `pickAds` for targeting, brand safety, budgets, pacing, caps and
 * A/B tests. Tracking and click URLs carry a signed token that lives 60 minutes (mid-rolls).
 */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

import { INSTREAM_RULES, VideoPlacement, type InstreamPosition } from '@adspherio/shared';
import { z } from 'zod';

import { hashIp } from '@/lib/crypto';
import { lookupIp } from '@/lib/geoip';
import { pageMatches } from '@/modules/interests/pageCache';
import { eventInterest, hasHandSetInterests, resolveInterests } from '@/modules/interests/resolve';
import { personKey } from '@/modules/targeting/frequencyCap';
import { parseDevice, type ClientHints } from '@/modules/targeting/device';
import { parseLanguages } from '@/modules/targeting/language';

import { countIpRequest, countServe, countUnitServe } from './counters';
import {
  domainMatches,
  pageDomainOf,
  trafficBlock,
  unitVideoPlacement,
  type Visitor,
} from './eligibility';
import { pickAds } from './pick';
import { getSnapshot, type SnapRendition } from './snapshot';
import { newImpressionId, signAdToken, type AdTokenPayload } from './token';
import { adServerUrl, clickUrlFor } from './urls';
import {
  inlineVast,
  type VastInline,
  type VastMediaFile,
  type VastTracking,
  type VastVersion,
} from './vastXml';

/** What a player sends. `cb` (cache buster) and unknown parameters are ignored. */
export const vastQuerySchema = z.object({
  unit: z.string().trim().min(4).max(40),
  /** Page URL (the player's page); else the Referer is used (V5). */
  url: z.string().max(2_000).optional(),
  /** 4 (VAST 4.2, the default) or 3 (VAST 3.0, V8). */
  v: z.enum(['3', '4']).optional(),
  /** `test=1`: the 10-second test video, never billed (V17). */
  test: z.enum(['0', '1']).optional(),
});
export type VastQuery = z.infer<typeof vastQuerySchema>;

export interface VastRequestMeta {
  ip: string;
  userAgent: string;
  acceptLanguage?: string | undefined;
  referer?: string | undefined;
  hints?: ClientHints;
}

export type VastAnswer =
  | { fill: true; kind: 'paid' | 'test'; xml: string; version: VastVersion }
  | { fill: false; reason: string; version: VastVersion };

/**
 * Player and ad SDK hosts that send their own page as the Referer (V5): never the publisher's
 * page, so they are ignored and the `url` parameter is needed.
 */
const PLAYER_HOSTS = [
  'imasdk.googleapis.com',
  'googleads.g.doubleclick.net',
  's0.2mdn.net',
  'ssl.p.jwpcdn.com',
  'cdn.jwplayer.com',
  'vjs.zencdn.net',
  'cdn.jsdelivr.net',
  'unpkg.com',
];
const isPlayerHost = (domain: string) =>
  PLAYER_HOSTS.some((host) => domain === host || domain.endsWith(`.${host}`));

/** The page the ad would play on: `url`, else the Referer unless it is a player's own page. */
export function vastPageUrl(
  url: string | undefined,
  referer: string | undefined,
): string | undefined {
  if (url) return url;
  const domain = pageDomainOf(referer);
  if (!domain || isPlayerHost(domain)) return undefined;
  return referer;
}

/** The `/vt` tracking codes (V10). Each is mapped to event types in vast.routes.ts. */
export const VAST_TRACKING_CODES = [
  'imp',
  'start',
  'q1',
  'mid',
  'q3',
  'complete',
  'viewable',
  'view',
  'skip',
  'mute',
  'unmute',
  'error',
] as const;
export type VastTrackingCode = (typeof VAST_TRACKING_CODES)[number];

/** Seconds of play that make an in-stream impression viewable (V11: impression + 2 s of play). */
export const INSTREAM_VIEWABLE_MS = 2_000;

const trackingUrl = (token: string, code: VastTrackingCode) =>
  `${adServerUrl()}/ad/v1/vt?t=${encodeURIComponent(token)}&y=${code}`;

/** Media files for the answer (V9): the test video, or the ad's files with H.264 MP4 ≤ 720p first. */
const toMedia = (files: SnapRendition[]): VastMediaFile[] =>
  files.map((file) => ({
    url: file.url,
    mime: file.mime,
    codec: file.codec,
    width: file.width,
    height: file.height,
    bitrateKbps: file.bitrateKbps,
    bytes: file.bytes,
  }));

/**
 * The 10-second, 640×360 test video (V17) in `assets/test-ad/` (made by
 * scripts/make-test-ad-video.ts): H.264 MP4 first, then WebM for browsers without H.264 (V18).
 */
export const TEST_VIDEO = {
  durationMs: 10_000,
  width: 640,
  height: 360,
  files: [
    { name: 'test-ad.mp4', mime: 'video/mp4', codec: 'h264' },
    { name: 'test-ad.webm', mime: 'video/webm', codec: 'vp8' },
  ],
} as const;
export type TestVideoName = (typeof TEST_VIDEO.files)[number]['name'];

/** Where the test video files are (the working directory is apps/api, as for invoice fonts). */
export const testVideoPath = (name: TestVideoName) =>
  resolve(process.cwd(), 'assets/test-ad', name);

let testVideoBytes: Map<string, number> | null = null;
/** File sizes of the test video, read once (0 when a file is missing: no fileSize then). */
function testVideoSize(name: TestVideoName): number {
  testVideoBytes ??= new Map(
    TEST_VIDEO.files.map((file) => {
      try {
        return [file.name, statSync(testVideoPath(file.name)).size];
      } catch {
        return [file.name, 0];
      }
    }),
  );
  return testVideoBytes.get(name) ?? 0;
}

function buildXml(
  token: string,
  input: {
    adId: string;
    servingId: string;
    title: string;
    advertiser: string | null;
    durationMs: number;
    skipAfterSeconds: number | null;
    cpvViewSeconds: number;
    media: VastMediaFile[];
  },
  version: VastVersion,
): string {
  const url = (code: VastTrackingCode) => trackingUrl(token, code);
  const tracking: VastTracking[] = [
    { event: 'start', url: url('start') },
    { event: 'firstQuartile', url: url('q1') },
    { event: 'midpoint', url: url('mid') },
    { event: 'thirdQuartile', url: url('q3') },
    { event: 'complete', url: url('complete') },
    // Viewable = impression + 2 s of play (V11), a progress event in both versions (V8).
    { event: 'progress', offsetMs: INSTREAM_VIEWABLE_MS, url: url('viewable') },
    // A CPV view at `cpvViewSeconds`; a shorter video counts its view at `complete` (V10).
    ...(input.cpvViewSeconds * 1_000 < input.durationMs
      ? [{ event: 'progress' as const, offsetMs: input.cpvViewSeconds * 1_000, url: url('view') }]
      : []),
    { event: 'skip', url: url('skip') },
    { event: 'mute', url: url('mute') },
    { event: 'unmute', url: url('unmute') },
  ];
  const ad: VastInline = {
    adId: input.adId,
    servingId: input.servingId,
    title: input.title,
    advertiser: input.advertiser,
    durationMs: input.durationMs,
    skipAfterSeconds: input.skipAfterSeconds,
    impressionUrl: url('imp'),
    // The player puts the VAST error code in place of [ERRORCODE] (V13).
    errorUrl: `${url('error')}&code=[ERRORCODE]`,
    viewableUrl: url('viewable'),
    // Always our signed redirect: the landing URL is never in the XML (V12).
    clickThroughUrl: clickUrlFor(token),
    tracking,
    media: input.media,
  };
  return inlineVast(ad, version);
}

/**
 * Answers one VAST request. Every "no" is an empty VAST with a reason (V14); errors in Redis or
 * the snapshot are left to the caller, which answers an empty VAST too.
 */
export async function decideVast(
  query: VastQuery,
  meta: VastRequestMeta,
  now = new Date(),
  random: () => number = Math.random,
): Promise<VastAnswer> {
  const version: VastVersion = query.v === '3' ? '3.0' : '4.2';
  const none = (reason: string): VastAnswer => ({ fill: false, reason, version });

  const snapshot = await getSnapshot();
  const unit = snapshot.units.get(query.unit);
  const site = unit ? snapshot.sitesById.get(unit.siteId) : undefined;
  if (!unit || !site) return none('unknown_unit');
  // App units are served to the SDK only (plan 15 R5).
  if (site.kind === 'app') return none('app_unit');
  // Only in-stream units are served through VAST (V1).
  if (unit.format !== 'video' || unitVideoPlacement(unit) !== VideoPlacement.Instream)
    return none('not_instream_unit');
  // Switched off (S7): every request gets an empty VAST, test requests included.
  if (!snapshot.business.instreamVideoEnabled) return none('instream_disabled');

  const pageUrl = vastPageUrl(query.url, meta.referer);
  if (!domainMatches(pageDomainOf(pageUrl), site.domain)) return none('domain_mismatch');

  await countServe('request', now);
  const block = trafficBlock(snapshot, {
    ip: meta.ip,
    userAgent: meta.userAgent,
    webdriver: false,
    headless: false,
  });
  if (block) return none(block);
  const ipHash = hashIp(meta.ip);
  // The `/request` per-IP limit (S3).
  if ((await countIpRequest(ipHash, now)) > snapshot.fraud.maxAdRequestsPerIpPerMinute)
    return none('ip_rate_limit');

  const settings = unit.video!;
  const position: InstreamPosition = settings.position ?? 'pre_roll';
  // No first-party id without a tag: the person key is IP + user agent (V5).
  const person = personKey(undefined, meta.ip, meta.userAgent);
  const selfTraffic = snapshot.publisherIpHashes.get(site.publisherId)?.has(ipHash) === true;
  const base: Omit<AdTokenPayload, 'c' | 'a' | 'v' | 'm' | 'b' | 'k'> = {
    i: newImpressionId(),
    u: unit.id,
    s: site.id,
    p: site.publisherId,
    t: now.getTime(),
    h: ipHash.slice(0, 12),
    f: 'video',
    q: person,
    z: `instream:${position}`,
    l: INSTREAM_RULES.vastTokenTtlSeconds,
    ...(selfTraffic ? { o: 1 as const } : {}),
  };
  const cpvViewSeconds = snapshot.business.cpvViewSeconds;

  if (query.test === '1') {
    const token = signAdToken({ ...base, c: '', a: '', v: '', m: 'cpm', b: 0, k: 'test' });
    const xml = buildXml(
      token,
      {
        adId: 'adspherio-test',
        servingId: base.i,
        title: `Test ad for ${site.domain}`,
        advertiser: 'Adspherio',
        durationMs: TEST_VIDEO.durationMs,
        skipAfterSeconds: settings.skipAfterSeconds,
        cpvViewSeconds,
        media: TEST_VIDEO.files.map((file) => {
          const bytes = testVideoSize(file.name);
          return {
            url: `${adServerUrl()}/ad/v1/test-ad/${file.name}`,
            mime: file.mime,
            codec: file.codec,
            width: TEST_VIDEO.width,
            height: TEST_VIDEO.height,
            bitrateKbps: Math.round((bytes * 8) / TEST_VIDEO.durationMs),
            bytes,
          };
        }),
      },
      version,
    );
    return { fill: true, kind: 'test', xml, version };
  }
  // Before approval the tag can be tested, but no paid ad plays.
  if (site.testOnly) return none('site_not_approved');
  const unitRef = { unitId: unit.id, siteId: site.id, publisherId: site.publisherId };
  await countUnitServe('request', unitRef, now);

  // Interests (V6): unit list → site list → the page cache by URL (read only, S5) → categories.
  const input = {
    unitInterests: unit.interests,
    siteInterests: site.interests,
    primaryCategory: site.primaryCategory,
    secondaryCategory: site.secondaryCategory,
  };
  const page = resolveInterests({
    ...input,
    pageMatches: hasHandSetInterests(input)
      ? []
      : await pageMatches(site.id, pageUrl, {}, { write: false }),
  });
  const interestRule = snapshot.business.interestTargetingEnabled;
  const visitor: Visitor = {
    location: await lookupIp(meta.ip),
    device: parseDevice(meta.userAgent, meta.hints),
    languages: parseLanguages(undefined, meta.acceptLanguage),
    interests: page.interests,
  };
  const { picks, eligible } = await pickAds(
    { snapshot, site, unit, visitor, person, slotWidth: null, now, random, interestRule },
    1,
  );
  const pick = picks[0];
  const video = pick?.ad.video;
  if (!pick || !video) return none(eligible === 0 ? 'no_eligible_ads' : 'no_budget');

  const { campaign, ad } = pick;
  const experiment = campaign.experiment;
  const token = signAdToken({
    ...base,
    c: campaign.id,
    a: ad.id,
    v: campaign.advertiserId,
    m: campaign.pricingModel,
    b: campaign.bidPaise,
    k: 'paid',
    ...(experiment ? { x: experiment.id, e: experiment.epoch } : {}),
    n: eventInterest(interestRule ? campaign.interests : [], page),
  });
  const xml = buildXml(
    token,
    {
      adId: ad.id,
      servingId: base.i,
      // Never the advertiser's own ad name (review L4): players may show the title.
      title: ad.landingDomain || 'Advertisement',
      advertiser: ad.landingDomain || null,
      durationMs: video.durationMs,
      skipAfterSeconds: settings.skipAfterSeconds,
      cpvViewSeconds,
      media: toMedia(video.renditions),
    },
    version,
  );
  await countServe('filled', now);
  await countUnitServe('filled', unitRef, now);
  return { fill: true, kind: 'paid', xml, version };
}
