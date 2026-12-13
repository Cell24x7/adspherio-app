/** Ad units and their tag code (PUB-04, plan 05 P7–P9). */
import {
  AdFormat,
  AdUnitStatus,
  SiteStatus,
  getAdSize,
  sanitiseNativeCss,
  type AdUnitInfo,
  type NativeUnitConfig,
  type adUnitRequestSchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { badRequest, notFound } from '@/lib/errors';
import { newPublicId } from '@/lib/ids';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { getSettings } from '@/modules/settings/settings.service';

import { AdUnitModel, type AdUnit } from './adUnit.model';
import { ownSite } from './site.service';

/** Sites where units can be created (code can go live before approval; nothing serves until then). */
const UNIT_SITE_STATUSES: readonly SiteStatus[] = [SiteStatus.PendingApproval, SiteStatus.Approved];

const sizeKey = (size: { width: number; height: number }) => `${size.width}x${size.height}`;

/** The code a publisher copies (P8). */
export function tagCode(sitePublicId: string, unitPublicId: string, domain: string) {
  return {
    siteScript: `<script async src="${env.AD_TAG_URL}" data-site="${sitePublicId}"></script>`,
    unitDiv: `<div class="adspherio-unit" data-unit="${unitPublicId}"></div>`,
    testUrl: `https://${domain}/?adspherio_test=1`,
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
    lastImpressionAt: unit.lastImpressionAt?.toISOString() ?? null,
    createdAt: (unit.createdAt ?? new Date(0)).toISOString(),
    code: tagCode(site.publicId, unit.publicId, site.domain),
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
    },
  });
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
  const doc = toDoc(input);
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
    },
    after: {
      name: doc.name,
      placement: doc.placement,
      ...(doc.interests ? { interests: doc.interests } : {}),
      ...(doc.native ? { native: nativeOf(doc) } : {}),
    },
  });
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
