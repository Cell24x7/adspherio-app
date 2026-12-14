import {
  AD_SIZES,
  getAdSize,
  type AdSize,
  DEVICE_LABELS,
  OS_LABELS,
  TARGETING_LANGUAGES,
  formatINR,
  paise,
  type AdFormat,
  type AdInfo,
  type CampaignDetail,
  type CampaignInfo,
  type CampaignLimits,
  type GeoRule,
  type InventoryChannel,
  type PricingModel,
  type VideoPlacement,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';

/** Query keys of the campaign pages. */
export const campaignKeys = {
  all: ['advertiser', 'campaigns'] as const,
  list: (query: object) => ['advertiser', 'campaigns', 'list', query] as const,
  one: (id: string) => ['advertiser', 'campaigns', id] as const,
  ads: (id: string, archived = false) => ['advertiser', 'campaigns', id, 'ads', archived] as const,
  delivery: (id: string) => ['advertiser', 'campaigns', id, 'delivery'] as const,
  limits: ['advertiser', 'campaign-limits'] as const,
};

export const adminCampaignKeys = {
  all: ['admin', 'campaigns'] as const,
  ads: ['admin', 'ads'] as const,
  queueCount: ['admin', 'ads', 'queue-count'] as const,
};

export function useCampaignLimits() {
  return useQuery({
    queryKey: campaignKeys.limits,
    queryFn: () => apiRequest<CampaignLimits>('/advertiser/campaigns/limits'),
    staleTime: 5 * 60_000,
  });
}

export function useCampaign(id: string | undefined) {
  return useQuery({
    queryKey: campaignKeys.one(id ?? ''),
    queryFn: () => apiRequest<CampaignDetail>(`/advertiser/campaigns/${id ?? ''}`),
    enabled: Boolean(id),
  });
}

export function useCampaignAds(id: string | undefined, archived = false) {
  return useQuery({
    queryKey: campaignKeys.ads(id ?? '', archived),
    queryFn: () =>
      apiRequest<AdInfo[]>(`/advertiser/campaigns/${id ?? ''}/ads`, {
        query: { archived: archived ? 'true' : undefined },
      }),
    enabled: Boolean(id),
    // Poll while a video is being checked.
    refetchInterval: (query) =>
      query.state.data?.some(
        (ad) =>
          ad.video?.processing === 'pending' || ad.pendingChange?.video?.processing === 'pending',
      )
        ? 3_000
        : false,
  });
}

export const FORMAT_LABELS: Record<AdFormat, string> = {
  banner: 'Banner',
  video: 'Video',
  native: 'Native',
};

export const PRICING_LABELS: Record<PricingModel, { short: string; long: string; unit: string }> = {
  cpm: { short: 'CPM', long: 'Per 1,000 viewable impressions', unit: 'per 1,000 impressions' },
  cpc: { short: 'CPC', long: 'Per click', unit: 'per click' },
  cpv: { short: 'CPV', long: 'Per video view', unit: 'per view' },
};

export const PRICING_BY_FORMAT: Record<AdFormat, PricingModel[]> = {
  banner: ['cpm', 'cpc'],
  video: ['cpm', 'cpv'],
  native: ['cpm', 'cpc'],
};

export function floorFor(
  limits: CampaignLimits | undefined,
  format: AdFormat,
  pricing: PricingModel,
): number {
  if (!limits) return 1;
  if (pricing === 'cpv') return limits.floors.cpvPaise;
  if (format === 'native') {
    return pricing === 'cpc' ? limits.floors.nativeCpcPaise : limits.floors.nativeCpmPaise;
  }
  if (pricing === 'cpc') return limits.floors.bannerCpcPaise;
  return format === 'video' ? limits.floors.videoCpmPaise : limits.floors.bannerCpmPaise;
}

/** One line under each format in the format choice. */
export const FORMAT_DESCRIPTIONS: Record<AdFormat, string> = {
  banner: 'Images in standard sizes on publisher pages',
  video: 'A short video in the page or in the publisher’s video player',
  native: 'Headline, text, image and logo in the look of the publisher’s page',
};

/**
 * Formats a campaign can choose. Native is left out while it is switched off (plan 14 S7), unless
 * the campaign already is native (it can still be edited).
 */
export function offeredFormats(
  limits: CampaignLimits | undefined,
  current?: AdFormat,
): readonly AdFormat[] {
  if (limits?.nativeAdsEnabled === false && current !== 'native') return ['banner', 'video'];
  return ['banner', 'video', 'native'];
}

/** Where a video campaign plays (plan 14 V2): one radio choice for the one-or-both list. */
export type VideoPlacementChoice = 'outstream' | 'instream' | 'both';

export const VIDEO_PLACEMENT_CHOICES: {
  value: VideoPlacementChoice;
  label: string;
  description: string;
}[] = [
  {
    value: 'both',
    label: 'Both',
    description: 'In pages and in video players. Reaches the most people.',
  },
  {
    value: 'outstream',
    label: 'In pages',
    description: 'Plays in an ad space on the page (outstream).',
  },
  {
    value: 'instream',
    label: 'Before or during videos',
    description: 'Plays in the publisher’s own video player (in-stream).',
  },
];

export function videoPlacementChoice(list: readonly VideoPlacement[]): VideoPlacementChoice {
  if (list.includes('outstream') && list.includes('instream')) return 'both';
  return list.includes('instream') ? 'instream' : 'outstream';
}

export function videoPlacementsOf(choice: VideoPlacementChoice): VideoPlacement[] {
  return choice === 'both' ? ['outstream', 'instream'] : [choice];
}

/** "In pages and before or during videos". */
export function describeVideoPlacements(list: readonly VideoPlacement[]): string {
  const choice = videoPlacementChoice(list);
  if (choice === 'both') return 'In pages and before or during videos';
  return choice === 'instream' ? 'Before or during videos (in-stream)' : 'In pages (outstream)';
}

export const rupees = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : formatINR(paise(value));

export function bidText(campaign: Pick<CampaignInfo, 'bidPaise' | 'pricingModel'>): string {
  return campaign.bidPaise === null
    ? '—'
    : `${rupees(campaign.bidPaise)} ${PRICING_LABELS[campaign.pricingModel].unit}`;
}

export const PLACEMENT_TYPE_LABELS = {
  all: 'All approved websites',
  categories: 'Websites in chosen categories',
  sites: 'Chosen websites',
} as const;

/** The placement type in words for the campaign's channels (plan 15 R18). */
export function placementTypeLabel(
  type: keyof typeof PLACEMENT_TYPE_LABELS,
  channels: readonly InventoryChannel[],
): string {
  const web = channels.includes('web');
  const app = channels.includes('app');
  const what = app ? (web ? 'websites and apps' : 'apps') : 'websites';
  if (type === 'all') return `All approved ${what}`;
  if (type === 'categories')
    return `${what[0]!.toUpperCase()}${what.slice(1)} in chosen categories`;
  return `Chosen ${what}`;
}

export const GEO_LEVEL_LABELS: Record<GeoRule['level'], string> = {
  country: 'Country',
  state: 'State',
  city: 'City',
  pincode: 'Pincode',
  radius: 'Radius',
};

export const DEVICE_OPTIONS = (['mobile', 'tablet', 'desktop'] as const).map((value) => ({
  value,
  label: DEVICE_LABELS[value],
}));

export const OS_OPTIONS = (['android', 'ios', 'windows', 'macos', 'other'] as const).map(
  (value) => ({ value, label: OS_LABELS[value] }),
);

export const TARGET_LANGUAGE_OPTIONS = TARGETING_LANGUAGES.map((language) => ({
  value: language.code,
  label: language.code === 'en' ? language.name : `${language.name} (${language.nativeName})`,
}));

/** Banner sizes for ads. The interstitial sizes show only in apps (plan 15 U3), and say so. */
export const AD_SIZE_OPTIONS = AD_SIZES.map((size: AdSize) => ({
  value: size.key,
  label: `${size.width}×${size.height} ${size.name}${size.appOnly ? ' · apps only' : ''}`,
}));

/** Sizes for a video ad's backup image: website sizes only (it shows in web players). */
export const WEB_AD_SIZE_OPTIONS = AD_SIZE_OPTIONS.filter(
  (option) => !getAdSize(option.value)?.appOnly,
);

/** The app-only interstitial sizes among the chosen ones. */
export const appOnlySizes = (sizes: readonly string[]) =>
  sizes.filter((key) => getAdSize(key)?.appOnly === true);

export function geoRuleLabel(rule: GeoRule): string {
  return rule.label;
}

/** Short summary of a campaign's location rules. */
export function describeGeo(include: GeoRule[], exclude: GeoRule[]): string {
  const inc = include.length ? include.map(geoRuleLabel).join(', ') : 'Everywhere';
  return exclude.length ? `${inc}, except ${exclude.map(geoRuleLabel).join(', ')}` : inc;
}

/** Status values the advertiser can act on. */
export const canPause = (status: CampaignInfo['status']) =>
  ['scheduled', 'active', 'daily_budget_reached', 'paused_insufficient_funds'].includes(status);
export const isEnded = (status: CampaignInfo['status']) =>
  status === 'completed' || status === 'stopped';

/** `datetime-local` value in IST for an ISO instant, and back. */
export function toIstInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const shifted = new Date(new Date(iso).getTime() + 330 * 60_000);
  return shifted.toISOString().slice(0, 16);
}

export function fromIstInput(value: string): string | null {
  if (!value) return null;
  return new Date(`${value}:00+05:30`).toISOString();
}

export const REJECTION_OPTIONS = [
  { value: 'misleading', label: 'Misleading' },
  { value: 'prohibited_content', label: 'Prohibited content' },
  { value: 'broken_link', label: 'Broken link' },
  { value: 'low_quality', label: 'Low quality' },
  { value: 'wrong_category', label: 'Wrong category' },
  { value: 'other', label: 'Other' },
] as const;
