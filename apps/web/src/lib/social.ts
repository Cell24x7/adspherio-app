/**
 * Instagram, Facebook and Google ads in the web app (M15, plan 17 Batch 3): query keys, the
 * switch status, labels, the service fee split and the channels' image size rules. Everything
 * social is hidden unless the API says social ads are on (S2: the advertiser routes answer 404
 * while either switch is off).
 */
import {
  AD_SIZES,
  CHANNEL_LABELS,
  SOCIAL_CHANNEL_LABELS,
  channelBudgetPaise,
  type AudienceGender,
  type CampaignInfo,
  type ChannelCampaignStatus,
  type ChannelReviewStatus,
  type ChannelStats,
  type GoogleCampaignType,
  type KeywordMatchType,
  type MetaCallToAction,
  type MetaObjective,
  type MetaPlacement,
  type Role,
  type SocialChannel,
  type SocialConnectionInfo,
  type SocialConnectionStatus,
  type SocialStatus,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';

export const socialKeys = {
  status: ['advertiser', 'social', 'status'] as const,
  stats: (range: { from: string; to: string }) => ['advertiser', 'social', 'stats', range] as const,
  admin: ['admin', 'social'] as const,
  adminStatus: ['admin', 'social', 'status'] as const,
  connections: ['admin', 'social', 'connections'] as const,
  adminStats: (range: { from: string; to: string }) => ['admin', 'social', 'stats', range] as const,
};

/**
 * The advertiser's view of the switches. The route answers 404 while social ads are off; that
 * error is expected, so it is silent and never retried (4xx).
 */
export function useSocialStatus(enabled = true) {
  return useQuery({
    queryKey: socialKeys.status,
    queryFn: () => apiRequest<SocialStatus>('/advertiser/social/status'),
    staleTime: 60_000,
    meta: { silent: true },
    enabled,
  });
}

/** The admin's view of the switches (always answers, also while off). */
export function useAdminSocialStatus(enabled = true) {
  return useQuery({
    queryKey: socialKeys.adminStatus,
    queryFn: () => apiRequest<SocialStatus>('/admin/social/status'),
    staleTime: 30_000,
    enabled,
  });
}

/** Both switches on: social campaigns, reports and cards may show. */
export const socialActive = (status: SocialStatus | undefined): boolean => status?.active === true;

/** Social ads are on and at least one channel is connected: advertisers can make campaigns. */
export const socialAvailable = (status: SocialStatus | undefined): boolean =>
  socialActive(status) && (status?.channels ?? []).some((channel) => channel.connected);

export const channelConnected = (status: SocialStatus | undefined, channel: SocialChannel) =>
  (status?.channels ?? []).some((item) => item.channel === channel && item.connected);

/**
 * Whether the reports and dashboards of this role show the social channels: advertisers from
 * their status (404 = off), admins from the admin status. Publishers never.
 */
export function useSocialReportsOn(role: Role): boolean {
  const advertiser = useSocialStatus(role === 'advertiser');
  const admin = useAdminSocialStatus(role === 'admin');
  if (role === 'advertiser') return socialActive(advertiser.data);
  if (role === 'admin') return socialActive(admin.data);
  return false;
}

/** "All channels" for a date range: each channel and the total (S11). */
export function useChannelStats(role: Role, range: { from: string; to: string }, enabled = true) {
  const admin = role === 'admin';
  return useQuery({
    queryKey: admin ? socialKeys.adminStats(range) : socialKeys.stats(range),
    queryFn: () =>
      apiRequest<ChannelStats>(admin ? '/admin/social/stats' : '/advertiser/social/stats', {
        query: range,
      }),
    enabled: enabled && role !== 'publisher',
    meta: { silent: true },
  });
}

// ---------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------

export const socialChannelLabel = (channel: SocialChannel): string =>
  SOCIAL_CHANNEL_LABELS[channel];

/** The channel choice at the start of the wizard. */
export const CAMPAIGN_CHANNEL_CHOICES = [
  {
    value: 'adspherio',
    label: 'Adspherio network',
    description: 'Websites and apps that show Adspherio ads. You set the bid.',
  },
  {
    value: 'meta',
    label: 'Instagram and Facebook',
    description: 'Feed, stories and reels. Meta’s auction sets the price.',
  },
  {
    value: 'google',
    label: 'Google',
    description: 'Search results or websites in Google’s network. Google’s auction sets the price.',
  },
] as const;
export type CampaignChannelChoice = (typeof CAMPAIGN_CHANNEL_CHOICES)[number]['value'];

export const META_OBJECTIVE_LABELS: Record<MetaObjective, { label: string; description: string }> =
  {
    traffic: { label: 'Visits', description: 'More people open your website' },
    awareness: { label: 'Awareness', description: 'As many people as possible see the ad' },
    leads: { label: 'Leads', description: 'People leave their contact details' },
  };

export const META_PLACEMENT_LABELS: Record<MetaPlacement, string> = {
  instagram_feed: 'Instagram feed',
  instagram_stories: 'Instagram stories',
  instagram_reels: 'Instagram reels',
  facebook_feed: 'Facebook feed',
};
export const META_PLACEMENTS = Object.keys(META_PLACEMENT_LABELS) as MetaPlacement[];

export const META_CTA_LABELS: Record<MetaCallToAction, string> = {
  learn_more: 'Learn more',
  shop_now: 'Shop now',
  sign_up: 'Sign up',
  contact_us: 'Contact us',
  book_now: 'Book now',
  download: 'Download',
};

export const GOOGLE_TYPE_LABELS: Record<
  GoogleCampaignType,
  { label: string; description: string }
> = {
  search: {
    label: 'Search',
    description: 'Text ads on Google when people search for your keywords',
  },
  display: {
    label: 'Display',
    description: 'Image ads on websites and apps in Google’s network',
  },
  video: { label: 'Video (YouTube)', description: 'Video ads on YouTube' },
};

export const MATCH_TYPE_LABELS: Record<KeywordMatchType, { label: string; description: string }> = {
  broad: { label: 'Broad', description: 'Searches related to the keyword' },
  phrase: { label: 'Phrase', description: 'Searches that include the meaning of the keyword' },
  exact: { label: 'Exact', description: 'Searches with the same meaning as the keyword' },
};

/** The gender choice: one radio for the "empty = everyone" list. */
export type GenderChoice = 'all' | AudienceGender;
export const GENDER_CHOICES: { value: GenderChoice; label: string }[] = [
  { value: 'all', label: 'Everyone' },
  { value: 'female', label: 'Women' },
  { value: 'male', label: 'Men' },
];
export const genderChoiceOf = (genders: readonly AudienceGender[]): GenderChoice =>
  genders.length === 1 ? genders[0]! : 'all';
export const gendersOf = (choice: GenderChoice): AudienceGender[] =>
  choice === 'all' ? [] : [choice];
export const describeGenders = (genders: readonly AudienceGender[]): string =>
  GENDER_CHOICES.find((choice) => choice.value === genderChoiceOf(genders))?.label ?? 'Everyone';

export const CHANNEL_STATUS_LABELS: Record<ChannelCampaignStatus, string> = {
  not_launched: 'Not sent yet',
  active: 'Running',
  paused: 'Paused',
  removed: 'Removed',
};

export const REVIEW_STATUS_LABELS: Record<ChannelReviewStatus, string> = {
  not_submitted: 'Not sent yet',
  pending: 'In review',
  approved: 'Approved',
  rejected: 'Not approved',
};

export const REVIEW_STATUS_TONES: Record<
  ChannelReviewStatus,
  'outline' | 'info' | 'success' | 'error'
> = {
  not_submitted: 'outline',
  pending: 'info',
  approved: 'success',
  rejected: 'error',
};

export const CONNECTION_STATUS_LABELS: Record<
  SocialConnectionStatus,
  { label: string; tone: 'outline' | 'success' | 'warning' | 'error' }
> = {
  not_connected: { label: 'Not connected', tone: 'outline' },
  connected: { label: 'Connected', tone: 'success' },
  expired: { label: 'Expired', tone: 'error' },
  error: { label: 'Needs attention', tone: 'warning' },
};

/** Status history reasons written by the social jobs (S8, S9). */
export const SOCIAL_HISTORY_REASONS: Record<string, string> = {
  channel_paused: 'Paused on the channel',
  channel_resumed: 'Resumed on the channel',
  channel_removed: 'Removed on the channel',
  wallet_low: 'Wallet too low for the daily budget',
  wallet_topped_up: 'Wallet topped up',
  text_changed: 'Ad text changed',
  text_rejected: 'Ad text not approved',
};

/**
 * A note when the channel itself changed the campaign's status (S8: the channel's state wins):
 * the latest status change, if it came from the channel.
 */
export function channelChangeNote(
  campaign: Pick<CampaignInfo, 'social'> & { statusHistory: { reason?: string | null }[] },
): string | null {
  const social = campaign.social;
  if (!social) return null;
  const reason = campaign.statusHistory.at(-1)?.reason;
  const name = socialChannelLabel(social.channel);
  if (reason === 'channel_paused')
    return `The campaign was paused in ${name}. The channel’s state wins, so it is paused here too. Resume it here to run it again.`;
  if (reason === 'channel_resumed')
    return `The campaign was resumed in ${name}. The channel’s state wins, so it runs here too.`;
  if (reason === 'channel_removed')
    return `The campaign was removed in ${name}, so it has stopped here too. Duplicate it to run it again.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------

/** "15%" from basis points. */
export const feePercentText = (bps: number) =>
  `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

/**
 * The split of an amount between the channel and Adspherio's service fee (S9), in whole paise:
 * the channel may spend floor(amount × 10,000 / (10,000 + fee)); the rest is the fee.
 */
export function feeSplit(amountPaise: number, feeBps: number) {
  const channelPaise = channelBudgetPaise(amountPaise, feeBps);
  return { channelPaise, feePaise: amountPaise - channelPaise };
}

// ---------------------------------------------------------------------------------------------
// Report rows
// ---------------------------------------------------------------------------------------------

/** Names of the channel rows: Adspherio plus the social placements (S11). */
export const ALL_CHANNEL_LABELS: Record<string, string> = {
  adspherio: 'Adspherio',
  ...CHANNEL_LABELS,
};

// ---------------------------------------------------------------------------------------------
// Creatives (S7)
// ---------------------------------------------------------------------------------------------

/**
 * Banner sizes each channel can use. Instagram and Facebook crop to between 9:16 and 1.91:1, so
 * thin strips are left out; Google display takes the standard website sizes.
 */
const metaFits = (width: number, height: number) => width / height >= 0.5 && width / height <= 1.91;
export function socialSizeKeys(channel: SocialChannel): string[] {
  return AD_SIZES.filter((size) =>
    channel === 'meta'
      ? metaFits(size.width, size.height)
      : !('appOnly' in size && size.appOnly === true),
  ).map((size) => size.key);
}

export const SOCIAL_SIZE_HINTS: Record<SocialChannel, string> = {
  meta: 'Instagram and Facebook use your largest image, so add a large square or tall one (768×1024 works best for the feed, 320×480 for stories and reels). Thin strips do not fit.',
  google:
    'Google shows each image in its own size on websites in its network. More sizes fit more spaces.',
};

/** True when a connection's token runs out within 7 days. */
export function expiresSoon(connection: SocialConnectionInfo, now = Date.now()): boolean {
  if (!connection.tokenExpiresAt) return false;
  return Date.parse(connection.tokenExpiresAt) - now < 7 * 86_400_000;
}

/** Leaves the app for the channel's sign-in page (an object, so tests can replace it). */
export const redirectTo = {
  go(url: string): void {
    window.location.assign(url);
  },
};

/** Wallet lines of the social channels (S9): the channel's spend and the service fee on it. */
export const SOCIAL_LEDGER_TYPES: readonly string[] = ['channel_spend_debit', 'service_fee_debit'];

/** "15" or "12.5" (per cent, up to 2 decimals) → basis points; null when not a share. */
export function bpsFromPercentText(text: string): number | null {
  const value = text.trim().replace(/%$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return bps <= 10_000 ? bps : null;
}
