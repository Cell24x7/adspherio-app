/**
 * The live Google adapter (plan 17 S3, Batch 2): Google OAuth 2.0 and the Google Ads API REST
 * interface over `fetch`, no client library. Version pinned by `GOOGLE_ADS_API_VERSION` (v26,
 * released 2026-10-14, sunset November 2027).
 *
 * Verified on 2026-12-15 against developers.google.com:
 * - identity/protocols/oauth2/web-server (consent URL, token endpoint, refresh).
 * - google-ads/api/rest/auth, …/docs/concepts/call-structure (Authorization, login-customer-id,
 *   request-id), …/docs/api-policy/developer-token (developer tokens sunset 2026-09-09: the
 *   header is optional and ignored, to be rejected in a future major version — sent here only
 *   when GOOGLE_ADS_DEVELOPER_TOKEN is set).
 * - …/docs/account-management/create-account (CreateCustomerClient; immutable currency and time
 *   zone; only for managers with more than USD 1,000 spend in good standing).
 * - …/docs/campaigns/search-campaigns/getting-started, …/docs/campaigns/create-campaigns,
 *   …/rest/examples (grouped googleAds:mutate with temporary ids, contains_eu_political_advertising,
 *   target_spend), reference/rpc/v26: Campaign (start_date_time / end_date_time
 *   "yyyy-MM-dd HH:mm:ss"), CampaignBudget, CampaignCriterion (bid_modifier 0 opts a device
 *   out), ProximityInfo, GeoPointInfo, AdScheduleInfo, AdGroupTypeEnum, Ad, ImageAdInfo,
 *   AdImageAsset, MutateOperation, MutateOperationResponse, MutateGoogleAdsRequest,
 *   PolicyApprovalStatus, PolicyReviewStatus, AuthenticationError, QuotaError, QuotaErrorDetails.
 * - …/samples/upload-image-asset (assets: imageAsset.data base64), …/docs/video/overview (Video
 *   campaigns cannot be created or changed through the API), …/rest/common/search
 *   (search/searchStream; searchStream answers a JSON array of batches),
 *   …/fields/v26/geo_target_constant, …/fields/v26/language_constant,
 *   …/docs/best-practices/error-types, …/understand-api-errors (GoogleAdsFailure in
 *   error.details), …/partial-failures, …/quotas (RESOURCE_EXHAUSTED, HTTP 429).
 *
 * Money: Google takes and reports micros of the account currency (INR), our unit already.
 */
import {
  ChannelReviewStatus,
  GeoLevel,
  GoogleCampaignType,
  SocialChannel,
  stateByCode,
  toIST,
} from '@adspherio/shared';
import { z } from 'zod';

import {
  geoRuleLookupKey,
  tableResolver,
  type CodedGeoRule,
  type GoogleCriterion,
} from '../mapping';
import {
  asArray,
  asString,
  channelRequest,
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

export interface GoogleConfig {
  apiVersion: string;
  clientId: string;
  clientSecret: string;
  /** Adspherio's manager (MCC) customer id, 10 digits: the login-customer-id of every call. */
  loginCustomerId: string;
  /** Legacy, optional (sunset 2026-09-09): sent as `developer-token` only when set. */
  developerToken?: string;
}

export const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

type Json = Record<string, unknown>;
type Operation = Record<string, unknown>;

const GEO_TARGET = /^geoTargetConstants\/\d+$/;
const LANGUAGE_CONSTANT = /^languageConstants\/\d+$/;
const DEVICES = ['MOBILE', 'TABLET', 'DESKTOP'] as const;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/** "30s" / "1.5s" (proto Duration in JSON) → ms. */
const durationMs = (value: unknown): number | undefined => {
  const text = asString(value);
  const match = text ? /^(\d+(?:\.\d+)?)s$/.exec(text) : null;
  return match ? Math.round(Number(match[1]) * 1000) : undefined;
};

interface FailureSummary {
  /** e.g. `quotaError` */
  kind: string | null;
  /** e.g. `RESOURCE_EXHAUSTED` */
  value: string | null;
  message: string | null;
  requestId: string | null;
  retryMs: number | undefined;
  count: number;
}

/** The first GoogleAdsFailure error of a google.rpc.Status (error answer or partial failure). */
export function googleFailure(status: unknown): FailureSummary {
  const details = isRecord(status) ? asArray(status.details) : [];
  const failure = details.find(
    (item) =>
      isRecord(item) && (asString(item['@type']) ?? '').endsWith('.errors.GoogleAdsFailure'),
  ) as Json | undefined;
  const errors = asArray(failure?.errors).filter(isRecord);
  const first = errors[0] ?? {};
  const errorCode = isRecord(first.errorCode) ? first.errorCode : {};
  const [kind = null, value = null] = Object.entries(errorCode)[0] ?? [];
  const extra = isRecord(first.details) ? first.details : {};
  const quota = isRecord(extra.quotaErrorDetails) ? extra.quotaErrorDetails : {};
  return {
    kind,
    value: asString(value),
    message: asString(first.message),
    requestId: asString(failure?.requestId),
    retryMs: durationMs(quota.retryDelay),
    count: errors.length,
  };
}

const RETRY_STATUSES = new Set(['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'INTERNAL', 'ABORTED']);

/** A Google Ads API error answer → our error code (S13). The message never holds the request. */
export function googleError(httpStatus: number, body: unknown): ChannelError {
  const status = isRecord(body) && isRecord(body.error) ? body.error : isRecord(body) ? body : {};
  const failure = googleFailure(status);
  const rpcStatus = asString(status.status);
  const label = failure.kind
    ? `${failure.kind}.${failure.value ?? '?'}`
    : (rpcStatus ?? `http ${String(httpStatus)}`);
  const message = safeMessage(
    `google ${label}: ${failure.message ?? asString(status.message) ?? 'error'}${
      failure.requestId ? ` (request ${failure.requestId})` : ''
    }`,
  );
  if (
    (failure.kind === 'quotaError' &&
      (failure.value === 'RESOURCE_EXHAUSTED' ||
        failure.value === 'RESOURCE_TEMPORARILY_EXHAUSTED')) ||
    httpStatus === 429 ||
    rpcStatus === 'RESOURCE_EXHAUSTED'
  )
    return new ChannelError('rate_limited', message, failure.retryMs);
  if (
    failure.kind === 'authenticationError' ||
    httpStatus === 401 ||
    rpcStatus === 'UNAUTHENTICATED'
  )
    return new ChannelError('auth', message);
  if (
    failure.kind === 'internalError' ||
    httpStatus >= 500 ||
    (rpcStatus !== null && RETRY_STATUSES.has(rpcStatus))
  )
    return new ChannelError('unavailable', message);
  if (httpStatus === 404 || rpcStatus === 'NOT_FOUND')
    return new ChannelError('not_found', message);
  return new ChannelError('invalid', message);
}

/** OAuth token endpoint errors: `{ error, error_description }`. */
function tokenError(httpStatus: number, body: unknown): ChannelError {
  const error = isRecord(body) ? asString(body.error) : null;
  const message = safeMessage(`google oauth ${error ?? `http ${String(httpStatus)}`}`);
  if (httpStatus >= 500) return new ChannelError('unavailable', message);
  if (httpStatus === 429) return new ChannelError('rate_limited', message);
  // invalid_grant: the code or refresh token expired or was revoked; consent again.
  if (error === 'invalid_grant' || error === 'invalid_client' || httpStatus === 401)
    return new ChannelError('auth', message);
  return new ChannelError('invalid', message);
}

// ---------------------------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');

/** A UTC instant → "yyyy-MM-dd HH:mm:ss" in the account's time zone (Asia/Kolkata). */
export function googleDateTime(date: Date): string {
  const p = toIST(date);
  return `${String(p.year)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/**
 * "yyyy-MM-dd HH:mm:ss" (IST) → Date. Google shows "no end date" as a far-future day
 * (historically 2037-12-30); anything from 2037 on is read as no end.
 * TODO(verify with sandbox): the v26 value of an open-ended end_date_time.
 */
export function parseGoogleDateTime(value: unknown): Date | null {
  const text = asString(value);
  const match = text ? /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(text) : null;
  if (!match) return null;
  if (Number(match[1]) >= 2037) return null;
  const time = Date.parse(
    `${match[1]}-${match[2]}-${match[3]}T${match[4] ?? '00'}:${match[5] ?? '00'}:${match[6] ?? '00'}+05:30`,
  );
  return Number.isNaN(time) ? null : new Date(time);
}

/** True for Google's "no end date" value (a day in 2037 or later), which parses to null on purpose. */
export function isOpenEndedGoogleDateTime(value: unknown): boolean {
  const text = asString(value);
  const match = text ? /^(\d{4})-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/.exec(text) : null;
  return Boolean(match && Number(match[1]) >= 2037);
}

/** GAQL string literal, or null for text that could break out of it. */
const gaqlString = (text: string) => (/['"\\\n\r]/.test(text) ? null : `'${text}'`);

const assertCustomer = (id: string) => {
  if (!/^\d{10}$/.test(id)) throw new ChannelError('invalid', 'not a Google Ads customer id');
};
const assertNumeric = (id: string) => {
  if (!/^\d+$/.test(id)) throw new ChannelError('invalid', 'not a Google Ads id');
};
const assertDate = (date: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ChannelError('invalid', 'bad date');
};

const lastSegment = (resourceName: string | null) => resourceName?.split('/').at(-1) ?? null;

/** A desired campaign criterion → its create body (null = not a campaign criterion here). */
export function campaignCriterionBody(
  criterion: GoogleCriterion,
  campaign: string,
): Operation | null {
  switch (criterion.type) {
    case 'LOCATION':
      return GEO_TARGET.test(criterion.geoTargetConstant)
        ? {
            campaign,
            negative: criterion.negative,
            location: { geoTargetConstant: criterion.geoTargetConstant },
          }
        : null;
    case 'PROXIMITY':
      return {
        campaign,
        proximity: {
          geoPoint: {
            latitudeInMicroDegrees: criterion.latitudeMicroDegrees,
            longitudeInMicroDegrees: criterion.longitudeMicroDegrees,
          },
          radius: criterion.radiusKm,
          radiusUnits: 'KILOMETERS',
        },
      };
    case 'LANGUAGE':
      return LANGUAGE_CONSTANT.test(criterion.languageConstant)
        ? { campaign, language: { languageConstant: criterion.languageConstant } }
        : null;
    case 'AD_SCHEDULE':
      return {
        campaign,
        adSchedule: {
          dayOfWeek: criterion.dayOfWeek,
          startHour: criterion.startHour,
          startMinute: criterion.startMinute,
          endHour: criterion.endHour,
          endMinute: criterion.endMinute,
        },
      };
    default:
      // DEVICE becomes bid modifiers, GENDER an ad group criterion.
      return null;
  }
}

/** The key a campaign criterion is compared by (desired vs on Google). */
function desiredKey(criterion: GoogleCriterion): string | null {
  switch (criterion.type) {
    case 'LOCATION':
      return `LOCATION:${criterion.geoTargetConstant}:${String(criterion.negative)}`;
    case 'PROXIMITY':
      return `PROXIMITY:${String(criterion.latitudeMicroDegrees)}:${String(criterion.longitudeMicroDegrees)}:${String(criterion.radiusKm)}`;
    case 'LANGUAGE':
      return `LANGUAGE:${criterion.languageConstant}`;
    case 'AD_SCHEDULE':
      return `AD_SCHEDULE:${criterion.dayOfWeek}:${String(criterion.startHour)}:${criterion.startMinute}:${String(criterion.endHour)}:${criterion.endMinute}`;
    default:
      return null;
  }
}

function existingKey(row: Json): string | null {
  const type = asString(row.type);
  const location = isRecord(row.location) ? row.location : {};
  const proximity = isRecord(row.proximity) ? row.proximity : {};
  const point = isRecord(proximity.geoPoint) ? proximity.geoPoint : {};
  const language = isRecord(row.language) ? row.language : {};
  const schedule = isRecord(row.adSchedule) ? row.adSchedule : {};
  switch (type) {
    case 'LOCATION':
      return `LOCATION:${asString(location.geoTargetConstant) ?? ''}:${String(row.negative === true)}`;
    case 'PROXIMITY':
      return `PROXIMITY:${String(toCount(point.latitudeInMicroDegrees))}:${String(toCount(point.longitudeInMicroDegrees))}:${String(Number(proximity.radius))}`;
    case 'LANGUAGE':
      return `LANGUAGE:${asString(language.languageConstant) ?? ''}`;
    case 'AD_SCHEDULE':
      return `AD_SCHEDULE:${asString(schedule.dayOfWeek) ?? ''}:${String(toCount(schedule.startHour))}:${asString(schedule.startMinute) ?? ''}:${String(toCount(schedule.endHour))}:${asString(schedule.endMinute) ?? ''}`;
    default:
      return null;
  }
}

/** Devices the campaign is not shown on (bid modifier 0); none when no device was chosen. */
const deviceOptOuts = (criteria: GoogleCriterion[]) => {
  const chosen = criteria.flatMap((item) => (item.type === 'DEVICE' ? [item.device] : []));
  return chosen.length ? DEVICES.filter((device) => !chosen.includes(device)) : [];
};

/** Ads' policy summaries → the channel review (S7). */
export function googleReview(ads: Json[]): ChannelCampaignState['review'] {
  if (ads.length === 0) return { status: ChannelReviewStatus.Pending, reason: null };
  const summaries = ads.map((ad) => (isRecord(ad.policySummary) ? ad.policySummary : {}));
  const disapproved = summaries.filter((summary) => summary.approvalStatus === 'DISAPPROVED');
  if (disapproved.length) {
    const topics = disapproved.flatMap((summary) =>
      asArray(summary.policyTopicEntries).flatMap((entry) =>
        isRecord(entry) && asString(entry.topic) ? [asString(entry.topic)!] : [],
      ),
    );
    return {
      status: ChannelReviewStatus.Rejected,
      reason: safeMessage(
        topics.length ? [...new Set(topics)].join('; ') : 'Disapproved by Google',
      ),
    };
  }
  const settled = (summary: Json) =>
    ['APPROVED', 'APPROVED_LIMITED', 'AREA_OF_INTEREST_ONLY'].includes(
      asString(summary.approvalStatus) ?? '',
    ) &&
    summary.reviewStatus !== 'REVIEW_IN_PROGRESS' &&
    summary.reviewStatus !== 'UNDER_APPEAL';
  return summaries.every(settled)
    ? { status: ChannelReviewStatus.Approved, reason: null }
    : { status: ChannelReviewStatus.Pending, reason: null };
}

// ---------------------------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------------------------

/** A campaign budget's amount: positive whole micros (int64, sent as a string). */
const GOOGLE_BUDGET_READ = z
  .union([z.string(), z.number()])
  .refine((value) => /^[1-9]\d*$/.test(String(value)));

export function createGoogleAdsProvider(config: GoogleConfig, deps: LiveDeps): ChannelProvider {
  const base = `https://googleads.googleapis.com/${config.apiVersion}`;
  /** Geo target and language constants do not change: look each up once. */
  const keyCache = new Map<string, string | null>();

  async function token(params: Record<string, string>): Promise<Json> {
    const response = await channelRequest(SocialChannel.Google, deps.fetch, TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    if (response.status >= 400 || !isRecord(response.body))
      throw tokenError(response.status, response.body);
    return response.body;
  }

  function tokenSet(body: Json, previous?: TokenSet): TokenSet {
    const accessToken = asString(body.access_token);
    if (!accessToken) throw new ChannelError('auth', 'google did not return an access token');
    const expiresIn = toCount(body.expires_in);
    const refreshToken = asString(body.refresh_token) ?? previous?.refreshToken;
    const scope = asString(body.scope);
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(expiresIn > 0 ? { expiresAt: new Date(Date.now() + expiresIn * 1000) } : {}),
      scopes: scope ? scope.split(' ').filter(Boolean) : (previous?.scopes ?? []),
    };
  }

  async function api(accessToken: string, path: string, body: unknown): Promise<unknown> {
    const response = await channelRequest(SocialChannel.Google, deps.fetch, `${base}/${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'login-customer-id': config.loginCustomerId,
        'content-type': 'application/json',
        ...(config.developerToken ? { 'developer-token': config.developerToken } : {}),
      },
      body: JSON.stringify(body),
    });
    if (response.status >= 400) throw googleError(response.status, response.body);
    return response.body;
  }

  /** GAQL through SearchStream: a JSON array of batches, each with `results`. */
  async function query(accessToken: string, customerId: string, gaql: string): Promise<Json[]> {
    assertCustomer(customerId);
    const body = await api(accessToken, `customers/${customerId}/googleAds:searchStream`, {
      query: gaql,
    });
    const batches = Array.isArray(body) ? body : [body];
    return batches
      .flatMap((batch) => (isRecord(batch) ? asArray(batch.results) : []))
      .filter(isRecord);
  }

  /** GoogleAdsService.Mutate. Atomic unless `partialFailure`; partial failures are thrown. */
  async function mutate(
    ctx: CallContext,
    customerId: string,
    operations: Operation[],
    partialFailure = false,
  ): Promise<Json[]> {
    assertCustomer(customerId);
    if (operations.length === 0) return [];
    const body = await api(ctx.accessToken, `customers/${customerId}/googleAds:mutate`, {
      mutateOperations: operations,
      ...(partialFailure ? { partialFailure: true } : {}),
    });
    const answer = isRecord(body) ? body : {};
    const partial = isRecord(answer.partialFailureError) ? answer.partialFailureError : null;
    if (partial && toCount(partial.code) !== 0) {
      const failure = googleFailure(partial);
      throw new ChannelError(
        'invalid',
        safeMessage(
          `google partial failure: ${String(failure.count)} of ${String(operations.length)} changes failed; ${
            failure.kind ? `${failure.kind}.${failure.value ?? '?'}: ` : ''
          }${failure.message ?? asString(partial.message) ?? ''}`,
        ),
      );
    }
    return asArray(answer.mutateOperationResponses).filter(isRecord);
  }

  const resultName = (response: Json | undefined, key: string): string | null => {
    const result = response && isRecord(response[key]) ? response[key] : null;
    return result ? asString(result.resourceName) : null;
  };

  // --- Look-ups -------------------------------------------------------------------------------

  /** Place names to search for one rule, and how to recognise the right answer. */
  function geoSearch(
    rule: CodedGeoRule,
  ): { name: string; canonical: (row: Json) => boolean } | null {
    if (rule.level === GeoLevel.Country)
      return rule.code === 'IN'
        ? { name: 'India', canonical: (row) => row.canonicalName === 'India' }
        : null;
    if (rule.level === GeoLevel.State) {
      const name = stateByCode(rule.code.replace(/^IN-/, ''))?.name ?? rule.label;
      return { name, canonical: (row) => row.canonicalName === `${name},India` };
    }
    if (rule.level === GeoLevel.City) {
      const [city = rule.label, ...rest] = rule.label.split(',').map((part) => part.trim());
      const region = rest.join(',');
      return {
        name: city,
        canonical: (row) =>
          region
            ? row.canonicalName === `${city},${region},India`
            : (asString(row.canonicalName) ?? '').startsWith(`${city},`),
      };
    }
    return {
      name: rule.code,
      canonical: (row) => (asString(row.canonicalName) ?? '').startsWith(`${rule.code},`),
    };
  }

  async function resolveLocations(ctx: CallContext, customerId: string, rules: CodedGeoRule[]) {
    const out = new Map<string, string | null>();
    const pending = rules.filter((rule) => {
      const key = `geo:${geoRuleLookupKey(rule)}`;
      if (!keyCache.has(key)) return true;
      out.set(geoRuleLookupKey(rule), keyCache.get(key) ?? null);
      return false;
    });
    const searches = pending.map((rule) => ({ rule, search: geoSearch(rule) }));
    const names = [
      ...new Set(searches.flatMap(({ search }) => (search ? [gaqlString(search.name)] : []))),
    ].filter((name): name is string => name !== null);
    const rows: Json[] = [];
    for (let index = 0; index < names.length; index += 100) {
      const found = await query(
        ctx.accessToken,
        customerId,
        `SELECT geo_target_constant.resource_name, geo_target_constant.name, geo_target_constant.canonical_name, geo_target_constant.target_type FROM geo_target_constant WHERE geo_target_constant.country_code = 'IN' AND geo_target_constant.status = 'ENABLED' AND geo_target_constant.name IN (${names.slice(index, index + 100).join(', ')})`,
      );
      rows.push(
        ...found.map((row) => (isRecord(row.geoTargetConstant) ? row.geoTargetConstant : {})),
      );
    }
    for (const { rule, search } of searches) {
      const matches = search
        ? rows.filter((row) => row.name === search.name && search.canonical(row))
        : [];
      const key = matches.length === 1 ? asString(matches[0]!.resourceName) : null;
      keyCache.set(`geo:${geoRuleLookupKey(rule)}`, key);
      out.set(geoRuleLookupKey(rule), key);
    }
    return out;
  }

  async function resolveLanguages(ctx: CallContext, customerId: string, codes: string[]) {
    const out = new Map<string, string | null>();
    const pending = codes.filter((code) => {
      if (!keyCache.has(`language:${code}`)) return true;
      out.set(code, keyCache.get(`language:${code}`) ?? null);
      return false;
    });
    const literals = pending.map(gaqlString).filter((item): item is string => item !== null);
    const rows = literals.length
      ? await query(
          ctx.accessToken,
          customerId,
          `SELECT language_constant.resource_name, language_constant.code FROM language_constant WHERE language_constant.code IN (${literals.join(', ')})`,
        )
      : [];
    for (const code of pending) {
      const row = rows
        .map((item) => (isRecord(item.languageConstant) ? item.languageConstant : {}))
        .find((item) => item.code === code);
      const key = row ? asString(row.resourceName) : null;
      keyCache.set(`language:${code}`, key);
      out.set(code, key);
    }
    return out;
  }

  // --- Campaign pieces -------------------------------------------------------------------------

  function adOperations(
    spec: ChannelCampaignSpec,
    google: NonNullable<ChannelCampaignSpec['google']>,
    adGroup: string,
  ): Operation[] {
    if (google.campaignType === GoogleCampaignType.Search) {
      const finalUrl = google.finalUrl ?? spec.creatives[0]?.landingUrl;
      if (!finalUrl) throw new ChannelError('invalid', 'a search ad needs a final URL');
      return [
        {
          adGroupAdOperation: {
            create: {
              adGroup,
              status: 'ENABLED',
              ad: {
                finalUrls: [finalUrl],
                responsiveSearchAd: {
                  headlines: google.headlines.map((text) => ({ text })),
                  descriptions: google.descriptions.map((text) => ({ text })),
                },
              },
            },
          },
        },
      ];
    }
    if (!spec.creatives.length) throw new ChannelError('invalid', 'no image to advertise');
    return spec.creatives.map((creative) => {
      if (!/^customers\/\d{10}\/assets\/\d+$/.test(creative.externalId))
        throw new ChannelError('invalid', 'not a Google image asset');
      return {
        adGroupAdOperation: {
          create: {
            adGroup,
            status: 'ENABLED',
            ad: {
              name: creative.name.slice(0, 255),
              finalUrls: [creative.landingUrl],
              imageAd: { imageAsset: { asset: creative.externalId } },
            },
          },
        },
      };
    });
  }

  function campaignCriteriaCreates(
    criteria: GoogleCriterion[],
    campaign: string,
    search: boolean,
  ): Operation[] {
    const operations: Operation[] = [];
    for (const criterion of criteria) {
      // Language criteria are not supported on Search campaigns (OPERATION_NOT_PERMITTED_FOR_CONTEXT).
      if (search && criterion.type === 'LANGUAGE') continue;
      const create = campaignCriterionBody(criterion, campaign);
      if (create) operations.push({ campaignCriterionOperation: { create } });
    }
    for (const device of deviceOptOuts(criteria))
      operations.push({
        campaignCriterionOperation: {
          create: { campaign, device: { type: device }, bidModifier: 0 },
        },
      });
    return operations;
  }

  const genderCreates = (criteria: GoogleCriterion[], adGroup: string): Operation[] =>
    criteria.flatMap((criterion) =>
      criterion.type === 'GENDER'
        ? [
            {
              adGroupCriterionOperation: {
                create: { adGroup, status: 'ENABLED', gender: { type: criterion.gender } },
              },
            },
          ]
        : [],
    );

  const keywordKey = (text: string, matchType: string) =>
    `KEYWORD:${text.trim().toLowerCase()}:${matchType.toUpperCase()}`;

  /**
   * Targeting and keyword changes for a running campaign: only the differences, split into what
   * is added or changed and what is removed. Removals go out only after every addition worked
   * (security fixes M8): a failed addition must never leave the campaign wider than asked.
   */
  async function targetingDiff(
    ctx: CallContext,
    customerId: string,
    ids: ChannelCampaignIds,
    google: NonNullable<ChannelCampaignSpec['google']>,
  ): Promise<{ adds: Operation[]; removes: Operation[] }> {
    const campaign = `customers/${customerId}/campaigns/${ids.campaignId}`;
    const adGroup = `customers/${customerId}/adGroups/${ids.adSetId}`;
    const search = google.campaignType === GoogleCampaignType.Search;
    const operations: Operation[] = [];
    const removes: Operation[] = [];

    const existing = (
      await query(
        ctx.accessToken,
        customerId,
        `SELECT campaign_criterion.resource_name, campaign_criterion.type, campaign_criterion.negative, campaign_criterion.bid_modifier, campaign_criterion.location.geo_target_constant, campaign_criterion.proximity.geo_point.latitude_in_micro_degrees, campaign_criterion.proximity.geo_point.longitude_in_micro_degrees, campaign_criterion.proximity.radius, campaign_criterion.language.language_constant, campaign_criterion.ad_schedule.day_of_week, campaign_criterion.ad_schedule.start_hour, campaign_criterion.ad_schedule.start_minute, campaign_criterion.ad_schedule.end_hour, campaign_criterion.ad_schedule.end_minute, campaign_criterion.device.type FROM campaign_criterion WHERE campaign.id = ${ids.campaignId} AND campaign_criterion.type IN ('LOCATION', 'PROXIMITY', 'LANGUAGE', 'AD_SCHEDULE', 'DEVICE')`,
      )
    ).map((row) => (isRecord(row.campaignCriterion) ? row.campaignCriterion : {}));

    const wanted = new Map<string, GoogleCriterion>();
    for (const criterion of google.criteria) {
      if (search && criterion.type === 'LANGUAGE') continue;
      if (!campaignCriterionBody(criterion, campaign)) continue;
      const key = desiredKey(criterion);
      if (key) wanted.set(key, criterion);
    }
    const present = new Set<string>();
    for (const row of existing) {
      if (row.type === 'DEVICE') continue;
      const key = existingKey(row);
      const resourceName = asString(row.resourceName);
      if (!key || !resourceName) continue;
      present.add(key);
      if (!wanted.has(key)) removes.push({ campaignCriterionOperation: { remove: resourceName } });
    }
    for (const [key, criterion] of wanted)
      if (!present.has(key))
        operations.push({
          campaignCriterionOperation: { create: campaignCriterionBody(criterion, campaign)! },
        });

    const optOuts = deviceOptOuts(google.criteria);
    const devices = existing.filter((row) => row.type === 'DEVICE');
    for (const device of DEVICES) {
      const row = devices.find((item) => isRecord(item.device) && item.device.type === device);
      const resourceName = row ? asString(row.resourceName) : null;
      const off = optOuts.includes(device);
      const modifier = row ? Number(row.bidModifier ?? 1) : null;
      if (resourceName && off && modifier !== 0)
        operations.push({
          campaignCriterionOperation: {
            update: { resourceName, bidModifier: 0 },
            updateMask: 'bid_modifier',
          },
        });
      else if (resourceName && !off && modifier === 0)
        operations.push({
          campaignCriterionOperation: {
            update: { resourceName, bidModifier: 1 },
            updateMask: 'bid_modifier',
          },
        });
      else if (!resourceName && off)
        operations.push({
          campaignCriterionOperation: {
            create: { campaign, device: { type: device }, bidModifier: 0 },
          },
        });
    }

    assertNumeric(ids.adSetId);
    const groupRows = (
      await query(
        ctx.accessToken,
        customerId,
        `SELECT ad_group_criterion.resource_name, ad_group_criterion.type, ad_group_criterion.negative, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.gender.type FROM ad_group_criterion WHERE ad_group.id = ${ids.adSetId} AND ad_group_criterion.status != 'REMOVED' AND ad_group_criterion.type IN ('KEYWORD', 'GENDER')`,
      )
    )
      .map((row) => (isRecord(row.adGroupCriterion) ? row.adGroupCriterion : {}))
      .filter((row) => row.negative !== true);
    const wantedGroup = new Map<string, Operation>();
    if (search)
      for (const keyword of google.keywords)
        wantedGroup.set(keywordKey(keyword.text, keyword.matchType), {
          adGroup,
          status: 'ENABLED',
          keyword: { text: keyword.text, matchType: keyword.matchType.toUpperCase() },
        });
    for (const operation of genderCreates(google.criteria, adGroup)) {
      const create = (
        operation.adGroupCriterionOperation as { create: { gender: { type: string } } }
      ).create;
      wantedGroup.set(`GENDER:${create.gender.type}`, create);
    }
    const presentGroup = new Set<string>();
    for (const row of groupRows) {
      const keyword = isRecord(row.keyword) ? row.keyword : null;
      const gender = isRecord(row.gender) ? row.gender : null;
      const key =
        row.type === 'KEYWORD' && keyword
          ? keywordKey(asString(keyword.text) ?? '', asString(keyword.matchType) ?? '')
          : row.type === 'GENDER' && gender
            ? `GENDER:${asString(gender.type) ?? ''}`
            : null;
      const resourceName = asString(row.resourceName);
      if (!key || !resourceName) continue;
      presentGroup.add(key);
      if (!wantedGroup.has(key))
        removes.push({ adGroupCriterionOperation: { remove: resourceName } });
    }
    for (const [key, create] of wantedGroup)
      if (!presentGroup.has(key)) operations.push({ adGroupCriterionOperation: { create } });
    return { adds: operations, removes };
  }

  return {
    channel: SocialChannel.Google,
    mode: 'live',
    // Access tokens last about an hour: refresh in the last 15 minutes.
    refreshWindowMs: 15 * 60_000,

    authorizeUrl({ state, redirectUri }) {
      const url = new URL(AUTHORIZE_URL);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', GOOGLE_ADS_SCOPE);
      // offline + consent: Google returns a refresh token every time the admin connects.
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('include_granted_scopes', 'true');
      url.searchParams.set('state', state);
      const href = url.toString();
      if (!isAllowedChannelUrl(SocialChannel.Google, href))
        throw new ChannelError('invalid', 'google consent host not allowed');
      return href;
    },

    async exchangeCode({ code, redirectUri }) {
      const tokens = tokenSet(
        await token({
          code,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      );
      if (!tokens.refreshToken)
        throw new ChannelError('auth', 'google returned no refresh token; connect again');
      const [row] = await query(
        tokens.accessToken,
        config.loginCustomerId,
        'SELECT customer.id, customer.descriptive_name, customer.manager FROM customer',
      );
      const customer = row && isRecord(row.customer) ? row.customer : {};
      if (customer.manager !== true)
        throw new ChannelError('invalid', 'GOOGLE_ADS_LOGIN_CUSTOMER_ID is not a manager account');
      return {
        ...tokens,
        managerAccount: {
          id: config.loginCustomerId,
          name: asString(customer.descriptiveName) ?? 'Google Ads manager',
        },
      };
    },

    async refreshToken(tokens) {
      if (!tokens.refreshToken) throw new ChannelError('auth', 'no google refresh token');
      return tokenSet(
        await token({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          refresh_token: tokens.refreshToken,
          grant_type: 'refresh_token',
        }),
        tokens,
      );
    },

    async createChildAccount(ctx, input) {
      assertCustomer(ctx.managerAccountId);
      const body = await api(
        ctx.accessToken,
        `customers/${ctx.managerAccountId}:createCustomerClient`,
        {
          customerClient: {
            descriptiveName: input.name.slice(0, 255),
            currencyCode: input.currency,
            timeZone: input.timeZone,
          },
        },
      );
      const id = lastSegment(isRecord(body) ? asString(body.resourceName) : null);
      if (!id || !/^\d{10}$/.test(id))
        throw new ChannelError('unavailable', 'google did not return a customer id');
      return { externalId: id };
    },

    async findChildAccount(ctx, reference) {
      assertCustomer(ctx.managerAccountId);
      if (!/^adsp-[a-f0-9]{24}$/.test(reference))
        throw new ChannelError('invalid', 'bad reference');
      const rows = await query(
        ctx.accessToken,
        ctx.managerAccountId,
        `SELECT customer_client.id, customer_client.descriptive_name FROM customer_client WHERE customer_client.level = 1 AND customer_client.descriptive_name LIKE '%${reference}%'`,
      );
      const client = rows
        .map((row) => (isRecord(row.customerClient) ? row.customerClient : {}))
        .find((row) => asString(row.descriptiveName)?.includes(reference));
      const id = client ? asString(client.id) : null;
      return id && /^\d{10}$/.test(id) ? { externalId: id } : null;
    },

    async uploadCreative(ctx, accountId, input) {
      assertCustomer(accountId);
      if (input.kind === 'video')
        // Video ads need a YouTube video; video campaigns cannot be made through the API (v26).
        throw new ChannelError('invalid', 'Google video ads cannot be uploaded through the API');
      const bytes = await deps.loadMedia(input.url);
      const [response] = await mutate(ctx, accountId, [
        {
          assetOperation: {
            create: {
              name: `${input.name.slice(0, 80)} ${String(Date.now())}`,
              imageAsset: { data: bytes.toString('base64') },
            },
          },
        },
      ]);
      const resourceName = resultName(response, 'assetResult');
      if (!resourceName) throw new ChannelError('unavailable', 'google did not return an asset');
      return { externalId: resourceName };
    },

    async createCampaign(ctx, accountId, spec) {
      assertCustomer(accountId);
      const google = spec.google;
      if (!google) throw new ChannelError('invalid', 'a Google campaign needs its Google fields');
      if (google.campaignType === GoogleCampaignType.Video)
        throw new ChannelError(
          'invalid',
          'Google Video campaigns cannot be created through the Google Ads API (v26)',
        );
      const search = google.campaignType === GoogleCampaignType.Search;
      const budget = `customers/${accountId}/campaignBudgets/-1`;
      const campaign = `customers/${accountId}/campaigns/-2`;
      const adGroup = `customers/${accountId}/adGroups/-3`;
      const now = Date.now();
      const operations: Operation[] = [
        {
          campaignBudgetOperation: {
            create: {
              resourceName: budget,
              amountMicros: spec.dailyBudgetMicros,
              deliveryMethod: 'STANDARD',
              explicitlyShared: false,
            },
          },
        },
        {
          campaignOperation: {
            create: {
              resourceName: campaign,
              name: spec.name,
              status: spec.status === 'active' ? 'ENABLED' : 'PAUSED',
              advertisingChannelType: search ? 'SEARCH' : 'DISPLAY',
              campaignBudget: budget,
              // Maximize clicks.
              targetSpend: {},
              containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
              ...(search
                ? {
                    networkSettings: {
                      targetGoogleSearch: true,
                      targetSearchNetwork: true,
                      targetContentNetwork: false,
                      targetPartnerSearchNetwork: false,
                    },
                  }
                : {}),
              ...(spec.startAt && spec.startAt.getTime() > now
                ? { startDateTime: googleDateTime(spec.startAt) }
                : {}),
              ...(spec.endAt ? { endDateTime: googleDateTime(spec.endAt) } : {}),
            },
          },
        },
        ...campaignCriteriaCreates(google.criteria, campaign, search),
        {
          adGroupOperation: {
            create: {
              resourceName: adGroup,
              name: `${spec.name} – ad group`,
              campaign,
              status: 'ENABLED',
              type: search ? 'SEARCH_STANDARD' : 'DISPLAY_STANDARD',
            },
          },
        },
        ...(search
          ? google.keywords.map((keyword) => ({
              adGroupCriterionOperation: {
                create: {
                  adGroup,
                  status: 'ENABLED',
                  keyword: { text: keyword.text, matchType: keyword.matchType.toUpperCase() },
                },
              },
            }))
          : genderCreates(google.criteria, adGroup)),
        ...adOperations(spec, google, adGroup),
      ];
      const responses = await mutate(ctx, accountId, operations);
      const campaignId = lastSegment(
        responses.map((item) => resultName(item, 'campaignResult')).find(Boolean) ?? null,
      );
      const adSetId = lastSegment(
        responses.map((item) => resultName(item, 'adGroupResult')).find(Boolean) ?? null,
      );
      const adIds = responses
        .map((item) => resultName(item, 'adGroupAdResult'))
        .filter((name): name is string => name !== null)
        // customers/{customer}/adGroupAds/{adGroupId}~{adId}
        .map((name) => lastSegment(name)!.split('~').at(-1)!);
      if (!campaignId || !adSetId)
        throw new ChannelError('unavailable', 'google did not return the campaign ids');
      return { campaignId, adSetId, adIds };
    },

    async findCampaign(ctx, accountId, reference) {
      assertCustomer(accountId);
      if (!/^adsp-[a-f0-9]{24}$/.test(reference))
        throw new ChannelError('invalid', 'bad reference');
      const [row] = await query(
        ctx.accessToken,
        accountId,
        `SELECT campaign.id, campaign.name FROM campaign WHERE campaign.name LIKE '%${reference}%' AND campaign.status != 'REMOVED'`,
      );
      const campaignId = row && isRecord(row.campaign) ? asString(row.campaign.id) : null;
      if (!campaignId || !/^\d+$/.test(campaignId)) return null;
      const groups = await query(
        ctx.accessToken,
        accountId,
        `SELECT ad_group.id FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED'`,
      );
      const ads = await query(
        ctx.accessToken,
        accountId,
        `SELECT ad_group_ad.ad.id FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status != 'REMOVED'`,
      );
      const adSetId =
        groups
          .map((item) => (isRecord(item.adGroup) ? asString(item.adGroup.id) : null))
          .find(Boolean) ?? '';
      const adIds = ads
        .map((item) =>
          isRecord(item.adGroupAd) && isRecord(item.adGroupAd.ad)
            ? asString(item.adGroupAd.ad.id)
            : null,
        )
        .filter((id): id is string => Boolean(id));
      return {
        ids: { campaignId, adSetId, adIds },
        complete: Boolean(adSetId) && adIds.length > 0,
      };
    },

    async updateCampaign(ctx, accountId, ids: ChannelCampaignIds, patch: ChannelCampaignPatch) {
      assertCustomer(accountId);
      assertNumeric(ids.campaignId);
      const resourceName = `customers/${accountId}/campaigns/${ids.campaignId}`;
      const operations: Operation[] = [];
      const update: Json = { resourceName };
      const mask: string[] = [];
      if (patch.name !== undefined) {
        update.name = patch.name;
        mask.push('name');
      }
      if (patch.endAt !== undefined) {
        // In the mask but left out = cleared: the campaign runs without an end date.
        if (patch.endAt) update.endDateTime = googleDateTime(patch.endAt);
        mask.push('end_date_time');
      }
      if (mask.length)
        operations.push({ campaignOperation: { update, updateMask: mask.join(',') } });
      if (patch.dailyBudgetMicros !== undefined) {
        const [row] = await query(
          ctx.accessToken,
          accountId,
          `SELECT campaign.campaign_budget FROM campaign WHERE campaign.id = ${ids.campaignId}`,
        );
        const budget = row && isRecord(row.campaign) ? asString(row.campaign.campaignBudget) : null;
        if (!budget) throw new ChannelError('not_found', 'google campaign budget not found');
        operations.push({
          campaignBudgetOperation: {
            update: { resourceName: budget, amountMicros: patch.dailyBudgetMicros },
            updateMask: 'amount_micros',
          },
        });
      }
      await mutate(ctx, accountId, operations);
      // Targeting and keywords: each change on its own (partial failure), so one bad keyword
      // does not hold back the rest. Ad text stays as approved: a new ad would be reviewed again.
      if (patch.google) {
        const { adds, removes } = await targetingDiff(ctx, accountId, ids, patch.google);
        // A partial failure of the additions throws here, so nothing is removed after it.
        await mutate(ctx, accountId, adds, true);
        await mutate(ctx, accountId, removes, true);
      }
    },

    async setStatus(ctx, accountId, ids, status) {
      assertCustomer(accountId);
      assertNumeric(ids.campaignId);
      await mutate(ctx, accountId, [
        {
          campaignOperation: {
            update: {
              resourceName: `customers/${accountId}/campaigns/${ids.campaignId}`,
              status: status === 'active' ? 'ENABLED' : 'PAUSED',
            },
            updateMask: 'status',
          },
        },
      ]);
    },

    async stopCampaign(ctx, accountId, ids) {
      assertCustomer(accountId);
      assertNumeric(ids.campaignId);
      await mutate(ctx, accountId, [
        { campaignOperation: { remove: `customers/${accountId}/campaigns/${ids.campaignId}` } },
      ]);
    },

    async readCampaigns(ctx, accountId, campaignIds) {
      assertCustomer(accountId);
      if (campaignIds.length === 0) return [];
      campaignIds.forEach(assertNumeric);
      const list = campaignIds.join(', ');
      const campaigns = await query(
        ctx.accessToken,
        accountId,
        `SELECT campaign.id, campaign.status, campaign.end_date_time, campaign_budget.amount_micros FROM campaign WHERE campaign.id IN (${list})`,
      );
      const ads = await query(
        ctx.accessToken,
        accountId,
        `SELECT campaign.id, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, ad_group_ad.policy_summary.policy_topic_entries FROM ad_group_ad WHERE campaign.id IN (${list}) AND ad_group_ad.status != 'REMOVED'`,
      );
      return campaigns.flatMap((row): ChannelCampaignState[] => {
        const campaign = isRecord(row.campaign) ? row.campaign : {};
        const budget = isRecord(row.campaignBudget) ? row.campaignBudget : {};
        const campaignId = asString(campaign.id);
        if (!campaignId) return [];
        const status = asString(campaign.status);
        const own = ads
          .filter((ad) => isRecord(ad.campaign) && asString(ad.campaign.id) === campaignId)
          .map((ad) => (isRecord(ad.adGroupAd) ? ad.adGroupAd : {}));
        // Security fixes M2: a missing budget or an unreadable end date is a read error.
        const amount = GOOGLE_BUDGET_READ.safeParse(budget.amountMicros);
        const endAt = parseGoogleDateTime(campaign.endDateTime);
        const readError = !status
          ? 'campaign status missing'
          : !amount.success
            ? 'campaign budget missing'
            : campaign.endDateTime && !endAt && !isOpenEndedGoogleDateTime(campaign.endDateTime)
              ? 'end date not understood'
              : null;
        return [
          {
            campaignId,
            status: status === 'REMOVED' ? 'removed' : status === 'ENABLED' ? 'active' : 'paused',
            review: googleReview(own),
            dailyBudgetMicros: amount.success ? Number(amount.data) : 0,
            endAt,
            ...(readError ? { readError } : {}),
          },
        ];
      });
    },

    async readInsights(ctx, accountId, { campaignIds, date }) {
      assertCustomer(accountId);
      assertDate(date);
      if (campaignIds.length === 0) return [];
      campaignIds.forEach(assertNumeric);
      const rows = await query(
        ctx.accessToken,
        accountId,
        `SELECT campaign.id, customer.currency_code, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE segments.date = '${date}' AND campaign.id IN (${campaignIds.join(', ')})`,
      );
      const merged = new Map<string, ChannelInsightRow>();
      for (const row of rows) {
        const campaignId = isRecord(row.campaign) ? asString(row.campaign.id) : null;
        const metrics = isRecord(row.metrics) ? row.metrics : {};
        if (!campaignId) continue;
        const currency = isRecord(row.customer) ? asString(row.customer.currencyCode) : null;
        const current = merged.get(campaignId) ?? {
          campaignId,
          date,
          placement: 'google' as const,
          impressions: 0,
          clicks: 0,
          spendMicros: 0,
          conversions: 0,
          currency,
        };
        if (current.currency !== currency) current.currency = 'MIXED';
        current.impressions += toCount(metrics.impressions);
        current.clicks += toCount(metrics.clicks);
        current.spendMicros += toCount(metrics.costMicros);
        // Conversions are a double (fractional with data-driven attribution): whole ones here.
        current.conversions += Math.round(Number(metrics.conversions ?? 0)) || 0;
        merged.set(campaignId, current);
      }
      return [...merged.values()];
    },

    async readAccountSpend(ctx, accountId, date) {
      assertCustomer(accountId);
      assertDate(date);
      const rows = await query(
        ctx.accessToken,
        accountId,
        `SELECT metrics.cost_micros FROM customer WHERE segments.date = '${date}'`,
      );
      return rows.reduce(
        (sum, row) => sum + toCount(isRecord(row.metrics) ? row.metrics.costMicros : 0),
        0,
      );
    },

    async revokeToken(tokens) {
      // Revoking the refresh token ends its access tokens too (OAuth 2.0 for web server apps).
      const response = await channelRequest(SocialChannel.Google, deps.fetch, REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken }).toString(),
      });
      if (response.status >= 400) throw tokenError(response.status, response.body);
    },

    async resolveTargets(ctx, accountId, input) {
      assertCustomer(accountId);
      const locations = await resolveLocations(ctx, accountId, input.locations);
      const languages = await resolveLanguages(ctx, accountId, input.languages);
      return tableResolver(locations, languages);
    },
  };
}
