import type { AdUnitInfo } from '@adspherio/shared';

import { AdUnitModel, type AdUnit } from './adUnit.model';
import { nativeOf, tagCode, videoOf } from './adUnit.service';
import type { Site } from './site.model';

/** All units of a site (archived too), for the admin site page. */
export async function listUnitsForAdmin(site: Site): Promise<AdUnitInfo[]> {
  const units = await AdUnitModel.find({ siteId: site._id })
    .sort({ createdAt: -1 })
    .lean<(AdUnit & { createdAt: Date })[]>();
  return units.map((unit) => ({
    id: unit._id.toString(),
    siteId: site._id.toString(),
    publicId: unit.publicId,
    name: unit.name,
    format: unit.format,
    sizes: unit.sizes.map((size) => `${size.width}x${size.height}`),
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
    createdAt: unit.createdAt.toISOString(),
    code: tagCode(site.publicId, unit, site.domain),
  }));
}
