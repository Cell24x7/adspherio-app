import { z } from 'zod';

import { AD_SIZES } from '../constants/adSizes';
import { MAX_SITE_INTERESTS } from '../constants/interests';
import { TARGETING_LANGUAGES } from '../constants/targeting';
import { AdUnitStatusSchema, NoFillBehaviorSchema, PlacementLabelSchema } from '../enums/adUnit';
import { AdFormatSchema } from '../enums/ad';
import {
  SiteRejectionReasonSchema,
  SiteStatusSchema,
  VerificationMethodSchema,
} from '../enums/site';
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

export const verifySiteRequestSchema = z.strictObject({ method: VerificationMethodSchema });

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

export const siteSchema = z.object({
  id: z.string(),
  publicId: z.string(),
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
  })
  .refine((value) => value.format !== 'banner' || value.sizes.length > 0, {
    path: ['sizes'],
    message: 'Choose at least one size',
  })
  .refine((value) => value.format !== 'video' || value.sizes.length === 0, {
    path: ['sizes'],
    message: 'Video units have no fixed size',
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
  lastImpressionAt: z.string().nullable(),
  createdAt: z.string(),
  code: z.object({ siteScript: z.string(), unitDiv: z.string(), testUrl: z.string() }),
});
export type AdUnitInfo = z.infer<typeof adUnitSchema>;

// --- PUB-03 / ADM-03: admin ---

export const adminSiteListQuerySchema = paginationQuerySchema.extend({
  status: SiteStatusSchema.optional(),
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
