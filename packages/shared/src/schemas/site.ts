import { z } from 'zod';

import { AD_SIZES } from '../constants/adSizes';
import { APP_RULES } from '../constants/apps';
import { INSTREAM_RULES } from '../constants/creativeRules';
import { MAX_SITE_INTERESTS } from '../constants/interests';
import { NATIVE_UNIT_RULES } from '../constants/native';
import { TARGETING_LANGUAGES } from '../constants/targeting';
import {
  AdUnitStatusSchema,
  InstreamPosition,
  InstreamPositionSchema,
  NativeLabel,
  NativeLabelSchema,
  NativeLayout,
  NativeLayoutSchema,
  NoFillBehaviorSchema,
  PlacementLabelSchema,
  VideoPlacement,
  VideoPlacementSchema,
} from '../enums/adUnit';
import { AdFormatSchema } from '../enums/ad';
import {
  AppPlatformSchema,
  AppStoreStatusSchema,
  SiteKindSchema,
  SiteRejectionReasonSchema,
  SiteStatusSchema,
  VerificationMethodSchema,
  WebVerificationMethodSchema,
} from '../enums/site';
import { sanitiseNativeCss } from '../native/css';
import { domainSchema, interestSlugSchema } from './common';
import { paginationQuerySchema } from './pagination';

const categorySlug = z
  .string()
  .trim()
  .regex(/^[a-z0-9-]{2,60}$/, 'Choose a category');
const languageCode = z.enum(
  TARGETING_LANGUAGES.map((language) => language.code) as [string, ...string[]],
);
/**
 * Interests a publisher sets by hand for a site or ad unit (INT-01, plan 14 I7). They win over the
 * automatic page match. Empty = automatic.
 */
export const handSetInterestsSchema = z
  .array(interestSlugSchema)
  .max(MAX_SITE_INTERESTS, `Choose at most ${String(MAX_SITE_INTERESTS)} interests`)
  .refine((list) => new Set(list).size === list.length, 'Each interest once');

// --- PUB-01: websites ---

export const createSiteRequestSchema = z
  .strictObject({
    domain: domainSchema,
    name: z.string().trim().min(2, 'Enter a site name').max(100),
    primaryCategory: categorySlug,
    secondaryCategory: categorySlug.optional(),
    language: languageCode,
    monthlyVisitors: z.number().int().min(0).max(10_000_000_000).optional(),
    description: z.string().trim().max(1_000).optional(),
  })
  .refine((value) => value.secondaryCategory !== value.primaryCategory, {
    path: ['secondaryCategory'],
    message: 'Choose a different second category',
  });
export type CreateSiteRequest = z.input<typeof createSiteRequestSchema>;

export const updateSiteRequestSchema = z
  .strictObject({
    name: z.string().trim().min(2).max(100),
    primaryCategory: categorySlug,
    secondaryCategory: categorySlug.nullable(),
    language: languageCode,
    monthlyVisitors: z.number().int().min(0).max(10_000_000_000).nullable(),
    description: z.string().trim().max(1_000).nullable(),
    interests: handSetInterestsSchema,
  })
  .partial();
export type UpdateSiteRequest = z.input<typeof updateSiteRequestSchema>;

/** Websites verify with a meta tag, an HTML file or a DNS record; apps only through app-ads.txt. */
export const verifySiteRequestSchema = z.strictObject({ method: WebVerificationMethodSchema });

/** PUB-05: brand safety controls of one site. */
export const siteCategoryRulesRequestSchema = z.strictObject({
  /** Normal categories the publisher blocks. */
  blocked: z.array(categorySlug).max(100),
  /** Sensitive categories the publisher allows (all others stay blocked). */
  allowedSensitive: z.array(categorySlug).max(100),
  /** Advertiser landing-page domains that never show on this site. */
  blockedAdvertiserDomains: z.array(domainSchema).max(500),
});
export type SiteCategoryRulesRequest = z.input<typeof siteCategoryRulesRequestSchema>;

/**
 * The store details of an app (plan 15 P2), for the publisher and admins. The app keys are not
 * here: only the publisher's own app page has them (`appInfoSchema`).
 */
export const appDetailsSchema = z.object({
  platform: AppPlatformSchema,
  /** Android: the package name. iOS: the numeric App Store id. */
  storeId: z.string(),
  /** Android: the package name. iOS: the bundle id from the store (null until read). */
  bundleId: z.string().nullable(),
  storeUrl: z.string(),
  /** Our copy of the store icon (128×128 PNG), never the store's own URL. */
  iconUrl: z.string().nullable(),
  developerName: z.string().nullable(),
  developerUrl: z.string().nullable(),
  /** The store's genre as written there. */
  storeGenre: z.string().nullable(),
  storeStatus: AppStoreStatusSchema,
  lastLookupAt: z.string().nullable(),
  /** Device location for targeting (plan 15 R9), only with the person's consent. */
  shareLocation: z.boolean(),
});
export type AppDetails = z.infer<typeof appDetailsSchema>;

export const siteSchema = z.object({
  id: z.string(),
  publicId: z.string(),
  /** `web` for websites, `app` for apps (plan 15 P1). */
  kind: SiteKindSchema,
  /**
   * Websites: the domain. Apps: the developer domain from the store listing (where app-ads.txt
   * is checked), or empty while it is not known (P9).
   */
  domain: z.string(),
  name: z.string(),
  primaryCategory: z.string(),
  secondaryCategory: z.string().nullable(),
  language: z.string(),
  monthlyVisitors: z.number().nullable(),
  description: z.string().nullable(),
  status: SiteStatusSchema,
  rejection: z
    .object({ reason: SiteRejectionReasonSchema, note: z.string().nullable() })
    .nullable(),
  verification: z.object({
    token: z.string(),
    method: VerificationMethodSchema.nullable(),
    verifiedAt: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    lastCheckOk: z.boolean().nullable(),
    failingSince: z.string().nullable(),
    /** What to add, for each method. */
    instructions: z.object({
      metaTag: z.string(),
      htmlFileUrl: z.string(),
      htmlFileContent: z.string(),
      dnsTxtName: z.string(),
      dnsTxtValue: z.string(),
    }),
  }),
  adsTxt: z.object({
    status: z.enum(['unknown', 'found', 'missing', 'error']),
    lastCheckedAt: z.string().nullable(),
    line: z.string(),
  }),
  categoryRules: z.object({ blocked: z.array(z.string()), allowedSensitive: z.array(z.string()) }),
  blockedAdvertiserDomains: z.array(z.string()),
  /** Hand-set interests (empty = automatic from the site's categories and each page's topic). */
  interests: z.array(z.string()),
  lastImpressionAt: z.string().nullable(),
  approvedAt: z.string().nullable(),
  createdAt: z.string(),
  adUnitCount: z.number(),
  /** Apps only (null for websites). */
  app: appDetailsSchema.nullable(),
});
export type SiteInfo = z.infer<typeof siteSchema>;

export const verificationResultSchema = z.object({
  ok: z.boolean(),
  method: VerificationMethodSchema,
  /** Why it failed, in plain words. */
  message: z.string(),
  site: siteSchema,
});
export type VerificationResult = z.infer<typeof verificationResultSchema>;

// --- PUB-04: ad units ---

const sizeKey = z.enum(AD_SIZES.map((size) => size.key) as [string, ...string[]]);

/**
 * Interstitial settings of an app unit (plan 15 U3): full screen, at most one every
 * `minIntervalSeconds`. Banner (the four app-only sizes) or video units only.
 */
export const interstitialUnitConfigSchema = z.strictObject({
  minIntervalSeconds: z
    .number()
    .int()
    .min(
      APP_RULES.interstitialMinIntervalSeconds,
      `At least ${String(APP_RULES.interstitialMinIntervalSeconds)} seconds`,
    )
    .max(
      APP_RULES.interstitialMaxIntervalSeconds,
      `At most ${String(APP_RULES.interstitialMaxIntervalSeconds)} seconds`,
    )
    .default(APP_RULES.interstitialDefaultIntervalSeconds),
});
export type InterstitialUnitConfig = z.output<typeof interstitialUnitConfigSchema>;

/**
 * Native unit settings (NAT-02, plan 14 N7). The CSS is checked and re-written by
 * `sanitiseNativeCss` (N8): the output of this schema is the clean CSS, never the input.
 */
export const nativeUnitConfigSchema = z
  .strictObject({
    layout: NativeLayoutSchema,
    /** Ads in the unit, 1–4. Left out: 1, or 4 for content recommendation. */
    count: z
      .number()
      .int()
      .min(NATIVE_UNIT_RULES.minCount, `At least ${String(NATIVE_UNIT_RULES.minCount)}`)
      .max(NATIVE_UNIT_RULES.maxCount, `At most ${String(NATIVE_UNIT_RULES.maxCount)}`)
      .optional(),
    label: NativeLabelSchema.default(NativeLabel.Sponsored),
    /** Heading over the ads, for example "From around the web" (content recommendation). */
    title: z
      .string()
      .trim()
      .max(NATIVE_UNIT_RULES.titleMax, `At most ${String(NATIVE_UNIT_RULES.titleMax)} characters`)
      .refine(
        // eslint-disable-next-line no-control-regex -- control characters are refused
        (value) => !/[<>\u0000-\u001F\u007F]/.test(value),
        'Remove < > and control characters',
      )
      .nullable()
      .optional(),
    css: z
      .string()
      .max(NATIVE_UNIT_RULES.cssMax, `At most ${String(NATIVE_UNIT_RULES.cssMax)} characters`)
      .transform((value, ctx) => {
        const result = sanitiseNativeCss(value);
        for (const message of result.errors) ctx.addIssue({ code: 'custom', message });
        return result.errors.length > 0 ? z.NEVER : result.css;
      })
      .nullable()
      .optional(),
  })
  .transform((value) => ({
    layout: value.layout,
    count:
      value.count ??
      (value.layout === NativeLayout.ContentRecommendation
        ? NATIVE_UNIT_RULES.defaultRecommendationCount
        : NATIVE_UNIT_RULES.defaultCount),
    label: value.label,
    title: value.title ? value.title : null,
    css: value.css ? value.css : null,
  }));
export type NativeUnitConfigInput = z.input<typeof nativeUnitConfigSchema>;
export type NativeUnitConfig = z.output<typeof nativeUnitConfigSchema>;

/**
 * Video unit settings (VST-01, plan 14 V1). Outstream units need none (left out = outstream).
 * In-stream units get a position, the skip time (null = cannot be skipped) and the longest ad;
 * null in the other fields means "not given", so the schema accepts its own output (the web form
 * sends parsed values);
 * the defaults are pre-roll, skip after 5 s and 30 s. Only in-stream units take those three.
 */
export const videoUnitConfigSchema = z
  .strictObject({
    placement: VideoPlacementSchema,
    position: InstreamPositionSchema.nullable().optional(),
    skipAfterSeconds: z
      .number()
      .int()
      .min(INSTREAM_RULES.minSkipAfterSeconds, 'At least 0 seconds')
      .max(
        INSTREAM_RULES.maxSkipAfterSeconds,
        `At most ${String(INSTREAM_RULES.maxSkipAfterSeconds)} seconds`,
      )
      .nullable()
      .optional(),
    maxDurationSeconds: z
      .number()
      .int()
      .min(
        INSTREAM_RULES.minMaxDurationSeconds,
        `At least ${String(INSTREAM_RULES.minMaxDurationSeconds)} seconds`,
      )
      .max(
        INSTREAM_RULES.maxMaxDurationSeconds,
        `At most ${String(INSTREAM_RULES.maxMaxDurationSeconds)} seconds`,
      )
      .nullable()
      .optional(),
  })
  .refine(
    (value) =>
      value.placement === VideoPlacement.Instream ||
      ([value.position, value.skipAfterSeconds, value.maxDurationSeconds] as unknown[]).every(
        (field) => field === undefined || field === null,
      ),
    { path: ['placement'], message: 'Only in-stream units have a position, skip and length' },
  )
  .transform((value) =>
    value.placement === VideoPlacement.Instream
      ? {
          placement: VideoPlacement.Instream,
          position: value.position ?? InstreamPosition.PreRoll,
          skipAfterSeconds:
            value.skipAfterSeconds === undefined
              ? INSTREAM_RULES.defaultSkipAfterSeconds
              : value.skipAfterSeconds,
          maxDurationSeconds: value.maxDurationSeconds ?? INSTREAM_RULES.defaultMaxDurationSeconds,
        }
      : {
          placement: VideoPlacement.Outstream,
          position: null,
          skipAfterSeconds: null,
          maxDurationSeconds: null,
        },
  );
export type VideoUnitConfigInput = z.input<typeof videoUnitConfigSchema>;
export type VideoUnitConfig = z.output<typeof videoUnitConfigSchema>;

export const adUnitRequestSchema = z
  .strictObject({
    name: z.string().trim().min(2, 'Enter a name').max(100),
    format: AdFormatSchema,
    /** Standard sizes like '300x250' (banner only; several = responsive). */
    sizes: z.array(sizeKey).max(10).default([]),
    placement: PlacementLabelSchema,
    noFill: z
      .strictObject({
        behavior: NoFillBehaviorSchema,
        fallbackHtml: z.string().max(10_000).optional(),
      })
      .default({ behavior: 'collapse' }),
    /** Hand-set interests; left out = unchanged on edit, empty on create. */
    interests: handSetInterestsSchema.optional(),
    /** Native units only (NAT-02). */
    native: nativeUnitConfigSchema.optional(),
    /** Video units only (VST-01); left out = outstream. The placement cannot change on edit. */
    video: videoUnitConfigSchema.optional(),
    /**
     * App units only (plan 15 U3): full screen. Banner interstitials get the four app-only sizes
     * (sizes may be left out); video interstitials play full screen. Fixed after creation.
     */
    interstitial: interstitialUnitConfigSchema.nullable().optional(),
  })
  .refine((value) => value.format !== 'native' || !value.interstitial, {
    path: ['interstitial'],
    message: 'Native units cannot be interstitials',
  })
  .refine((value) => value.format !== 'banner' || value.sizes.length > 0 || !!value.interstitial, {
    path: ['sizes'],
    message: 'Choose at least one size',
  })
  .refine((value) => value.format === 'banner' || value.sizes.length === 0, {
    path: ['sizes'],
    message: 'Only banner units have fixed sizes',
  })
  .refine((value) => value.format !== 'native' || value.native !== undefined, {
    path: ['native'],
    message: 'Choose a layout',
  })
  .refine((value) => value.format === 'native' || value.native === undefined, {
    path: ['native'],
    message: 'Only native units have native settings',
  })
  .refine((value) => value.format === 'video' || value.video === undefined, {
    path: ['video'],
    message: 'Only video units have video settings',
  })
  .refine(
    (value) =>
      value.noFill.behavior !== 'fallback_html' || Boolean(value.noFill.fallbackHtml?.trim()),
    { path: ['noFill', 'fallbackHtml'], message: 'Enter the fallback HTML' },
  );
export type AdUnitRequest = z.input<typeof adUnitRequestSchema>;

export const adUnitStatusRequestSchema = z.strictObject({ status: AdUnitStatusSchema });

export const adUnitSchema = z.object({
  id: z.string(),
  siteId: z.string(),
  publicId: z.string(),
  name: z.string(),
  format: AdFormatSchema,
  sizes: z.array(z.string()),
  placement: PlacementLabelSchema,
  noFill: z.object({ behavior: NoFillBehaviorSchema, fallbackHtml: z.string().nullable() }),
  status: AdUnitStatusSchema,
  /** Hand-set interests (empty = the site's, or automatic). */
  interests: z.array(z.string()),
  /** Native units only; null for banner and video. */
  native: z
    .object({
      layout: NativeLayoutSchema,
      count: z.number(),
      label: NativeLabelSchema,
      title: z.string().nullable(),
      css: z.string().nullable(),
    })
    .nullable(),
  /**
   * Video units only (null for banner and native): where the video plays and, for in-stream
   * units, the position, skip time (null = cannot be skipped) and longest ad.
   */
  video: z
    .object({
      placement: VideoPlacementSchema,
      position: InstreamPositionSchema.nullable(),
      skipAfterSeconds: z.number().nullable(),
      maxDurationSeconds: z.number().nullable(),
    })
    .nullable(),
  /** App interstitial units only (plan 15 U3); null for every other unit. */
  interstitial: z.object({ minIntervalSeconds: z.number() }).nullable(),
  lastImpressionAt: z.string().nullable(),
  createdAt: z.string(),
  /**
   * What the publisher copies (plan 15 U8): the tag for websites, or the SDK snippets for apps
   * (Gradle and Kotlin for Android, Swift Package Manager or CocoaPods and Swift for iOS). The app
   * key is not in the snippets; it is on the app page.
   */
  code: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('web'),
      siteScript: z.string(),
      unitDiv: z.string(),
      testUrl: z.string(),
      /**
       * In-stream units only (VST-02): the VAST tag URL for the player, without the page URL and
       * cache buster the player adds (`&url=…&cb=…`). Add `&test=1` for the test video.
       */
      vastUrl: z.string().nullable(),
    }),
    z.object({
      kind: z.literal('app'),
      platform: AppPlatformSchema,
      gradle: z.string(),
      kotlinInit: z.string(),
      kotlinUnit: z.string(),
      spm: z.string(),
      podfile: z.string(),
      swiftInit: z.string(),
      swiftUnit: z.string(),
    }),
  ]),
});
export type AdUnitInfo = z.infer<typeof adUnitSchema>;
export type WebUnitCode = Extract<AdUnitInfo['code'], { kind: 'web' }>;
export type AppUnitCode = Extract<AdUnitInfo['code'], { kind: 'app' }>;

// --- PUB-03 / ADM-03: admin ---

export const adminSiteListQuerySchema = paginationQuerySchema.extend({
  status: SiteStatusSchema.optional(),
  /** Websites or apps (plan 15 P10); left out = both. */
  kind: SiteKindSchema.optional(),
  publisherId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});

export const rejectSiteRequestSchema = z.strictObject({
  reason: SiteRejectionReasonSchema,
  note: z.string().trim().max(2_000).optional(),
});
export const blockSiteRequestSchema = z.strictObject({
  reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(2_000),
});
export const changeSiteCategoryRequestSchema = z.strictObject({
  primaryCategory: categorySlug,
  secondaryCategory: categorySlug.nullable(),
});

export const SITE_REJECTION_REASON_LABELS = {
  low_quality_content: 'Low-quality content',
  policy_violation: 'Breaks our content policy',
  not_enough_content: 'Not enough original content yet',
  ownership_issue: 'Ownership could not be confirmed',
  other: 'Other',
} as const;

// --- ADM-06: categories ---

export const categorySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  sensitive: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number(),
});
export type CategoryInfo = z.infer<typeof categorySchema>;

export const createCategoryRequestSchema = z.strictObject({
  name: z.string().trim().min(2, 'Enter a name').max(60),
  sensitive: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
});
export const updateCategoryRequestSchema = z
  .strictObject({
    name: z.string().trim().min(2).max(60),
    sensitive: z.boolean(),
    active: z.boolean(),
    sortOrder: z.number().int().min(0).max(100_000),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update');
