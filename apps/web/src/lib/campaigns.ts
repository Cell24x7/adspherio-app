import {
  AD_SIZES,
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
  type PricingModel,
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

export const AD_SIZE_OPTIONS = AD_SIZES.map((size) => ({
  value: size.key,
  label: `${size.width}×${size.height} ${size.name}`,
}));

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
