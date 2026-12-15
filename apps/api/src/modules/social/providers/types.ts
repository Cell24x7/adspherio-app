/**
 * The channel provider interface (M15, plan 17 S3). One implementation per channel and mode:
 * `fake` (MongoDB-backed, tests, local and e2e), and `meta` / `google` for the real APIs
 * (Batch 2). The rest of the social module only ever talks to this interface, so tests never call
 * Meta or Google.
 *
 * Money crosses the interface in micros of INR (Google reports `cost_micros`; Meta's rupee
 * amounts are converted by its adapter). Dates are IST `YYYY-MM-DD` keys: child accounts are
 * created in Asia/Kolkata, so the channel's day is ours.
 */
import type {
  AudienceGender,
  ChannelReviewStatus,
  GoogleCampaignType,
  KeywordMatchType,
  MetaCallToAction,
  MetaObjective,
  SocialChannel,
  SocialPlacementChannel,
} from '@adspherio/shared';

import type { CodedGeoRule, GoogleCriterion, MetaTargetingSpec, TargetResolver } from '../mapping';

/** Why a channel call failed. Only `rate_limited` and `unavailable` are retried (S13). */
export type ChannelErrorCode =
  | 'rate_limited'
  | 'unavailable'
  | 'auth'
  | 'invalid'
  | 'not_found'
  | 'not_configured'
  | 'not_connected';

export class ChannelError extends Error {
  constructor(
    readonly code: ChannelErrorCode,
    message: string,
    /** For `rate_limited`: how long the channel asked us to wait. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ChannelError';
  }

  get retryable(): boolean {
    return this.code === 'rate_limited' || this.code === 'unavailable';
  }
}

/** Tokens from the OAuth exchange or a refresh. Kept encrypted; never logged. */
export interface TokenSet {
  accessToken: string;
  /** Google only: the long-lived refresh token. */
  refreshToken?: string;
  expiresAt?: Date;
  scopes: string[];
}

/** What every call gets: the decrypted token and Adspherio's manager account. */
export interface CallContext {
  accessToken: string;
  managerAccountId: string;
  /** Rate-limit use the channel reported with the answer, 0–100 (Meta usage headers). */
  reportUsage: (percent: number) => void;
}

export interface ChildAccountInput {
  /** The advertiser's business name. */
  name: string;
  currency: 'INR';
  timeZone: 'Asia/Kolkata';
  /** Our advertiser id, stored on the channel for support look-ups. */
  reference: string;
}

export interface CreativeInput {
  kind: 'image' | 'video';
  /** Public URL of the file in our storage; the channel downloads it. */
  url: string;
  name: string;
}

export type DesiredStatus = 'active' | 'paused';

/** Everything the channel needs to create a campaign with its ad set and ads. */
export interface ChannelCampaignSpec {
  name: string;
  status: DesiredStatus;
  dailyBudgetMicros: number;
  startAt: Date | null;
  endAt: Date | null;
  /** Uploaded creatives (`uploadCreative` ids) and where each ad leads. */
  creatives: { externalId: string; landingUrl: string; name: string }[];
  meta?: {
    objective: MetaObjective;
    targeting: MetaTargetingSpec;
    primaryText: string;
    headline: string;
    callToAction: MetaCallToAction;
  };
  google?: {
    campaignType: GoogleCampaignType;
    criteria: GoogleCriterion[];
    keywords: { text: string; matchType: KeywordMatchType }[];
    headlines: string[];
    descriptions: string[];
    finalUrl: string | null;
    genders: AudienceGender[];
  };
}

export interface ChannelCampaignIds {
  campaignId: string;
  /** Meta ad set / Google ad group. */
  adSetId: string;
  adIds: string[];
}

/** A change pushed to a running campaign (S8). Left out = unchanged. */
export interface ChannelCampaignPatch {
  name?: string;
  dailyBudgetMicros?: number;
  endAt?: Date | null;
  meta?: ChannelCampaignSpec['meta'];
  google?: ChannelCampaignSpec['google'];
}

/** The campaign as the channel sees it (pulled every 15 minutes, S8). */
export interface ChannelCampaignState {
  campaignId: string;
  status: 'active' | 'paused' | 'removed';
  review: { status: ChannelReviewStatus; reason: string | null };
  dailyBudgetMicros: number;
  endAt: Date | null;
}

/** One day of one campaign on one placement channel. Cumulative for the day. */
export interface ChannelInsightRow {
  campaignId: string;
  date: string;
  placement: SocialPlacementChannel;
  impressions: number;
  clicks: number;
  spendMicros: number;
  conversions: number;
}

export interface ChannelProvider {
  readonly channel: SocialChannel;
  readonly mode: 'fake' | 'live';
  /** Refresh a token this long before it expires (the token job runs hourly). */
  readonly refreshWindowMs: number;

  /** The consent page the admin is sent to (S4). */
  authorizeUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<TokenSet & { managerAccount: { id: string; name: string } }>;
  refreshToken(tokens: TokenSet): Promise<TokenSet>;

  createChildAccount(ctx: CallContext, input: ChildAccountInput): Promise<{ externalId: string }>;
  uploadCreative(
    ctx: CallContext,
    accountId: string,
    input: CreativeInput,
  ): Promise<{ externalId: string }>;
  createCampaign(
    ctx: CallContext,
    accountId: string,
    spec: ChannelCampaignSpec,
  ): Promise<ChannelCampaignIds>;
  updateCampaign(
    ctx: CallContext,
    accountId: string,
    ids: ChannelCampaignIds,
    patch: ChannelCampaignPatch,
  ): Promise<void>;
  setStatus(
    ctx: CallContext,
    accountId: string,
    ids: ChannelCampaignIds,
    status: DesiredStatus,
  ): Promise<void>;
  /** Stop for good (Meta: archived; Google: removed). */
  stopCampaign(ctx: CallContext, accountId: string, ids: ChannelCampaignIds): Promise<void>;
  readCampaigns(
    ctx: CallContext,
    accountId: string,
    campaignIds: string[],
  ): Promise<ChannelCampaignState[]>;
  /** Day totals per campaign and placement channel. */
  readInsights(
    ctx: CallContext,
    accountId: string,
    input: { campaignIds: string[]; date: string },
  ): Promise<ChannelInsightRow[]>;
  /** The account's whole spend of a day, as the channel bills it (reconciliation, S10). */
  readAccountSpend(ctx: CallContext, accountId: string, date: string): Promise<number>;
  /**
   * Live adapters only: looks up the channel's keys for our location codes and languages (Meta
   * region/city/zip keys and locale ids; Google geo target and language constants), so the
   * mapping can use them. Places the channel does not know resolve to null (listed as
   * unmapped). The fake has none: it stores our own codes.
   */
  resolveTargets?(ctx: CallContext, accountId: string, input: TargetQuery): Promise<TargetResolver>;
}

/** What `resolveTargets` looks up: the campaign's coded location rules and its languages. */
export interface TargetQuery {
  locations: CodedGeoRule[];
  languages: string[];
}
