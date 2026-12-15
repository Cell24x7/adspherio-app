import { z } from 'zod';

/**
 * Instagram, Facebook and Google ads (M15, plan 17). Adspherio runs them through its own Meta
 * Business Manager and Google Ads manager accounts (S1); `meta` covers Instagram and Facebook.
 */
export const SocialChannel = {
  Meta: 'meta',
  Google: 'google',
} as const;
export type SocialChannel = (typeof SocialChannel)[keyof typeof SocialChannel];
export const SocialChannelSchema = z.enum(SocialChannel);
export const SOCIAL_CHANNELS: readonly SocialChannel[] = [SocialChannel.Meta, SocialChannel.Google];

/** Where a campaign runs (S6): Adspherio's own ad server (the default), Meta or Google. */
export const CampaignChannel = {
  Adspherio: 'adspherio',
  Meta: 'meta',
  Google: 'google',
} as const;
export type CampaignChannel = (typeof CampaignChannel)[keyof typeof CampaignChannel];
export const CampaignChannelSchema = z.enum(CampaignChannel);

export const isSocialChannel = (value: unknown): value is SocialChannel =>
  value === SocialChannel.Meta || value === SocialChannel.Google;

/** Meta campaign objective (S6). */
export const MetaObjective = {
  Traffic: 'traffic',
  Awareness: 'awareness',
  Leads: 'leads',
} as const;
export type MetaObjective = (typeof MetaObjective)[keyof typeof MetaObjective];
export const MetaObjectiveSchema = z.enum(MetaObjective);

/** Meta placements (S6). */
export const MetaPlacement = {
  InstagramFeed: 'instagram_feed',
  InstagramStories: 'instagram_stories',
  InstagramReels: 'instagram_reels',
  FacebookFeed: 'facebook_feed',
} as const;
export type MetaPlacement = (typeof MetaPlacement)[keyof typeof MetaPlacement];
export const MetaPlacementSchema = z.enum(MetaPlacement);

/** Call to action button of a Meta ad. */
export const MetaCallToAction = {
  LearnMore: 'learn_more',
  ShopNow: 'shop_now',
  SignUp: 'sign_up',
  ContactUs: 'contact_us',
  BookNow: 'book_now',
  Download: 'download',
} as const;
export type MetaCallToAction = (typeof MetaCallToAction)[keyof typeof MetaCallToAction];
export const MetaCallToActionSchema = z.enum(MetaCallToAction);

/** Google Ads campaign type (S6): search (keywords, text ads), display, video (YouTube). */
export const GoogleCampaignType = {
  Search: 'search',
  Display: 'display',
  Video: 'video',
} as const;
export type GoogleCampaignType = (typeof GoogleCampaignType)[keyof typeof GoogleCampaignType];
export const GoogleCampaignTypeSchema = z.enum(GoogleCampaignType);

/** Google keyword match type. */
export const KeywordMatchType = {
  Broad: 'broad',
  Phrase: 'phrase',
  Exact: 'exact',
} as const;
export type KeywordMatchType = (typeof KeywordMatchType)[keyof typeof KeywordMatchType];
export const KeywordMatchTypeSchema = z.enum(KeywordMatchType);

/** Audience gender (Meta; Google display and video). No choice = everyone. */
export const AudienceGender = {
  Male: 'male',
  Female: 'female',
} as const;
export type AudienceGender = (typeof AudienceGender)[keyof typeof AudienceGender];
export const AudienceGenderSchema = z.enum(AudienceGender);

/**
 * Where a social impression happened, for reports (S11): Meta splits into Instagram and Facebook
 * by placement; Google is one. These are the new values of the report's `channel` grouping.
 */
export const SocialPlacementChannel = {
  Instagram: 'instagram',
  Facebook: 'facebook',
  Google: 'google',
} as const;
export type SocialPlacementChannel =
  (typeof SocialPlacementChannel)[keyof typeof SocialPlacementChannel];
export const SocialPlacementChannelSchema = z.enum(SocialPlacementChannel);

/** The campaign's own state on the channel (S8). `not_launched` = not created there yet. */
export const ChannelCampaignStatus = {
  NotLaunched: 'not_launched',
  Active: 'active',
  Paused: 'paused',
  Removed: 'removed',
} as const;
export type ChannelCampaignStatus =
  (typeof ChannelCampaignStatus)[keyof typeof ChannelCampaignStatus];
export const ChannelCampaignStatusSchema = z.enum(ChannelCampaignStatus);

/** The channel's own ad review (S7); our own review happens first. */
export const ChannelReviewStatus = {
  NotSubmitted: 'not_submitted',
  Pending: 'pending',
  Approved: 'approved',
  Rejected: 'rejected',
} as const;
export type ChannelReviewStatus = (typeof ChannelReviewStatus)[keyof typeof ChannelReviewStatus];
export const ChannelReviewStatusSchema = z.enum(ChannelReviewStatus);

/** Adspherio's manager account connection per channel (S4). */
export const SocialConnectionStatus = {
  NotConnected: 'not_connected',
  Connected: 'connected',
  /** The token expired and could not be refreshed: an admin must connect again. */
  Expired: 'expired',
  /** The last refresh or call failed with an auth error. */
  Error: 'error',
} as const;
export type SocialConnectionStatus =
  (typeof SocialConnectionStatus)[keyof typeof SocialConnectionStatus];
export const SocialConnectionStatusSchema = z.enum(SocialConnectionStatus);

/** An advertiser's child ad account under Adspherio's manager account (S5). */
export const SocialAccountStatus = {
  Active: 'active',
  Disabled: 'disabled',
} as const;
export type SocialAccountStatus = (typeof SocialAccountStatus)[keyof typeof SocialAccountStatus];
export const SocialAccountStatusSchema = z.enum(SocialAccountStatus);
