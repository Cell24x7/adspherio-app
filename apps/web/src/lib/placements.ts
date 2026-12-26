/** Placement rules (plan 18): query keys and the text the admin screens show for a rule set. */
import type { PlacementInfo, PlacementSiteMode, SitePlacements } from '@adspherio/shared';

export const placementKeys = {
  all: ['admin', 'placements'] as const,
  list: ['admin', 'placements', 'list'] as const,
  campaign: (id: string) => ['admin', 'placements', 'campaign', id] as const,
  site: (id: string) => ['admin', 'placements', 'site', id] as const,
};

export const SITE_MODE_LABELS: Record<PlacementSiteMode, string> = {
  all: 'Everywhere',
  only: 'Only these websites',
  except: 'All except these websites',
};

const count = (value: number) => value.toLocaleString('en-IN');

/** "Everywhere", "Only: a, b" or "All except: a, b and 3 more". */
export function sitesSummary(sites: PlacementInfo['sites']): string {
  if (sites.mode === 'all') return SITE_MODE_LABELS.all;
  const names = sites.siteRefs.map((site) => site.name);
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${(names.length - 3).toString()} more` : '';
  return `${sites.mode === 'only' ? 'Only' : 'All except'}: ${shown}${more}`;
}

/** "Ghoomo Rajasthan · Home banner · 60%". */
export function shareText(share: PlacementInfo['shares'][number]): string {
  return `${share.siteName} · ${share.unitName ?? 'All units'} · ${share.percent.toString()}%`;
}

/** "1,000/day · 230 today". */
export function capText(cap: PlacementInfo['caps'][number]): string {
  const today = cap.todayImpressions === null ? '' : ` · ${count(cap.todayImpressions)} today`;
  return `${count(cap.dailyImpressions)}/day${today}`;
}

/**
 * How much of a site (unit null) or one unit of it is still free for this campaign, as the API
 * checks it. One unit: 100 − other campaigns' site-wide shares − their shares of that unit − this
 * campaign's own site-wide share of the site in the form. The whole site: 100 − other campaigns'
 * site-wide shares − the fullest unit (other campaigns' shares of it plus this campaign's own
 * shares of it in the form), because every unit's shares plus the site-wide ones stay ≤ 100%.
 */
export function freeForCampaign(
  placements: SitePlacements,
  campaignId: string,
  unitId: string | null,
  ownSiteWidePercent: number,
  ownUnitShares: readonly { unitId: string; percent: number }[] = [],
): number {
  const others = placements.shares.filter((share) => share.campaignId !== campaignId);
  const sum = (filter: (share: (typeof others)[number]) => boolean) =>
    others.filter(filter).reduce((total, share) => total + share.percent, 0);
  const siteWide = sum((share) => share.unitId === null);
  let free: number;
  if (unitId === null) {
    const perUnit = new Map<string, number>();
    for (const share of [...others, ...ownUnitShares]) {
      if (share.unitId === null) continue;
      perUnit.set(share.unitId, (perUnit.get(share.unitId) ?? 0) + share.percent);
    }
    free = 100 - siteWide - Math.max(0, ...perUnit.values());
  } else {
    free = 100 - siteWide - sum((share) => share.unitId === unitId) - ownSiteWidePercent;
  }
  return Math.max(0, Math.min(100, free));
}
