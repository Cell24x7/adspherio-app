/** Ad units and their tag code (PUB-04, plan 05 P7–P9). */
import {
  APP_BANNER_SIZES,
  APP_INTERSTITIAL_SIZES,
  AdFormat,
  AdUnitStatus,
  NativeLayout,
  NoFillBehavior,
  SDK_DISTRIBUTION,
  SDK_VERSIONS,
  SiteStatus,
  VideoPlacement,
  getAdSize,
  sanitiseNativeCss,
  type AdUnitInfo,
  type AppPlatform,
  type AppUnitCode,
  type NativeUnitConfig,
  type VideoUnitConfig,
  type adUnitRequestSchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { badRequest, notFound } from '@/lib/errors';
import { newPublicId } from '@/lib/ids';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { adTagUrl, vastTagUrl } from '@/modules/serving/urls';
import { getSettings } from '@/modules/settings/settings.service';

import { AdUnitModel, type AdUnit } from './adUnit.model';
import { refreshInterestReview } from './interestReview';
import type { Site } from './site.model';
import { isApp, ownSite } from './site.service';

/** Sites where units can be created (code can go live before approval; nothing serves until then). */
const UNIT_SITE_STATUSES: readonly SiteStatus[] = [SiteStatus.PendingApproval, SiteStatus.Approved];

const sizeKey = (size: { width: number; height: number }) => `${size.width}x${size.height}`;

/** True for an in-stream video unit (VST-01); a video unit without settings is outstream. */
export const isInstream = (unit: Pick<AdUnit, 'format' | 'video'>) =>
  unit.format === AdFormat.Video && unit.video?.placement === VideoPlacement.Instream;

/** The code a publisher copies (P8), and the VAST tag URL of an in-stream unit (VST-02). */
export function tagCode(
  sitePublicId: string,
  unit: Pick<AdUnit, 'publicId' | 'format' | 'video'>,
  domain: string,
): AdUnitInfo['code'] {
  return {
    kind: 'web',
    siteScript: `<script async src="${adTagUrl()}" data-site="${sitePublicId}"></script>`,
    unitDiv: `<div class="adspherio-unit" data-unit="${unit.publicId}"></div>`,
    testUrl: `https://${domain}/?adspherio_test=1`,
    vastUrl: isInstream(unit) ? vastTagUrl(unit.publicId) : null,
  };
}

/** The banner size constant of the SDKs (K3): `BANNER_320x50` and so on. */
const sdkSize = (unit: Pick<AdUnit, 'sizes'>) => {
  const size = unit.sizes[0];
  return size ? `BANNER_${String(size.width)}x${String(size.height)}` : 'BANNER_320x50';
};

/**
 * The SDK snippets of an app unit (plan 15 U8): Gradle and Kotlin for Android, Swift Package
 * Manager or CocoaPods and Swift for iOS, with the app id and unit id. The app key is not here:
 * it is on the app page (R4), so `YOUR_APP_KEY` marks where it goes.
 */
export function appCode(
  appPublicId: string,
  platform: AppPlatform,
  unit: Pick<AdUnit, 'publicId' | 'format' | 'sizes' | 'interstitial'>,
): AppUnitCode {
  const id = unit.publicId;
  const version = SDK_VERSIONS[platform].latest;
  const interstitial = Boolean(unit.interstitial);
  let kotlinUnit: string;
  let swiftUnit: string;
  if (interstitial) {
    kotlinUnit = [
      `InterstitialAd.load(this, "${id}", object : InterstitialAdListener {`,
      '    override fun onLoaded(ad: InterstitialAd) {',
      '        // Show it at a natural break, never as the app opens.',
      '        ad.show(this@MainActivity)',
      '    }',
      '    override fun onFailed(error: AdError) {}',
      '})',
    ].join('\n');
    swiftUnit = [
      `InterstitialAd.load(unitId: "${id}", delegate: self)`,
      '',
      '// AdspherioAdDelegate',
      'func adLoaded(_ ad: AdspherioAd) {',
      '    // Show it at a natural break, never as the app opens.',
      '    (ad as? InterstitialAd)?.show(from: self)',
      '}',
    ].join('\n');
  } else if (unit.format === AdFormat.Native) {
    kotlinUnit = [
      `NativeAdLoader(this, "${id}").load(1, object : NativeAdLoadListener {`,
      '    override fun onLoaded(ads: List<NativeAd>) {',
      '        // Fill your NativeAdView (with its AdLabelView) and call setNativeAd(ad).',
      '        nativeAdView.setNativeAd(ads.first())',
      '    }',
      '    override fun onFailed(error: AdError) {}',
      '})',
    ].join('\n');
    swiftUnit = [
      `let loader = NativeAdLoader(unitId: "${id}")`,
      'loader.load(count: 1) { [weak self] result in',
      '    // Fill your NativeAdView (with its AdLabelView) and call setNativeAd(_:).',
      '    if case .success(let ads) = result { self?.nativeAdView.setNativeAd(ads.first) }',
      '}',
    ].join('\n');
  } else if (unit.format === AdFormat.Video) {
    kotlinUnit = [
      `val video = VideoAdView(this, "${id}")`,
      'container.addView(video)',
      'video.load()',
    ].join('\n');
    swiftUnit = [
      `let video = VideoAdView(unitId: "${id}")`,
      'container.addSubview(video)',
      'video.load()',
    ].join('\n');
  } else {
    kotlinUnit = [
      `val banner = BannerView(this, "${id}", AdSize.${sdkSize(unit)})`,
      'container.addView(banner)',
      'banner.load()',
    ].join('\n');
    swiftUnit = [
      `let banner = BannerView(unitId: "${id}", size: .${sdkSize(unit).replace('BANNER_', 'banner')})`,
      'container.addSubview(banner)',
      'banner.load()',
    ].join('\n');
  }
  return {
    kind: 'app',
    platform,
    gradle: `implementation("${SDK_DISTRIBUTION.mavenArtifact}:${version}")`,
    kotlinInit: [
      '// In Application.onCreate()',
      `Adspherio.initialize(this, "${appPublicId}", "YOUR_APP_KEY", AdspherioConfig())`,
    ].join('\n'),
    kotlinUnit,
    spm: `.package(url: "${SDK_DISTRIBUTION.swiftPackageUrl}", from: "${version}")`,
    podfile: `pod '${SDK_DISTRIBUTION.podName}', :git => '${SDK_DISTRIBUTION.swiftPackageUrl}.git', :tag => '${version}'`,
    swiftInit: [
      '// In application(_:didFinishLaunchingWithOptions:)',
      `Adspherio.initialize(appId: "${appPublicId}", appKey: "YOUR_APP_KEY")`,
    ].join('\n'),
    swiftUnit,
  };
}

/** A unit's video settings for responses (null for banner and native units). */
export function videoOf(unit: Pick<AdUnit, 'format' | 'video'>): AdUnitInfo['video'] {
  if (unit.format !== AdFormat.Video) return null;
  const video = unit.video;
  if (video?.placement !== VideoPlacement.Instream)
    return {
      placement: VideoPlacement.Outstream,
      position: null,
      skipAfterSeconds: null,
      maxDurationSeconds: null,
    };
  return {
    placement: VideoPlacement.Instream,
    position: video.position ?? 'pre_roll',
    skipAfterSeconds: video.skipAfterSeconds ?? null,
    maxDurationSeconds: video.maxDurationSeconds ?? null,
  };
}

/** What is stored for a video unit: nothing for outstream, the three settings for in-stream. */
function videoDoc(video: VideoUnitConfig | undefined) {
  if (video?.placement !== VideoPlacement.Instream) return undefined;
  return {
    placement: VideoPlacement.Instream,
    position: video.position,
    // null = cannot be skipped: stored as a missing field.
    ...(video.skipAfterSeconds !== null ? { skipAfterSeconds: video.skipAfterSeconds } : {}),
    maxDurationSeconds: video.maxDurationSeconds,
  };
}

/** A unit's native settings for responses (null for banner and video units). */
export function nativeOf(unit: Pick<AdUnit, 'native'>): AdUnitInfo['native'] {
  const native = unit.native;
  if (!native) return null;
  return {
    layout: native.layout,
    count: native.count,
    label: native.label,
    title: native.title ?? null,
    css: native.css ?? null,
  };
}

type UnitSite = Pick<Site, 'publicId' | 'domain' | 'kind' | 'app'>;

export function toInfo(unit: AdUnit & { createdAt?: Date }, site: UnitSite): AdUnitInfo {
  return {
    id: unit._id.toString(),
    siteId: unit.siteId.toString(),
    publicId: unit.publicId,
    name: unit.name,
    format: unit.format,
    sizes: unit.sizes.map(sizeKey),
    placement: unit.placement,
    noFill: {
      behavior: unit.noFill?.behavior ?? 'collapse',
      fallbackHtml: unit.noFill?.fallbackHtml ?? null,
    },
    status: unit.status,
    interests: unit.interests ?? [],
    native: nativeOf(unit),
    video: videoOf(unit),
    interstitial: unit.interstitial
      ? { minIntervalSeconds: unit.interstitial.minIntervalSeconds }
      : null,
    lastImpressionAt: unit.lastImpressionAt?.toISOString() ?? null,
    createdAt: (unit.createdAt ?? new Date(0)).toISOString(),
    code:
      isApp(site) && site.app
        ? appCode(site.publicId, site.app.platform, unit)
        : tagCode(site.publicId, unit, site.domain ?? ''),
  };
}

type UnitInput = z.output<typeof adUnitRequestSchema>;

/**
 * What is stored for a native unit. The schema already sanitised the CSS; it is checked once more
 * here, so nothing but the sanitiser's own output can ever be stored (plan 14 N8).
 */
function nativeDoc(native: NativeUnitConfig) {
  const css = native.css ? sanitiseNativeCss(native.css) : null;
  if (css && css.errors.length > 0)
    throw badRequest('The CSS cannot be used', [
      ...css.errors.map((message) => ({ path: 'native.css', message })),
    ]);
  return {
    layout: native.layout,
    count: native.count,
    label: native.label,
    ...(native.title ? { title: native.title } : {}),
    ...(css?.css ? { css: css.css } : {}),
  };
}

function toDoc(input: UnitInput) {
  return {
    name: input.name,
    format: input.format,
    sizes: input.sizes.map((key) => {
      const size = getAdSize(key);
      if (!size)
        throw badRequest(`Unknown size ${key}`, [
          { path: 'sizes', message: `Unknown size ${key}` },
        ]);
      return { width: size.width, height: size.height };
    }),
    placement: input.placement,
    noFill: {
      behavior: input.noFill.behavior,
      ...(input.noFill.behavior === 'fallback_html' && input.noFill.fallbackHtml
        ? { fallbackHtml: input.noFill.fallbackHtml }
        : {}),
    },
    // Hand-set interests (plan 14 I7); left out = unchanged on edit.
    ...(input.interests !== undefined ? { interests: input.interests } : {}),
    // Native settings (NAT-02) are set as a whole, like `noFill`.
    ...(input.format === AdFormat.Native && input.native
      ? { native: nativeDoc(input.native) }
      : {}),
  };
}

/** The in-stream settings to store, or undefined for an outstream (or non-video) unit. */
const videoDocOf = (input: UnitInput) =>
  input.format === AdFormat.Video ? videoDoc(input.video) : undefined;

const APP_BANNER_KEYS: ReadonlySet<string> = new Set(APP_BANNER_SIZES);
const INTERSTITIAL_KEYS: ReadonlySet<string> = new Set(APP_INTERSTITIAL_SIZES);

/**
 * Units of apps and websites follow different rules (plan 15 U1–U6). Apps: the four app banner
 * sizes, interstitials (banner with the four app-only sizes, or video), native without CSS or a
 * heading (stored as in-feed), outstream video only, and no fill is always `collapse`. Websites:
 * no app-only sizes and no interstitials. Returns the input to store.
 */
function unitInputFor(site: UnitSite, input: UnitInput): UnitInput {
  if (!isApp(site)) {
    const appOnly = input.sizes.filter((key) => getAdSize(key)?.appOnly);
    if (appOnly.length > 0)
      throw badRequest('Interstitial sizes show only in apps', [
        { path: 'sizes', message: `${appOnly.join(', ')} only shows in apps` },
      ]);
    if (input.interstitial)
      throw badRequest('Interstitials are for apps', [
        { path: 'interstitial', message: 'Only app units can be interstitials' },
      ]);
    return input;
  }
  if (input.noFill.behavior !== NoFillBehavior.Collapse)
    throw badRequest('App units collapse when there is no ad', [
      { path: 'noFill.behavior', message: 'Only "collapse" in apps' },
    ]);
  if (input.format === AdFormat.Video && input.video?.placement === VideoPlacement.Instream)
    throw badRequest('Video in your own player is not available in apps yet', [
      { path: 'video.placement', message: 'Choose video in the app (outstream)' },
    ]);
  if (input.format === AdFormat.Native) {
    if (input.native?.css || input.native?.title)
      throw badRequest('App native ads use your own views', [
        { path: 'native', message: 'No CSS or heading in apps' },
      ]);
    return input.native
      ? { ...input, native: { ...input.native, layout: NativeLayout.InFeed } }
      : input;
  }
  if (input.interstitial && input.format === AdFormat.Banner) {
    const wrong = input.sizes.filter((key) => !INTERSTITIAL_KEYS.has(key));
    if (wrong.length > 0)
      throw badRequest('Interstitials use the four interstitial sizes', [
        { path: 'sizes', message: `${wrong.join(', ')} is not an interstitial size` },
      ]);
    return { ...input, sizes: [...APP_INTERSTITIAL_SIZES] };
  }
  if (input.format === AdFormat.Banner) {
    const wrong = input.sizes.filter((key) => !APP_BANNER_KEYS.has(key));
    if (wrong.length > 0)
      throw badRequest('Choose app banner sizes', [
        {
          path: 'sizes',
          message: `${wrong.join(', ')} cannot be used in apps (${APP_BANNER_SIZES.join(', ')})`,
        },
      ]);
  }
  return input;
}

/** The interstitial settings to store (app banner or video units), or undefined. */
const interstitialDocOf = (input: UnitInput) =>
  input.interstitial && (input.format === AdFormat.Banner || input.format === AdFormat.Video)
    ? { minIntervalSeconds: input.interstitial.minIntervalSeconds }
    : undefined;

export async function listUnits(
  publisherId: string,
  siteId: string,
  includeArchived = false,
): Promise<AdUnitInfo[]> {
  const site = await ownSite(publisherId, siteId);
  // Auto spaces (plan 19) are the super admin's: the publisher sees them on the auto ads card.
  const units = await AdUnitModel.find({
    siteId: site._id,
    auto: trusted({ $exists: false }),
    ...(includeArchived ? {} : { status: trusted({ $ne: AdUnitStatus.Archived }) }),
  })
    .sort({ createdAt: -1 })
    .lean<(AdUnit & { createdAt: Date })[]>();
  return units.map((unit) => toInfo(unit, site));
}

export async function createUnit(
  publisherId: string,
  siteId: string,
  raw: UnitInput,
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const site = await ownSite(publisherId, siteId);
  const input = unitInputFor(site, raw);
  const interstitial = interstitialDocOf(input);
  // Native ads switched off (plan 14 S7): no new native units.
  if (input.format === AdFormat.Native && !(await getSettings('business')).nativeAdsEnabled)
    throw badRequest('Native ads are not available right now', [
      { path: 'format', message: 'Choose banner or video' },
    ]);
  // In-stream video switched off (plan 14 S7): no new in-stream units. Outstream is not affected.
  const video = videoDocOf(input);
  if (video && !(await getSettings('business')).instreamVideoEnabled)
    throw badRequest('Video in your own player is not available right now', [
      { path: 'video.placement', message: 'Choose video in the page (outstream)' },
    ]);
  if (!UNIT_SITE_STATUSES.includes(site.status)) {
    throw badRequest(
      site.status === SiteStatus.PendingVerification
        ? isApp(site)
          ? 'Verify the app before creating ad units'
          : 'Verify the website before creating ad units'
        : 'Ad units cannot be added to this website',
    );
  }
  const unit = await AdUnitModel.create({
    siteId: site._id,
    publisherId: site.publisherId,
    publicId: newPublicId(),
    status: AdUnitStatus.Active,
    ...toDoc(input),
    ...(video ? { video } : {}),
    ...(interstitial ? { interstitial } : {}),
  });
  await audit(ctx, {
    action: 'ad_unit.create',
    targetType: 'adUnit',
    targetId: unit._id,
    after: {
      name: unit.name,
      format: unit.format,
      interests: [...unit.interests],
      ...(unit.native ? { native: nativeOf(unit) } : {}),
      ...(unit.format === AdFormat.Video ? { video: videoOf(unit) } : {}),
      ...(interstitial ? { interstitial } : {}),
    },
  });
  // Hand-set interests far from the site's topics are marked for admin review (review L7).
  if (unit.interests.length > 0) await refreshInterestReview(site._id);
  return toInfo(unit.toObject(), site);
}

async function ownUnit(publisherId: string, unitId: string) {
  if (!Types.ObjectId.isValid(unitId)) throw notFound('Ad unit not found');
  const unit = await AdUnitModel.findOne({
    _id: unitId,
    publisherId: new Types.ObjectId(publisherId),
    auto: trusted({ $exists: false }),
  }).lean<AdUnit & { createdAt: Date }>();
  if (!unit) throw notFound('Ad unit not found');
  const site = await ownSite(publisherId, unit.siteId.toString());
  return { unit, site };
}

export async function updateUnit(
  publisherId: string,
  unitId: string,
  raw: UnitInput,
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const { unit, site } = await ownUnit(publisherId, unitId);
  if (unit.status === AdUnitStatus.Archived) throw badRequest('This ad unit is archived');
  if (raw.format !== unit.format)
    throw badRequest('The format of an ad unit cannot change. Create a new unit instead.');
  // Full screen or not is fixed, like the format (plan 15 U3). Left out on edit = unchanged.
  const keepInterstitial =
    raw.interstitial === undefined && unit.interstitial
      ? { minIntervalSeconds: unit.interstitial.minIntervalSeconds }
      : raw.interstitial;
  if (Boolean(keepInterstitial) !== Boolean(unit.interstitial))
    throw badRequest('A unit cannot become or stop being an interstitial. Create a new unit.', [
      { path: 'interstitial', message: 'Fixed after the unit is created' },
    ]);
  const input = unitInputFor(site, { ...raw, interstitial: keepInterstitial ?? null });
  const interstitial = interstitialDocOf(input);
  // Where a video plays is fixed, like the format (plan 14 Answers): a new unit is needed.
  const video = videoDocOf(input);
  const wasInstream = isInstream(unit);
  if (unit.format === AdFormat.Video && Boolean(video) !== wasInstream)
    throw badRequest('Where the video plays cannot change. Create a new unit instead.', [
      { path: 'video.placement', message: 'Fixed after the unit is created' },
    ]);
  const doc = {
    ...toDoc(input),
    ...(video ? { video } : {}),
    ...(interstitial ? { interstitial } : {}),
  };
  // `noFill` is set as a whole: it has `fallbackHtml` only for `fallback_html`, so the old HTML goes
  // with any other behaviour. (Unsetting `noFill.fallbackHtml` beside it was a path conflict that
  // made every such edit fail.)
  await AdUnitModel.updateOne({ _id: unit._id }, { $set: doc });
  await audit(ctx, {
    action: 'ad_unit.update',
    targetType: 'adUnit',
    targetId: unit._id,
    before: {
      name: unit.name,
      placement: unit.placement,
      ...(doc.interests ? { interests: unit.interests ?? [] } : {}),
      ...(doc.native ? { native: nativeOf(unit) } : {}),
      ...(video ? { video: videoOf(unit) } : {}),
    },
    after: {
      name: doc.name,
      placement: doc.placement,
      ...(doc.interests ? { interests: doc.interests } : {}),
      ...(doc.native ? { native: nativeOf(doc) } : {}),
      ...(video ? { video: videoOf({ format: unit.format, video }) } : {}),
    },
  });
  if (doc.interests) await refreshInterestReview(site._id);
  return toInfo((await AdUnitModel.findById(unit._id).lean<AdUnit & { createdAt: Date }>())!, site);
}

/** Active ↔ paused, or archived (final: the tag stops showing ads in it). */
export async function setUnitStatus(
  publisherId: string,
  unitId: string,
  status: AdUnitStatus,
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const { unit, site } = await ownUnit(publisherId, unitId);
  if (unit.status === AdUnitStatus.Archived) throw badRequest('This ad unit is archived');
  await AdUnitModel.updateOne({ _id: unit._id }, { $set: { status } });
  await audit(ctx, {
    action: 'ad_unit.status',
    targetType: 'adUnit',
    targetId: unit._id,
    before: { status: unit.status },
    after: { status },
  });
  return toInfo({ ...unit, status }, site);
}
