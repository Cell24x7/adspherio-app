/**
 * Placement and brand safety (REV-03, CMP-02 step 4; plan 06 A10, A11). One pure function the ad
 * server (SRV-01) calls for every candidate ad on a site:
 * - the campaign's placement: all sites, chosen site categories, or chosen sites
 * - the advertiser's excluded site categories
 * - the publisher's blocked ad categories and blocked advertiser domains (PUB-05)
 * - a sensitive ad category runs only on sites that allow it
 */
export interface SafetySite {
  id: string;
  primaryCategory: string;
  secondaryCategory?: string | null | undefined;
  categoryRules: { blocked: readonly string[]; allowedSensitive: readonly string[] };
  blockedAdvertiserDomains: readonly string[];
}

export interface SafetyCampaign {
  placement: {
    type: 'all' | 'categories' | 'sites';
    categorySlugs: readonly string[];
    siteIds: readonly string[];
    excludedCategorySlugs: readonly string[];
  };
}

export interface SafetyAd {
  categorySlug: string;
  landingDomain: string;
}

export type SafetyVerdict =
  | { allowed: true }
  | {
      allowed: false;
      reason:
        | 'placement'
        | 'excluded_site_category'
        | 'blocked_ad_category'
        | 'sensitive_not_allowed'
        | 'blocked_advertiser_domain';
    };

const siteCategories = (site: SafetySite) =>
  [site.primaryCategory, site.secondaryCategory].filter((slug): slug is string => Boolean(slug));

/** `shop.brand.com` is blocked by `brand.com` too. */
export function domainBlocked(landingDomain: string, blocked: readonly string[]): boolean {
  const domain = landingDomain.toLowerCase();
  return blocked.some((entry) => domain === entry || domain.endsWith(`.${entry}`));
}

export function brandSafetyCheck(
  site: SafetySite,
  campaign: SafetyCampaign,
  ad: SafetyAd,
  sensitiveCategories: ReadonlySet<string>,
): SafetyVerdict {
  const categories = siteCategories(site);
  const { placement } = campaign;
  if (
    placement.type === 'categories' &&
    !categories.some((slug) => placement.categorySlugs.includes(slug))
  )
    return { allowed: false, reason: 'placement' };
  if (placement.type === 'sites' && !placement.siteIds.includes(site.id))
    return { allowed: false, reason: 'placement' };
  if (categories.some((slug) => placement.excludedCategorySlugs.includes(slug)))
    return { allowed: false, reason: 'excluded_site_category' };
  if (site.categoryRules.blocked.includes(ad.categorySlug))
    return { allowed: false, reason: 'blocked_ad_category' };
  if (
    sensitiveCategories.has(ad.categorySlug) &&
    !site.categoryRules.allowedSensitive.includes(ad.categorySlug)
  )
    return { allowed: false, reason: 'sensitive_not_allowed' };
  if (domainBlocked(ad.landingDomain, site.blockedAdvertiserDomains))
    return { allowed: false, reason: 'blocked_advertiser_domain' };
  return { allowed: true };
}

export const brandSafetyAllows = (...args: Parameters<typeof brandSafetyCheck>): boolean =>
  brandSafetyCheck(...args).allowed;
