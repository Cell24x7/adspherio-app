import type { AdUnitInfo } from '@adspherio/shared';

import { AdUnitModel, type AdUnit } from './adUnit.model';
import { toInfo } from './adUnit.service';
import type { Site } from './site.model';

/** All units of a site or app (archived too), for the admin site page. */
export async function listUnitsForAdmin(site: Site): Promise<AdUnitInfo[]> {
  const units = await AdUnitModel.find({ siteId: site._id })
    .sort({ createdAt: -1 })
    .lean<(AdUnit & { createdAt: Date })[]>();
  return units.map((unit) => toInfo(unit, site));
}
