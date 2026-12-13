/** Ad units and their tag code (PUB-04, plan 05 P7–P9). */
import {
  AdUnitStatus,
  SiteStatus,
  getAdSize,
  type AdUnitInfo,
  type AdUnitRequest,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, notFound } from '@/lib/errors';
import { newPublicId } from '@/lib/ids';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';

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
    lastImpressionAt: unit.lastImpressionAt?.toISOString() ?? null,
    createdAt: (unit.createdAt ?? new Date(0)).toISOString(),
    code: tagCode(site.publicId, unit.publicId, site.domain),
  };
}

function toDoc(
  input: AdUnitRequest & {
    sizes: string[];
    noFill: { behavior: string; fallbackHtml?: string | undefined };
  },
) {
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
  input: Parameters<typeof toDoc>[0],
  ctx: RequestContext,
): Promise<AdUnitInfo> {
  const site = await ownSite(publisherId, siteId);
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
    after: { name: unit.name, format: unit.format, interests: [...unit.interests] },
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
  input: Parameters<typeof toDoc>[0],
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
    },
    after: {
      name: doc.name,
      placement: doc.placement,
      ...(doc.interests ? { interests: doc.interests } : {}),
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
