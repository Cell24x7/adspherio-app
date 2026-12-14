/** Publisher apps (APP-01, plan 15 P1–P15). An app is a `sites` document with `kind: 'app'`. */
import { z } from 'zod';

import { CHILDREN_CATEGORY } from '../constants/apps';
import { TARGETING_LANGUAGES } from '../constants/targeting';
import { AppPlatformSchema, AppStoreStatusSchema } from '../enums/site';
import { domainSchema } from './common';
import { appDetailsSchema, handSetInterestsSchema, siteSchema } from './site';

const categorySlug = z
  .string()
  .trim()
  .regex(/^[a-z0-9-]{2,60}$/, 'Choose a category')
  .refine((slug) => slug !== CHILDREN_CATEGORY, 'Apps made for children are not accepted yet');
const languageCode = z.enum(
  TARGETING_LANGUAGES.map((language) => language.code) as [string, ...string[]],
);
/** A store link or id, read by `parseStoreUrl` (P6). */
const storeInput = z.string().trim().min(3, 'Paste the store link').max(500);
const appName = z.string().trim().min(2, 'Enter the app name').max(100);

/** "Look it up" before saving (P6): the store link or id. */
export const appLookupRequestSchema = z.strictObject({ store: storeInput });

/** What the store says about an app, before it is saved (P5, P6). */
export const appLookupPreviewSchema = z.object({
  platform: AppPlatformSchema,
  storeId: z.string(),
  storeUrl: z.string(),
  storeStatus: AppStoreStatusSchema,
  name: z.string().nullable(),
  bundleId: z.string().nullable(),
  /** The icon, re-encoded by us, as a `data:image/png;base64,…` URL (never the store's URL). */
  iconDataUrl: z.string().nullable(),
  developerName: z.string().nullable(),
  developerUrl: z.string().nullable(),
  /** Where app-ads.txt will be looked for (P7); null when the store lists no website. */
  developerDomain: z.string().nullable(),
  storeGenre: z.string().nullable(),
  suggestedCategory: z.string().nullable(),
  /** The store files it under a children's genre: it cannot be added (P8). */
  forChildren: z.boolean(),
  /** This publisher already added it. */
  alreadyAdded: z.boolean(),
});
export type AppLookupPreview = z.infer<typeof appLookupPreviewSchema>;

/**
 * Adds an app (P5–P8). The name, icon, bundle and developer website come from the store; `name`
 * is needed only when the store page cannot be read (P9). `forChildren: true` is refused (P8).
 */
export const createAppRequestSchema = z
  .strictObject({
    store: storeInput,
    name: appName.optional(),
    primaryCategory: categorySlug,
    secondaryCategory: categorySlug.optional(),
    language: languageCode,
    /** Monthly active users. */
    monthlyVisitors: z.number().int().min(0).max(10_000_000_000).optional(),
    description: z.string().trim().max(1_000).optional(),
    /** "Is this app made for children?" Yes is refused (P8). */
    forChildren: z.boolean(),
  })
  .refine((value) => !value.forChildren, {
    path: ['forChildren'],
    message: 'Apps made for children are not accepted yet',
  })
  .refine((value) => value.secondaryCategory !== value.primaryCategory, {
    path: ['secondaryCategory'],
    message: 'Choose a different second category',
  });
export type CreateAppRequest = z.input<typeof createAppRequestSchema>;

export const updateAppRequestSchema = z
  .strictObject({
    /** Only while the store page could not be read (P9); otherwise the store's name is kept. */
    name: appName,
    primaryCategory: categorySlug,
    secondaryCategory: categorySlug.nullable(),
    language: languageCode,
    monthlyVisitors: z.number().int().min(0).max(10_000_000_000).nullable(),
    description: z.string().trim().max(1_000).nullable(),
    interests: handSetInterestsSchema,
    /**
     * Device location for targeting (R9). The publisher must have the person's location consent
     * (F11); the SDK sends it only when the app already holds the location permission.
     */
    shareLocation: z.boolean(),
  })
  .partial();
export type UpdateAppRequest = z.input<typeof updateAppRequestSchema>;

/** One app key (R4): shown to the publisher, who puts it in the app. */
export const appKeySchema = z.object({
  id: z.string(),
  key: z.string(),
  createdAt: z.string(),
});
export type AppKeyInfo = z.infer<typeof appKeySchema>;

/** The publisher's own app: the site fields, the store details and the app keys. */
export const appInfoSchema = siteSchema.extend({
  app: appDetailsSchema,
  keys: z.array(appKeySchema),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

/** SDK versions seen in the last 7 days (R20). */
export const appSdkVersionsSchema = z.object({
  platform: AppPlatformSchema,
  latest: z.string(),
  minSupported: z.string(),
  versions: z.array(
    z.object({
      version: z.string(),
      requests: z.number(),
      lastSeen: z.string(),
      warning: z.enum(['none', 'update', 'unsupported']),
    }),
  ),
});
export type AppSdkVersions = z.infer<typeof appSdkVersionsSchema>;

/**
 * Admin fallback when the store page cannot be read (P9): the developer domain, audited with a
 * note saying how it was checked (security review L1).
 */
export const developerDomainRequestSchema = z.strictObject({
  domain: domainSchema,
  note: z
    .string()
    .trim()
    .min(10, 'Say how you checked the domain (at least 10 characters)')
    .max(500),
});
