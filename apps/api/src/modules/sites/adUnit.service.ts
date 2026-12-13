/** Ad units and their tag code (PUB-04, plan 05 P7–P9). */
import {
  AdFormat,
  AdUnitStatus,
  SiteStatus,
  VideoPlacement,
  getAdSize,
  sanitiseNativeCss,
  type AdUnitInfo,
  type NativeUnitConfig,
  type VideoUnitConfig,
  type adUnitRequestSchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { badRequest, notFound } from '@/lib/errors';
import { newPublicId } from '@/lib/ids';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { vastTagUrl } from '@/modules/serving/urls';
import { getSettings } from '@/modules/settings/settings.service';

import { AdUnitModel, type AdUnit } from './adUnit.model';
import { refreshInterestReview } from './interestReview';
import { ownSite } from './site.service';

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
    siteScript: `<script async src="${env.AD_TAG_URL}" data-site="${sitePublicId}"></script>`,
    unitDiv: `<div class="adspherio-unit" data-unit="${unit.publicId}"></div>`,
    testUrl: `https://${domain}/?adspherio_test=1`,
    vastUrl: isInstream(unit) ? vastTagUrl(unit.publicId) : null,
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

function toInfo(
  unit: AdUnit & { createdAt?: Date },
  site: { publicId: string; domain: string },
): AdUnitInfo {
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
    lastImpressionAt: unit.lastImpressionAt?.toISOString() ?? null,
    createdAt: (unit.createdAt ?? new Date(0)).toISOString(),
    code: tagCode(site.publicId, unit, site.domain),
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

export async function listUnits(
  publisherId: string,
  siteId: string,
  includeArchived = false,
): Promise<AdUnitInfo[]> {
  const site = await ownSite(publisherId, siteId);
  const units = await AdUnitModel.find({
    siteId: site._id,
    ...(includeArchived ? {} : { status: trusted({ $ne: AdUnitStatus.Archived }) }),
  })
    .sort({ createdAt: -1 })
    .lean<(AdUnit & { createdAt: Date })[]>();
  return units.map((unit) => toInfo(unit, site));
}

export async function createUnit(
  publisherId: string,
  siteId: string,
  input: UnitInput,
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const site = await ownSite(publisherId, siteId);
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
        ? 'Verify the website before creating ad units'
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
  }).lean<AdUnit & { createdAt: Date }>();
  if (!unit) throw notFound('Ad unit not found');
  const site = await ownSite(publisherId, unit.siteId.toString());
  return { unit, site };
}

export async function updateUnit(
  publisherId: string,
  unitId: string,
  input: UnitInput,
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const { unit, site } = await ownUnit(publisherId, unitId);
  if (unit.status === AdUnitStatus.Archived) throw badRequest('This ad unit is archived');
  if (input.format !== unit.format)
    throw badRequest('The format of an ad unit cannot change. Create a new unit instead.');
  // Where a video plays is fixed, like the format (plan 14 Answers): a new unit is needed.
  const video = videoDocOf(input);
  const wasInstream = isInstream(unit);
  if (unit.format === AdFormat.Video && Boolean(video) !== wasInstream)
    throw badRequest('Where the video plays cannot change. Create a new unit instead.', [
      { path: 'video.placement', message: 'Fixed after the unit is created' },
    ]);
  const doc = { ...toDoc(input), ...(video ? { video } : {}) };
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
