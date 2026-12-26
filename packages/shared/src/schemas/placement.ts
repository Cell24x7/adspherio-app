import { z } from 'zod';

import { objectIdSchema } from './common';

/**
 * Placement rules (plan 18): the super admin decides where a campaign may show and how much,
 * on top of the automatic auction. One rule set per campaign:
 * - `sites`: everywhere (`all`), only on the chosen sites (`only`), or not on them (`except`).
 *   It narrows the advertiser's own site choice; it never widens it.
 * - `shares`: a fixed share of a site's ad requests (optionally one ad unit of it) that this
 *   campaign takes first whenever it can show there. The shares of one site (or unit) add up to
 *   at most 100%; the rest goes to the auction as before.
 * - `caps`: the most impressions a day (IST) this campaign may get on a site.
 */
export const PLACEMENT_SITE_MODES = ['all', 'only', 'except'] as const;
export const PlacementSiteModeSchema = z.enum(PLACEMENT_SITE_MODES);
export type PlacementSiteMode = z.infer<typeof PlacementSiteModeSchema>;

export const placementShareSchema = z.strictObject({
  siteId: objectIdSchema,
  /** One ad unit of the site, or null for every unit of it. */
  unitId: objectIdSchema.nullable().default(null),
  /** Whole percent of the site's (or unit's) ad requests, 1–100. */
  percent: z.number().int().min(1, 'At least 1%').max(100, 'At most 100%'),
});
export type PlacementShare = z.infer<typeof placementShareSchema>;

export const placementCapSchema = z.strictObject({
  siteId: objectIdSchema,
  dailyImpressions: z.number().int().min(1, 'At least 1 a day').max(100_000_000, 'Too many'),
});
export type PlacementCap = z.infer<typeof placementCapSchema>;

export const placementRequestSchema = z
  .strictObject({
    sites: z.strictObject({
      mode: PlacementSiteModeSchema.default('all'),
      siteIds: z.array(objectIdSchema).max(500).default([]),
    }),
    shares: z.array(placementShareSchema).max(200).default([]),
    caps: z.array(placementCapSchema).max(500).default([]),
    note: z.string().trim().max(500).optional(),
  })
  .refine((value) => value.sites.mode === 'all' || value.sites.siteIds.length > 0, {
    path: ['sites', 'siteIds'],
    message: 'Choose at least one website',
  });
export type PlacementRequest = z.input<typeof placementRequestSchema>;

/** A site or unit as the placement screens show it. */
export const placementSiteRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  domain: z.string().nullable(),
});

export const placementInfoSchema = z.object({
  campaignId: z.string(),
  campaignName: z.string(),
  advertiserId: z.string(),
  advertiserName: z.string(),
  campaignStatus: z.string(),
  sites: z.object({
    mode: PlacementSiteModeSchema,
    siteIds: z.array(z.string()),
    /** The same sites with names, in `siteIds` order. */
    siteRefs: z.array(placementSiteRefSchema),
  }),
  shares: z.array(
    z.object({
      siteId: z.string(),
      siteName: z.string(),
      unitId: z.string().nullable(),
      unitName: z.string().nullable(),
      percent: z.number(),
    }),
  ),
  caps: z.array(
    z.object({
      siteId: z.string(),
      siteName: z.string(),
      dailyImpressions: z.number(),
      /** Impressions on that site today (IST), from the live counters; null when unknown. */
      todayImpressions: z.number().nullable(),
    }),
  ),
  note: z.string().nullable(),
  /** False while the campaign has no rules (everything automatic). */
  hasRules: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type PlacementInfo = z.infer<typeof placementInfoSchema>;

/** Admin → a site: the fixed shares on it, so the admin sees what is left for the auction. */
export const sitePlacementsSchema = z.object({
  siteId: z.string(),
  shares: z.array(
    z.object({
      campaignId: z.string(),
      campaignName: z.string(),
      advertiserName: z.string(),
      unitId: z.string().nullable(),
      unitName: z.string().nullable(),
      percent: z.number(),
    }),
  ),
  /** Share of the whole site (unit = null) still free for the auction, 0–100. */
  freePercent: z.number(),
});
export type SitePlacements = z.infer<typeof sitePlacementsSchema>;

export const placementListQuerySchema = z.strictObject({
  siteId: objectIdSchema.optional(),
});
