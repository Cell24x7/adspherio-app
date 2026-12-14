/**
 * Publisher apps in the web app (M13, plan 15 P1–P15, U1–U8, R20): query keys, labels and the
 * small rules the app screens share.
 */
import {
  APP_BANNER_SIZES,
  APP_PLATFORM_LABELS,
  TEST_APP_ID,
  TEST_UNIT_IDS,
  getAdSize,
  type AdUnitInfo,
  type AppInfo,
  type AppPlatform,
  type AppSdkVersions,
  type AppStoreStatus,
  type InventoryChannel,
  type SiteInfo,
  type TestUnitKind,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';
import { usePublicConfig } from '@/lib/publicConfig';

/** Query keys of the publisher app pages. Units use `siteKeys.units` (apps are sites). */
export const appKeys = {
  all: ['publisher', 'apps'] as const,
  one: (id: string) => ['publisher', 'apps', id] as const,
  sdkVersions: (id: string) => ['publisher', 'apps', id, 'sdk-versions'] as const,
};

export const platformLabel = (platform: AppPlatform) => APP_PLATFORM_LABELS[platform];

/** "Name (Android)": how apps are named in lists and reports (plan 15 R19). */
export const appName = (site: Pick<SiteInfo, 'name' | 'app'>) =>
  site.app ? `${site.name} (${platformLabel(site.app.platform)})` : site.name;

/** The publisher's apps. Fetched only when asked (the menu and the report filter). */
export function useOwnApps(enabled = true) {
  return useQuery({
    queryKey: appKeys.all,
    queryFn: () => apiRequest<AppInfo[]>('/publisher/apps'),
    enabled,
    staleTime: 60_000,
    meta: { silent: true },
  });
}

/**
 * "Apps" shows in the publisher menu while apps are switched on (plan 15 P15), or when the
 * publisher already has apps (they stay and can be edited when the switch is off).
 */
export function useAppsVisible(enabled = true): boolean {
  const { appsEnabled } = usePublicConfig();
  const apps = useOwnApps(enabled && !appsEnabled);
  return appsEnabled || (apps.data?.length ?? 0) > 0;
}

/**
 * A store genre in words: Google Play ids like `GAME_TRIVIA` become "Game trivia"; App Store
 * genres ("Food & Drink") are already words.
 */
export function genreLabel(genre: string | null | undefined): string | null {
  if (!genre) return null;
  if (!/^[A-Z_]+$/.test(genre)) return genre;
  const words = genre.toLowerCase().replace(/_/g, ' ');
  return `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

/** Store status (P2, P9, P13), as text: the badge colour is never the only signal. */
export const STORE_STATUS: Record<
  AppStoreStatus,
  { tone: 'success' | 'error' | 'warning'; label: string }
> = {
  live: { tone: 'success', label: 'Live in the store' },
  not_found: { tone: 'error', label: 'Not found in the store' },
  unknown: { tone: 'warning', label: 'Store page not read' },
};

/** app-ads.txt status (P7). */
export const APP_ADS_TXT_STATUS = {
  unknown: { tone: 'outline', label: 'Not checked yet' },
  found: { tone: 'success', label: 'Line found' },
  missing: { tone: 'warning', label: 'Line missing' },
  error: { tone: 'error', label: 'Could not read app-ads.txt' },
} as const;

/** SDK version warnings (R20). */
export const SDK_WARNING = {
  none: { tone: 'success', label: 'Up to date' },
  update: { tone: 'warning', label: 'Update available' },
  unsupported: { tone: 'error', label: 'Too old: update now' },
} as const satisfies Record<AppSdkVersions['versions'][number]['warning'], unknown>;

/** The worst warning among the versions seen, or `none`. */
export function worstSdkWarning(data: AppSdkVersions | undefined): keyof typeof SDK_WARNING {
  const warnings = new Set(data?.versions.map((row) => row.warning));
  if (warnings.has('unsupported')) return 'unsupported';
  if (warnings.has('update')) return 'update';
  return 'none';
}

/** App banner sizes for the unit dialog (U2): 728×90 is for tablets. */
export const APP_SIZE_OPTIONS = APP_BANNER_SIZES.map((key) => {
  const size = getAdSize(key)!;
  return {
    value: key,
    label: `${size.width.toString()}×${size.height.toString()} ${size.name}${key === '728x90' ? ' (tablets)' : ''}`,
  };
});

/** "Where in the app": only used to group reports. Apps have no sidebar. */
export const APP_PLACEMENT_LABELS: Partial<Record<AdUnitInfo['placement'], string>> = {
  header: 'Top of the screen',
  in_content: 'Inside the content',
  footer: 'Bottom of the screen',
  other: 'Other',
};

/** The public test unit id that matches a unit (R11), for the code dialog. */
export function testUnitKindOf(unit: Pick<AdUnitInfo, 'format' | 'interstitial'>): TestUnitKind {
  if (unit.interstitial) return 'interstitial';
  if (unit.format === 'native') return 'native';
  if (unit.format === 'video') return 'video';
  return 'banner';
}

export const testIdsOf = (unit: Pick<AdUnitInfo, 'format' | 'interstitial'>) => ({
  appId: TEST_APP_ID,
  unitId: TEST_UNIT_IDS[testUnitKindOf(unit)],
});

/** Websites, apps or both (plan 15 R18), as radio choices. */
export type ChannelChoice = 'web' | 'app' | 'both';

export const CHANNEL_CHOICES: { value: ChannelChoice; label: string; description: string }[] = [
  { value: 'web', label: 'Websites', description: 'Ad spaces on publishers’ websites.' },
  { value: 'app', label: 'Apps', description: 'Ad spaces in Android and iOS apps.' },
  { value: 'both', label: 'Both', description: 'Websites and apps: the widest reach.' },
];

export function channelChoiceOf(channels: readonly InventoryChannel[]): ChannelChoice {
  const web = channels.includes('web');
  const app = channels.includes('app');
  if (web && app) return 'both';
  return app ? 'app' : 'web';
}

export function channelsOf(choice: ChannelChoice): InventoryChannel[] {
  if (choice === 'both') return ['web', 'app'];
  return [choice];
}

export function describeChannels(channels: readonly InventoryChannel[]): string {
  const choice = channelChoiceOf(channels);
  if (choice === 'both') return 'Websites and apps';
  return choice === 'app' ? 'Apps only' : 'Websites only';
}

/** Children's apps are not accepted (plan 15 P8): the same words wherever it is refused. */
export const CHILDREN_REFUSED =
  'We cannot accept apps made for children yet. Under India’s data protection law (DPDP Act), anyone under 18 is a child, and ads aimed at children are not allowed.';
