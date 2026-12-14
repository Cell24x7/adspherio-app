import {
  TARGETING_LANGUAGES,
  UNIT_TYPE_LABELS,
  WEB_AD_SIZES,
  unitTypeOf,
  type AdUnitInfo,
  type CategoryInfo,
  type InstreamPosition,
  type NativeLabel,
  type NativeLayout,
  type AppInfo,
  type SiteInfo,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';
import { appKeys } from '@/lib/apps';

/** Query keys of the publisher site pages. */
export const siteKeys = {
  all: ['publisher', 'sites'] as const,
  one: (id: string) => ['publisher', 'sites', id] as const,
  units: (id: string, archived: boolean) => ['publisher', 'sites', id, 'units', archived] as const,
};

/**
 * Puts a saved website or app into the cache. Apps (plan 15 P1) answer some site routes (brand
 * safety, ads.txt) with the site fields only, so the app's keys are kept from the cache.
 */
export function useSiteUpdate(site: Pick<SiteInfo, 'id' | 'kind'>) {
  const client = useQueryClient();
  return async (next: SiteInfo) => {
    if (site.kind === 'app') {
      client.setQueryData<AppInfo>(appKeys.one(site.id), (old) =>
        old
          ? {
              ...old,
              ...next,
              app: next.app ?? old.app,
              keys: 'keys' in next ? (next as AppInfo).keys : old.keys,
            }
          : old,
      );
      await client.invalidateQueries({ queryKey: appKeys.all, exact: true });
      return;
    }
    client.setQueryData(siteKeys.one(site.id), next);
    await client.invalidateQueries({ queryKey: siteKeys.all, exact: true });
  };
}

/** "website" or "app", for copy shared by both pages. */
export const siteNoun = (site: Pick<SiteInfo, 'kind'>) => (site.kind === 'app' ? 'app' : 'website');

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

/** Website units: the app-only interstitial sizes are left out (plan 15 U3). */
export const SIZE_OPTIONS = WEB_AD_SIZES.map((size) => ({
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

/** Native unit layouts (NAT-02, plan 14 N7). */
export const NATIVE_LAYOUT_LABELS: Record<NativeLayout, { label: string; description: string }> = {
  in_feed: {
    label: 'In the feed',
    description: 'One ad between your articles or posts, with a large image.',
  },
  content_recommendation: {
    label: 'Recommended ads row',
    description: 'A row of small ads, often under an article.',
  },
  side_card: {
    label: 'Side card',
    description: 'A small square image beside the text, for sidebars.',
  },
};

export const NATIVE_LABEL_TEXT: Record<NativeLabel, string> = { sponsored: 'Sponsored', ad: 'Ad' };

export const INSTREAM_POSITION_LABELS: Record<InstreamPosition, string> = {
  pre_roll: 'Before the video (pre-roll)',
  mid_roll: 'During the video (mid-roll)',
};

/**
 * What kind of unit it is, in words, for unit lists (plan 14 V21): "Banner 300×250",
 * "Native · In the feed · 1 ad", "Video in the player (in-stream) · pre-roll".
 */
export function unitTypeText(
  unit: Pick<AdUnitInfo, 'format' | 'sizes' | 'native' | 'video'> &
    Partial<Pick<AdUnitInfo, 'interstitial'>>,
  kind: SiteInfo['kind'] = 'web',
): string {
  const type = unitTypeOf(unit.format, unit.video?.placement, unit.interstitial);
  // App interstitials (plan 15 U3, U7): full screen, image or video, at most one every N seconds.
  if (type === 'interstitial')
    return `${UNIT_TYPE_LABELS.interstitial} · ${unit.format === 'video' ? 'video' : 'image'} · at most 1 every ${String(unit.interstitial?.minIntervalSeconds ?? 60)} s`;
  if (type === 'banner')
    return `Banner ${unit.sizes.map((size) => size.replace('x', '×')).join(', ')}`;
  if (type === 'native') {
    if (!unit.native) return UNIT_TYPE_LABELS.native;
    const count = unit.native.count;
    // Apps draw native ads in their own views: there is no layout to name (plan 15 U5).
    if (kind === 'app') return `Native · ${count.toString()} ad${count === 1 ? '' : 's'}`;
    return `Native · ${NATIVE_LAYOUT_LABELS[unit.native.layout].label} · ${count.toString()} ad${count === 1 ? '' : 's'}`;
  }
  if (type === 'video_instream')
    return unit.video?.position === 'mid_roll'
      ? `${UNIT_TYPE_LABELS.video_instream} · mid-roll`
      : `${UNIT_TYPE_LABELS.video_instream} · pre-roll`;
  if (type === 'video_outstream')
    return kind === 'app' ? 'Video in the app' : UNIT_TYPE_LABELS.video_outstream;
  return unit.format;
}

/** Ownership methods: apps use only app-ads.txt, websites the others (`WEB_VERIFICATION_METHODS`). */
export const METHOD_LABELS = {
  meta_tag: 'Meta tag',
  app_ads_txt: 'app-ads.txt',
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
