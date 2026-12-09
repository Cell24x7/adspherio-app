import {
  AD_SIZES,
  TARGETING_LANGUAGES,
  type AdUnitInfo,
  type CategoryInfo,
  type SiteInfo,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';

/** Query keys of the publisher site pages. */
export const siteKeys = {
  all: ['publisher', 'sites'] as const,
  one: (id: string) => ['publisher', 'sites', id] as const,
  units: (id: string, archived: boolean) => ['publisher', 'sites', id, 'units', archived] as const,
};

/** Active categories (for forms); cached for 10 minutes. */
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => apiRequest<CategoryInfo[]>('/categories'),
    staleTime: 10 * 60_000,
  });
}

export function categoryName(categories: readonly CategoryInfo[] | undefined, slug: string | null) {
  if (!slug) return '—';
  return categories?.find((category) => category.slug === slug)?.name ?? slug;
}

export const LANGUAGE_OPTIONS = TARGETING_LANGUAGES.map((language) => ({
  value: language.code,
  label: language.code === 'en' ? language.name : `${language.name} (${language.nativeName})`,
}));

export const SIZE_OPTIONS = AD_SIZES.map((size) => ({
  value: size.key,
  label: `${size.width}×${size.height} ${size.name}`,
}));

export const PLACEMENT_LABELS: Record<AdUnitInfo['placement'], string> = {
  header: 'Header',
  sidebar: 'Sidebar',
  in_content: 'Inside the content',
  footer: 'Footer',
  other: 'Other',
};

export const NO_FILL_LABELS: Record<AdUnitInfo['noFill']['behavior'], string> = {
  collapse: 'Hide the space',
  blank: 'Keep the space empty',
  fallback_html: 'Show my own HTML',
};

export const METHOD_LABELS = {
  meta_tag: 'Meta tag',
  html_file: 'HTML file',
  dns_txt: 'DNS TXT record',
} as const;

const DAY = 86_400_000;

/** Tag health (plan 05 P9): from the last impression time of a site or unit. */
export function tagHealth(lastImpressionAt: string | null, now = Date.now()) {
  if (!lastImpressionAt) return { tone: 'warning' as const, label: 'Tag not detected yet' };
  if (now - new Date(lastImpressionAt).getTime() > 2 * DAY)
    return { tone: 'error' as const, label: 'No impressions in 48 hours' };
  return { tone: 'success' as const, label: 'Tag working' };
}

/** Sites a publisher can add ad units to. */
export function canAddUnits(site: SiteInfo): boolean {
  return site.status === 'pending_approval' || site.status === 'approved';
}
