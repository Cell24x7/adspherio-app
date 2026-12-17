/**
 * The live Meta adapter (plan 17 S3, Batch 2): Facebook Login and the Graph Marketing API over
 * `fetch`, no SDK. Version pinned by `META_API_VERSION` (v27.0, released 2026-11-04).
 *
 * Verified on 2026-12-15 against developers.facebook.com:
 * - Login: docs/facebook-login/guides/advanced/manual-flow (dialog, code exchange),
 *   …/guides/access-tokens/get-long-lived (fb_exchange_token), …/facebook-login-for-business
 *   (config_id, override_default_response_type), docs/graph-api/reference/debug_token,
 *   docs/graph-api/security (appsecret_proof).
 * - Objects: marketing-api/reference/business/adaccount (child accounts),
 *   …/ad-account/timezone-ids (TZ_ASIA_KOLKATA = 71), …/ad-account/assigned_users,
 *   …/ad-campaign-group (campaigns, objective validation table), …/ad-campaign (ad sets),
 *   …/get-started/basic-ad-creation/create-an-ad-set (daily_budget in cents = minor units;
 *   INR offset 100 per …/currencies), …/ad-account/adimages (bytes: base64),
 *   …/ad-account/advideos (file_url), graph-api/reference/video (picture), …/ad-creative,
 *   …/ad-creative-link-data, …/ad-creative-video-data, …/adgroup (ads, effective_status),
 *   …/adgroup-review-feedback, …/ad-account/insights (fields, breakdowns, filtering).
 * - Targeting: marketing-api/audiences/reference/basic-targeting, …/placement-targeting,
 *   …/targeting-search (adgeolocation, adlocale).
 * - Errors and limits: graph-api/guides/error-handling, graph-api/overview/rate-limiting
 *   (X-Business-Use-Case-Usage, X-App-Usage), marketing-api/overview/rate-limiting
 *   (X-Ad-Account-Usage, codes 4/17/613/80000–80014), graph-api/results (cursor paging).
 *
 * Money: Meta takes budgets in the currency's minor unit (paise for INR) and reports `spend` as
 * a decimal string in rupees; both are converted to micros here without floats.
 */
import { createHmac } from 'node:crypto';

import {
  ChannelReviewStatus,
  GeoLevel,
  MICROS_PER_PAISE,
  MetaCallToAction,
  MetaObjective,
  SocialChannel,
  TARGETING_LANGUAGES,
  stateByCode,
  type SocialPlacementChannel,
} from '@adspherio/shared';
import { z } from 'zod';

import {
  geoRuleLookupKey,
  tableResolver,
  type CodedGeoRule,
  type MetaTargetingSpec,
} from '../mapping';
import {
  asArray,
  asString,
  channelRequest,
  decimalToMicros,
  isAllowedChannelUrl,
  isRecord,
  safeMessage,
  toCount,
  type LiveDeps,
} from './http';
import {
  ChannelError,
  type CallContext,
  type ChannelCampaignIds,
  type ChannelCampaignPatch,
  type ChannelCampaignSpec,
  type ChannelCampaignState,
  type ChannelInsightRow,
  type ChannelProvider,
  type TokenSet,
} from './types';

export interface MetaConfig {
  apiVersion: string;
  appId: string;
  appSecret: string;
  /** Adspherio's business portfolio: child ad accounts are created under it. */
  businessId: string;
  /** Adspherio's Facebook Page, the identity of every ad. */
  pageId: string;
  instagramUserId?: string;
  /** Facebook Login for Business configuration; without it the classic `scope` login runs. */
  loginConfigId?: string;
  /** Needed for the leads objective (pixel_id + custom_event_type). */
  pixelId?: string;
  /** Payment method attached to new child ad accounts. */
  fundingId?: string;
}

/** Permissions asked for in the classic login (plan 17 S4). */
export const META_SCOPES = ['ads_management', 'ads_read', 'business_management'] as const;
/** TZ_ASIA_KOLKATA (marketing-api/reference/ad-account/timezone-ids). */
export const META_TIMEZONE_KOLKATA = 71;

const DAY_MS = 86_400_000;
const MAX_PAGES = 50;

type Params = Record<string, string | number | boolean | object | undefined>;
type Json = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// Objectives (campaign "objective validation" table, marketing-api/reference/ad-campaign-group)
// ---------------------------------------------------------------------------------------------

interface ObjectivePlan {
  objective: 'OUTCOME_TRAFFIC' | 'OUTCOME_AWARENESS' | 'OUTCOME_LEADS';
  optimizationGoal: 'LANDING_PAGE_VIEWS' | 'REACH' | 'LINK_CLICKS';
  promotedObject?: Record<string, string>;
}

export function metaObjectivePlan(objective: MetaObjective, config: MetaConfig): ObjectivePlan {
  if (objective === MetaObjective.Awareness)
    return {
      objective: 'OUTCOME_AWARENESS',
      optimizationGoal: 'REACH',
      promotedObject: { page_id: config.pageId },
    };
  if (objective === MetaObjective.Leads) {
    // Website leads: OUTCOME_LEADS + LINK_CLICKS needs pixel_id + custom_event_type.
    if (!config.pixelId)
      throw new ChannelError('not_configured', 'Meta leads campaigns need META_PIXEL_ID');
    return {
      objective: 'OUTCOME_LEADS',
      optimizationGoal: 'LINK_CLICKS',
      promotedObject: { pixel_id: config.pixelId, custom_event_type: 'LEAD' },
    };
  }
  // Website traffic: OUTCOME_TRAFFIC + LANDING_PAGE_VIEWS needs no promoted object.
  return { objective: 'OUTCOME_TRAFFIC', optimizationGoal: 'LANDING_PAGE_VIEWS' };
}

const CALL_TO_ACTION: Record<MetaCallToAction, string> = {
  [MetaCallToAction.LearnMore]: 'LEARN_MORE',
  [MetaCallToAction.ShopNow]: 'SHOP_NOW',
  [MetaCallToAction.SignUp]: 'SIGN_UP',
  [MetaCallToAction.ContactUs]: 'CONTACT_US',
  [MetaCallToAction.BookNow]: 'BOOK_NOW',
  [MetaCallToAction.Download]: 'DOWNLOAD',
};

// ---------------------------------------------------------------------------------------------
// Errors and rate limits
// ---------------------------------------------------------------------------------------------

const parseHeaderJson = (value: string | null): unknown => {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const percentOf = (value: unknown) => (typeof value === 'number' ? value : toCount(value));

/**
 * Rate-limit use from the answer's headers: the highest percentage of X-Business-Use-Case-Usage
 * (keyed by business object id, a list per id), X-Ad-Account-Usage and X-App-Usage, and the
 * longest `estimated_time_to_regain_access` (minutes).
 */
export function metaUsage(headers: Headers): { percent: number | null; regainMs: number | null } {
  let percent: number | null = null;
  let regainMs: number | null = null;
  const bump = (value: unknown) => {
    const n = percentOf(value);
    if (Number.isFinite(n)) percent = Math.max(percent ?? 0, n);
  };
  const buc = parseHeaderJson(headers.get('x-business-use-case-usage'));
  if (isRecord(buc))
    for (const entries of Object.values(buc))
      for (const entry of asArray(entries)) {
        if (!isRecord(entry)) continue;
        bump(entry.call_count);
        bump(entry.total_cputime);
        bump(entry.total_time);
        const minutes = percentOf(entry.estimated_time_to_regain_access);
        if (minutes > 0) regainMs = Math.max(regainMs ?? 0, minutes * 60_000);
      }
  const account = parseHeaderJson(headers.get('x-ad-account-usage'));
  if (isRecord(account)) bump(account.acc_id_util_pct);
  const app = parseHeaderJson(headers.get('x-app-usage'));
  if (isRecord(app)) {
    bump(app.call_count);
    bump(app.total_cputime);
    bump(app.total_time);
  }
  return { percent, regainMs };
}

/** Throttling codes (graph-api rate-limiting, marketing-api rate-limiting, error-handling). */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613]);
const isBusinessUseCaseLimit = (code: number) => code >= 80_000 && code <= 80_014;

/** A Graph API error answer → our error code (S13). The message never holds the request. */
export function metaError(status: number, body: unknown, regainMs: number | null): ChannelError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  const code = typeof error.code === 'number' ? error.code : null;
  const subcode = typeof error.error_subcode === 'number' ? error.error_subcode : null;
  const text = asString(error.error_user_msg) ?? asString(error.message) ?? `HTTP ${status}`;
  const message = safeMessage(
    `meta ${code === null ? `http ${status}` : String(code)}${subcode ? `/${String(subcode)}` : ''}: ${text}`,
  );
  if (code !== null && (RATE_LIMIT_CODES.has(code) || isBusinessUseCaseLimit(code)))
    return new ChannelError('rate_limited', message, regainMs ?? undefined);
  if (status === 429) return new ChannelError('rate_limited', message, regainMs ?? undefined);
  // 190: access token expired or invalid; 102: API session.
  if (code === 190 || code === 102) return new ChannelError('auth', message);
  // 1: unknown, 2: service, 368: temporarily blocked — wait and retry.
  if (code === 1 || code === 2 || code === 368 || status >= 500)
    return new ChannelError('unavailable', message);
  if (status === 404) return new ChannelError('not_found', message);
  // 10 and 200–299 (permissions), 100 (invalid parameter) and everything else: not retried.
  return new ChannelError('invalid', message);
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const normalise = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "2026-05-12T10:45:09-0700" or "+05:30" → Date (Graph API datetimes). */
export function parseMetaTime(value: unknown): Date | null {
  const text = asString(value);
  if (!text) return null;
  const fixed = text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const time = Date.parse(fixed);
  return Number.isNaN(time) ? null : new Date(time);
}

const unixSeconds = (date: Date) => String(Math.floor(date.getTime() / 1000));

/** Micros → the minor unit Meta takes for INR (paise). Our budgets are whole paise. */
const microsToMinor = (micros: number) => String(Math.floor(micros / MICROS_PER_PAISE));

function assertAccount(accountId: string): void {
  if (!/^act_\d+$/.test(accountId)) throw new ChannelError('invalid', 'not a Meta ad account id');
}

function assertId(id: string): void {
  if (!/^\d+$/.test(id)) throw new ChannelError('invalid', 'not a Meta object id');
}

/** The targeting spec as the API wants it: locale keys are integers. */
export function metaTargetingParam(spec: MetaTargetingSpec): Json {
  const { locales, ...rest } = spec;
  const out: Json = { ...rest };
  if (locales?.length) out.locales = locales.map((key) => (/^\d+$/.test(key) ? Number(key) : key));
  return out;
}

/** Where a row of insights lands in our reports (S11). Meta's other surfaces count as Facebook. */
const placementOf = (platform: unknown): SocialPlacementChannel =>
  platform === 'instagram' ? 'instagram' : 'facebook';

/** Ads' effective_status → the channel review (S7). */
export function metaReview(
  ads: { effective_status?: unknown; ad_review_feedback?: unknown }[],
): ChannelCampaignState['review'] {
  if (ads.length === 0) return { status: ChannelReviewStatus.Pending, reason: null };
  const rejected = ads.filter((ad) => ad.effective_status === 'DISAPPROVED');
  if (rejected.length) {
    const reasons = rejected.flatMap((ad) => {
      const feedback = isRecord(ad.ad_review_feedback) ? ad.ad_review_feedback : {};
      const global = isRecord(feedback.global) ? feedback.global : {};
      return Object.entries(global).map(([key, text]) => asString(text) ?? key);
    });
    return {
      status: ChannelReviewStatus.Rejected,
      reason: safeMessage(
        reasons.length ? [...new Set(reasons)].join('; ') : 'Disapproved by Meta',
      ),
    };
  }
  if (
    ads.some(
      (ad) => ad.effective_status === 'PENDING_REVIEW' || ad.effective_status === 'IN_PROCESS',
    )
  )
    return { status: ChannelReviewStatus.Pending, reason: null };
  return { status: ChannelReviewStatus.Approved, reason: null };
}

// ---------------------------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------------------------

/** What `readCampaigns` needs from a campaign (security fixes M2). */
const META_CAMPAIGN_READ = z.object({
  id: z.string().regex(/^\d+$/),
  status: z.string().min(1),
  effective_status: z.string().optional(),
});

/** An ad set's daily budget (a positive whole number of paise, sent as a string) and end. */
const META_AD_SET_READ = z.object({
  id: z.string().regex(/^\d+$/),
  daily_budget: z
    .union([z.string(), z.number()])
    .refine((value) => /^[1-9]\d*$/.test(String(value))),
  end_time: z.string().optional(),
});

export function createMetaAdsProvider(config: MetaConfig, deps: LiveDeps): ChannelProvider {
  const base = `https://graph.facebook.com/${config.apiVersion}`;
  const appToken = () => `${config.appId}|${config.appSecret}`;
  const proofOf = (token: string) =>
    createHmac('sha256', config.appSecret).update(token).digest('hex');
  /** Location and locale keys: "a fixed number unique per category" (targeting search). */
  const keyCache = new Map<string, string | null>();

  const encode = (params: Params) => {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined)
        form.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    return form;
  };

  /**
   * One Graph API call. `token: null` = an OAuth call that carries its own credentials.
   * GET and DELETE send the token in the `Authorization` header, never in the URL (security
   * fixes L2: URLs end up in traces); only `appsecret_proof` (an HMAC of the token, useless
   * without it) stays in the query. POST sends both in the form body.
   */
  async function graph(
    token: string | null,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Params,
    reportUsage?: (percent: number) => void,
  ): Promise<Json> {
    const inBody = method === 'POST';
    const form = encode(
      token
        ? {
            ...params,
            ...(inBody ? { access_token: token } : {}),
            appsecret_proof: proofOf(token),
          }
        : params,
    );
    const query = form.toString();
    const url = inBody || !query ? `${base}/${path}` : `${base}/${path}?${query}`;
    const response = await channelRequest(SocialChannel.Meta, deps.fetch, url, {
      method,
      ...(inBody
        ? {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: query,
          }
        : token
          ? { headers: { authorization: `Bearer ${token}` } }
          : {}),
    });
    const usage = metaUsage(response.headers);
    if (usage.percent !== null) reportUsage?.(usage.percent);
    if (response.status >= 400 || (isRecord(response.body) && isRecord(response.body.error)))
      throw metaError(response.status, response.body, usage.regainMs);
    return isRecord(response.body) ? response.body : {};
  }

  const call = (ctx: CallContext, method: 'GET' | 'POST', path: string, params: Params = {}) =>
    graph(ctx.accessToken, method, path, params, ctx.reportUsage);

  /** Every page of an edge (cursor paging: stop when `paging.next` is gone). */
  async function all(ctx: CallContext, path: string, params: Params): Promise<Json[]> {
    const rows: Json[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await call(ctx, 'GET', path, { ...params, ...(after ? { after } : {}) });
      rows.push(...asArray(body.data).filter(isRecord));
      const paging = isRecord(body.paging) ? body.paging : {};
      const cursors = isRecord(paging.cursors) ? paging.cursors : {};
      after = asString(cursors.after) ?? undefined;
      if (!paging.next || !after) return rows;
    }
    throw new ChannelError('unavailable', 'meta paging did not end');
  }

  /** The token's scopes and expiry (debug_token, called with the app access token). */
  async function inspect(token: string): Promise<{ scopes: string[]; expiresAt?: Date }> {
    const body = await graph(null, 'GET', 'debug_token', {
      input_token: token,
      access_token: appToken(),
    });
    const data = isRecord(body.data) ? body.data : {};
    if (data.is_valid !== true || asString(data.app_id) !== config.appId)
      throw new ChannelError('auth', 'meta token is not valid for this app');
    const expires = toCount(data.expires_at);
    return {
      scopes: asArray(data.scopes).filter((item): item is string => typeof item === 'string'),
      // 0 = never expires (business integration system user tokens).
      ...(expires > 0 ? { expiresAt: new Date(expires * 1000) } : {}),
    };
  }

  /** A user token for a long-lived one (about 60 days). */
  async function longLived(token: string): Promise<{ accessToken: string; expiresIn: number }> {
    const body = await graph(null, 'GET', 'oauth/access_token', {
      grant_type: 'fb_exchange_token',
      client_id: config.appId,
      client_secret: config.appSecret,
      fb_exchange_token: token,
    });
    const accessToken = asString(body.access_token);
    if (!accessToken) throw new ChannelError('auth', 'meta did not return a long-lived token');
    return { accessToken, expiresIn: toCount(body.expires_in) };
  }

  // --- Location and locale look-ups (targeting search) ---------------------------------------

  async function search(ctx: CallContext, params: Params): Promise<Json[]> {
    const body = await call(ctx, 'GET', 'search', { limit: 25, ...params });
    return asArray(body.data).filter(isRecord);
  }

  async function locationKey(ctx: CallContext, rule: CodedGeoRule): Promise<string | null> {
    if (rule.level === GeoLevel.Country) return /^[A-Z]{2}$/.test(rule.code) ? rule.code : null;
    const cacheKey = geoRuleLookupKey(rule);
    if (keyCache.has(cacheKey)) return keyCache.get(cacheKey) ?? null;
    let key: string | null;
    if (rule.level === GeoLevel.State) {
      const name = stateByCode(rule.code.replace(/^IN-/, ''))?.name ?? rule.label;
      const rows = await search(ctx, {
        type: 'adgeolocation',
        location_types: ['region'],
        q: name,
        country_code: 'IN',
      });
      const hit = rows.find((row) => normalise(asString(row.name) ?? '') === normalise(name));
      key = hit ? asString(hit.key) : null;
    } else if (rule.level === GeoLevel.City) {
      const [city = rule.label, ...rest] = rule.label.split(',').map((part) => part.trim());
      const region = rest.join(', ');
      const rows = await search(ctx, {
        type: 'adgeolocation',
        location_types: ['city'],
        q: city,
        country_code: 'IN',
      });
      const named = rows.filter((row) => normalise(asString(row.name) ?? '') === normalise(city));
      const hit =
        named.find(
          (row) => region && normalise(asString(row.region) ?? '') === normalise(region),
        ) ?? (named.length === 1 ? named[0] : undefined);
      key = hit ? asString(hit.key) : null;
    } else {
      // Zips are keyed "<country>:<zip>" (targeting search).
      const rows = await search(ctx, {
        type: 'adgeolocation',
        location_types: ['zip'],
        q: rule.code,
        country_code: 'IN',
      });
      const hit = rows.find(
        (row) => asString(row.key) === `IN:${rule.code}` || asString(row.name) === rule.code,
      );
      key = hit ? asString(hit.key) : null;
    }
    keyCache.set(cacheKey, key);
    return key;
  }

  async function localeKey(ctx: CallContext, code: string): Promise<string | null> {
    const cacheKey = `locale:${code}`;
    if (keyCache.has(cacheKey)) return keyCache.get(cacheKey) ?? null;
    const name = TARGETING_LANGUAGES.find((language) => language.code === code)?.name;
    let key: string | null = null;
    if (name) {
      const rows = await search(ctx, { type: 'adlocale', q: name });
      const hit = rows.find((row) => normalise(asString(row.name) ?? '') === normalise(name));
      key = hit ? asString(hit.key) : null;
    }
    keyCache.set(cacheKey, key);
    return key;
  }

  // --- Creatives -----------------------------------------------------------------------------

  async function videoThumbnail(ctx: CallContext, videoId: string): Promise<string> {
    const body = await call(ctx, 'GET', videoId, { fields: 'picture' });
    const picture = asString(body.picture);
    if (!picture) throw new ChannelError('unavailable', 'meta video is still processing');
    return picture;
  }

  async function createCreative(
    ctx: CallContext,
    accountId: string,
    creative: ChannelCampaignSpec['creatives'][number],
    meta: NonNullable<ChannelCampaignSpec['meta']>,
  ): Promise<string> {
    const [kind, ref] = creative.externalId.split(':');
    if (!ref || (kind !== 'image' && kind !== 'video'))
      throw new ChannelError('invalid', 'not a Meta creative upload');
    const callToAction = {
      type: CALL_TO_ACTION[meta.callToAction],
      value: { link: creative.landingUrl },
    };
    const story =
      kind === 'image'
        ? {
            page_id: config.pageId,
            link_data: {
              link: creative.landingUrl,
              message: meta.primaryText,
              name: meta.headline,
              image_hash: ref,
              call_to_action: callToAction,
            },
          }
        : {
            page_id: config.pageId,
            video_data: {
              video_id: ref,
              image_url: await videoThumbnail(ctx, ref),
              message: meta.primaryText,
              title: meta.headline,
              call_to_action: callToAction,
            },
          };
    const body = await call(ctx, 'POST', `${accountId}/adcreatives`, {
      name: creative.name.slice(0, 100),
      object_story_spec: story,
      ...(config.instagramUserId ? { instagram_user_id: config.instagramUserId } : {}),
    });
    const id = asString(body.id);
    if (!id) throw new ChannelError('unavailable', 'meta did not return a creative id');
    return id;
  }

  function idOf(body: Json, what: string): string {
    const id = asString(body.id);
    if (!id) throw new ChannelError('unavailable', `meta did not return ${what} id`);
    return id;
  }

  return {
    channel: SocialChannel.Meta,
    mode: 'live',
    // Long-lived user tokens last about 60 days: renew 10 days before the end.
    refreshWindowMs: 10 * DAY_MS,

    authorizeUrl({ state, redirectUri }) {
      const url = new URL(`https://www.facebook.com/${config.apiVersion}/dialog/oauth`);
      url.searchParams.set('client_id', config.appId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('response_type', 'code');
      if (config.loginConfigId) {
        // Facebook Login for Business: the configuration replaces `scope`.
        url.searchParams.set('config_id', config.loginConfigId);
        url.searchParams.set('override_default_response_type', 'true');
      } else url.searchParams.set('scope', META_SCOPES.join(','));
      const href = url.toString();
      if (!isAllowedChannelUrl(SocialChannel.Meta, href))
        throw new ChannelError('invalid', 'meta login host not allowed');
      return href;
    },

    async exchangeCode({ code, redirectUri }) {
      const body = await graph(null, 'GET', 'oauth/access_token', {
        client_id: config.appId,
        client_secret: config.appSecret,
        redirect_uri: redirectUri,
        code,
      });
      let accessToken = asString(body.access_token);
      if (!accessToken) throw new ChannelError('auth', 'meta did not return a token');
      // A user token comes with expires_in: swap it for a long-lived one. Business integration
      // system user tokens (Login for Business) do not expire and are kept as they are.
      if (toCount(body.expires_in) > 0) accessToken = (await longLived(accessToken)).accessToken;
      const token = await inspect(accessToken);
      const business = await graph(accessToken, 'GET', config.businessId, { fields: 'id,name' });
      return {
        accessToken,
        scopes: token.scopes,
        ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}),
        managerAccount: {
          id: asString(business.id) ?? config.businessId,
          name: asString(business.name) ?? 'Meta business',
        },
      };
    },

    async refreshToken(tokens: TokenSet) {
      const renewed = await longLived(tokens.accessToken);
      const token = await inspect(renewed.accessToken);
      return {
        accessToken: renewed.accessToken,
        scopes: token.scopes.length ? token.scopes : tokens.scopes,
        ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}),
      };
    },

    async createChildAccount(ctx, input) {
      assertId(ctx.managerAccountId);
      const body = await call(ctx, 'POST', `${ctx.managerAccountId}/adaccount`, {
        name: input.name.slice(0, 100),
        currency: input.currency,
        timezone_id: META_TIMEZONE_KOLKATA,
        // Page alias/id or NONE: the advertiser has no page with us; Adspherio is the agency.
        end_advertiser: 'NONE',
        media_agency: config.pageId,
        partner: 'NONE',
        ...(config.fundingId ? { funding_id: config.fundingId } : {}),
      });
      const id =
        asString(body.id) ??
        (asString(body.account_id) ? `act_${asString(body.account_id)!}` : null);
      if (!id || !/^act_\d+$/.test(id))
        throw new ChannelError('unavailable', 'meta did not return an ad account id');
      // Best effort: give the connected user (or system user) the account's tasks. The account
      // exists either way, so a failure here must not lose its id.
      try {
        const me = await call(ctx, 'GET', 'me', { fields: 'id' });
        const userId = asString(me.id);
        if (userId)
          await call(ctx, 'POST', `${id}/assigned_users`, {
            user: userId,
            tasks: ['MANAGE', 'ADVERTISE', 'ANALYZE'],
          });
      } catch {
        // Already assigned through the business, or a user id the edge does not take.
      }
      return { externalId: id };
    },

    async findChildAccount(ctx, reference) {
      assertId(ctx.managerAccountId);
      if (!/^adsp-[a-f0-9]{24}$/.test(reference))
        throw new ChannelError('invalid', 'bad reference');
      const rows = await all(ctx, `${ctx.managerAccountId}/owned_ad_accounts`, {
        fields: 'id,name',
        limit: 200,
      });
      const found = rows.find((row) => asString(row.name)?.includes(reference));
      const id = found ? asString(found.id) : null;
      return id && /^act_\d+$/.test(id) ? { externalId: id } : null;
    },

    async uploadCreative(ctx, accountId, input) {
      assertAccount(accountId);
      if (input.kind === 'video') {
        const body = await call(ctx, 'POST', `${accountId}/advideos`, {
          file_url: input.url,
          name: input.name.slice(0, 250),
        });
        return { externalId: `video:${idOf(body, 'a video')}` };
      }
      const bytes = await deps.loadMedia(input.url);
      const body = await call(ctx, 'POST', `${accountId}/adimages`, {
        bytes: bytes.toString('base64'),
      });
      const images = isRecord(body.images) ? Object.values(body.images) : [];
      const hash = images
        .map((image) => (isRecord(image) ? asString(image.hash) : null))
        .find(Boolean);
      if (!hash) throw new ChannelError('unavailable', 'meta did not return an image hash');
      return { externalId: `image:${hash}` };
    },

    async createCampaign(ctx, accountId, spec) {
      assertAccount(accountId);
      const meta = spec.meta;
      if (!meta) throw new ChannelError('invalid', 'a Meta campaign needs its Meta fields');
      if (!spec.creatives.length) throw new ChannelError('invalid', 'no creative to advertise');
      const plan = metaObjectivePlan(meta.objective, config);
      const campaign = await call(ctx, 'POST', `${accountId}/campaigns`, {
        name: spec.name,
        objective: plan.objective,
        status: spec.status === 'active' ? 'ACTIVE' : 'PAUSED',
        special_ad_categories: [],
        // Budget lives on the ad set (no campaign budget): no sharing between ad sets.
        is_adset_budget_sharing_enabled: false,
      });
      const campaignId = idOf(campaign, 'a campaign');
      try {
        const now = Date.now();
        const adSet = await call(ctx, 'POST', `${accountId}/adsets`, {
          name: `${spec.name} – ad set`,
          campaign_id: campaignId,
          daily_budget: microsToMinor(spec.dailyBudgetMicros),
          billing_event: 'IMPRESSIONS',
          optimization_goal: plan.optimizationGoal,
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          targeting: metaTargetingParam(meta.targeting),
          status: 'ACTIVE',
          ...(plan.promotedObject ? { promoted_object: plan.promotedObject } : {}),
          ...(spec.startAt && spec.startAt.getTime() > now
            ? { start_time: unixSeconds(spec.startAt) }
            : {}),
          ...(spec.endAt ? { end_time: unixSeconds(spec.endAt) } : {}),
        });
        const adSetId = idOf(adSet, 'an ad set');
        const adIds: string[] = [];
        for (const creative of spec.creatives) {
          const creativeId = await createCreative(ctx, accountId, creative, meta);
          const ad = await call(ctx, 'POST', `${accountId}/ads`, {
            name: creative.name.slice(0, 100),
            adset_id: adSetId,
            creative: { creative_id: creativeId },
            status: 'ACTIVE',
          });
          adIds.push(idOf(ad, 'an ad'));
        }
        return { campaignId, adSetId, adIds };
      } catch (error) {
        // Half made: delete it, so the retry does not leave a second campaign behind.
        await call(ctx, 'POST', campaignId, { status: 'DELETED' }).catch(() => undefined);
        throw error;
      }
    },

    async findCampaign(ctx, accountId, reference) {
      assertAccount(accountId);
      if (!/^adsp-[a-f0-9]{24}$/.test(reference))
        throw new ChannelError('invalid', 'bad reference');
      const campaigns = await all(ctx, `${accountId}/campaigns`, {
        fields: 'id,name,status',
        filtering: [{ field: 'name', operator: 'CONTAIN', value: reference }],
        limit: 25,
      });
      const campaign = campaigns.find(
        (row) =>
          asString(row.name)?.includes(reference) &&
          !['ARCHIVED', 'DELETED'].includes(asString(row.status) ?? ''),
      );
      const campaignId = campaign ? asString(campaign.id) : null;
      if (!campaignId) return null;
      assertId(campaignId);
      const adSets = await all(ctx, `${campaignId}/adsets`, { fields: 'id', limit: 25 });
      const ads = await all(ctx, `${campaignId}/ads`, { fields: 'id', limit: 100 });
      const adSetId = adSets.map((row) => asString(row.id)).find(Boolean) ?? '';
      const adIds = ads.map((row) => asString(row.id)).filter((id): id is string => Boolean(id));
      return {
        ids: { campaignId, adSetId, adIds },
        complete: Boolean(adSetId) && adIds.length > 0,
      };
    },

    async updateCampaign(ctx, accountId, ids: ChannelCampaignIds, patch: ChannelCampaignPatch) {
      assertAccount(accountId);
      assertId(ids.campaignId);
      if (patch.name !== undefined) await call(ctx, 'POST', ids.campaignId, { name: patch.name });
      const adSet: Params = {};
      if (patch.dailyBudgetMicros !== undefined)
        adSet.daily_budget = microsToMinor(patch.dailyBudgetMicros);
      // With a daily budget, end_time 0 = no end date.
      if (patch.endAt !== undefined) adSet.end_time = patch.endAt ? unixSeconds(patch.endAt) : '0';
      if (patch.meta) adSet.targeting = metaTargetingParam(patch.meta.targeting);
      // Ad text and call to action live in the creatives, which Meta does not let us edit; a
      // new creative would send the ad through review again, so text edits stay ours.
      if (Object.keys(adSet).length) {
        assertId(ids.adSetId);
        await call(ctx, 'POST', ids.adSetId, adSet);
      }
    },

    async setStatus(ctx, accountId, ids, status) {
      assertId(ids.campaignId);
      await call(ctx, 'POST', ids.campaignId, {
        status: status === 'active' ? 'ACTIVE' : 'PAUSED',
      });
    },

    async stopCampaign(ctx, accountId, ids) {
      assertId(ids.campaignId);
      await call(ctx, 'POST', ids.campaignId, { status: 'ARCHIVED' });
    },

    async readCampaigns(ctx, accountId, campaignIds) {
      assertAccount(accountId);
      const states: ChannelCampaignState[] = [];
      for (const campaignId of campaignIds) {
        assertId(campaignId);
        let campaign: Json;
        try {
          campaign = await call(ctx, 'GET', campaignId, { fields: 'id,status,effective_status' });
        } catch (error) {
          if (error instanceof ChannelError && error.code === 'not_found') continue;
          throw error;
        }
        const adSets = await all(ctx, `${campaignId}/adsets`, {
          fields: 'id,daily_budget,end_time',
          limit: 25,
        });
        const ads = await all(ctx, `${campaignId}/ads`, {
          fields: 'id,effective_status,ad_review_feedback',
          limit: 100,
        });
        const read = META_CAMPAIGN_READ.safeParse(campaign);
        const configured = read.success ? read.data.status : null;
        const effective = read.success ? (read.data.effective_status ?? null) : null;
        const removed =
          configured === 'ARCHIVED' ||
          configured === 'DELETED' ||
          effective === 'ARCHIVED' ||
          effective === 'DELETED';
        // Security fixes M2: no ad set, no budget or an end date we cannot read is a read error,
        // never "the budget is now 0" or "the end date was removed".
        const adSet = META_AD_SET_READ.safeParse(adSets[0]);
        const endAt = adSet.success ? parseMetaTime(adSet.data.end_time) : null;
        const readError = !read.success
          ? 'campaign answer not understood'
          : !adSet.success
            ? 'ad set or its daily budget missing'
            : adSet.data.end_time && !endAt
              ? 'end date not understood'
              : null;
        states.push({
          campaignId,
          status: removed ? 'removed' : configured === 'ACTIVE' ? 'active' : 'paused',
          review: metaReview(ads),
          dailyBudgetMicros: adSet.success ? Number(adSet.data.daily_budget) * MICROS_PER_PAISE : 0,
          endAt,
          ...(readError ? { readError } : {}),
        });
      }
      return states;
    },

    async readInsights(ctx, accountId, { campaignIds, date }) {
      assertAccount(accountId);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ChannelError('invalid', 'bad date');
      if (campaignIds.length === 0) return [];
      campaignIds.forEach(assertId);
      const rows = await all(ctx, `${accountId}/insights`, {
        level: 'campaign',
        fields:
          'campaign_id,account_currency,spend,impressions,clicks,inline_link_clicks,conversions',
        breakdowns: 'publisher_platform',
        time_range: { since: date, until: date },
        filtering: [{ field: 'campaign.id', operator: 'IN', value: campaignIds }],
        limit: 500,
      });
      const merged = new Map<string, ChannelInsightRow>();
      for (const row of rows) {
        const campaignId = asString(row.campaign_id);
        if (!campaignId) continue;
        const placement = placementOf(row.publisher_platform);
        const key = `${campaignId}:${placement}`;
        const current = merged.get(key) ?? {
          campaignId,
          date,
          placement,
          impressions: 0,
          clicks: 0,
          spendMicros: 0,
          conversions: 0,
          currency: asString(row.account_currency),
        };
        // Rows of one key in two currencies cannot be added up: refused by the spend pull.
        if (current.currency !== asString(row.account_currency)) current.currency = 'MIXED';
        current.impressions += toCount(row.impressions);
        // Link clicks are the clicks that reach the landing page, as on Adspherio.
        current.clicks += toCount(row.inline_link_clicks ?? row.clicks);
        current.spendMicros += decimalToMicros(row.spend ?? '0');
        current.conversions += asArray(row.conversions).reduce<number>(
          (sum, item) => sum + (isRecord(item) ? toCount(item.value) : 0),
          0,
        );
        merged.set(key, current);
      }
      return [...merged.values()];
    },

    async readAccountSpend(ctx, accountId, date) {
      assertAccount(accountId);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ChannelError('invalid', 'bad date');
      const rows = await all(ctx, `${accountId}/insights`, {
        level: 'account',
        fields: 'spend',
        time_range: { since: date, until: date },
      });
      return rows.reduce((sum, row) => sum + decimalToMicros(row.spend ?? '0'), 0);
    },

    async revokeToken(tokens: TokenSet) {
      // Removes the app's permissions for the user, which ends every token of the login.
      await graph(tokens.accessToken, 'DELETE', 'me/permissions', {});
    },

    async resolveTargets(ctx, accountId, input) {
      const locations = new Map<string, string | null>();
      for (const rule of input.locations)
        locations.set(geoRuleLookupKey(rule), await locationKey(ctx, rule));
      const languages = new Map<string, string | null>();
      for (const code of input.languages) languages.set(code, await localeKey(ctx, code));
      return tableResolver(locations, languages);
    },
  };
}
