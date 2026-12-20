/**
 * Admin-editable settings (ADM-05). One schema per group; the API validates saves with them and
 * fills in defaults for fields added after the group was first saved.
 */
import { z } from 'zod';

import { BANNER_RULES, VIDEO_RULES } from '../constants/creativeRules';
import { DEFAULT_SETTINGS } from '../constants/defaults';
import { NATIVE_RULES } from '../constants/native';
import { stateByCode } from '../constants/indianStates';
import { gstinSchema, panSchema, pincodeSchema } from './common';

/** ₹1 crore: the highest conversion value cap an admin can set. */
export const MAX_CONVERSION_VALUE_PAISE = 1_00_00_000_00;

const money = (min = 0) => z.number().int().min(min).max(Number.MAX_SAFE_INTEGER);
const bps = z.number().int().min(0).max(10_000);
const count = (min: number, max: number) => z.number().int().min(min).max(max);

export const businessSettingsSchema = z
  .object({
    commissionBps: bps.default(DEFAULT_SETTINGS.commissionBps),
    gstRateBps: bps.default(DEFAULT_SETTINGS.gstRateBps),
    minTopupPaise: money(100).default(DEFAULT_SETTINGS.minTopupPaise),
    /** Largest single top-up (Razorpay and risk limit). */
    maxTopupPaise: money(100).default(10_00_000_00),
    minCampaignBudgetPaise: money(1).default(DEFAULT_SETTINGS.minCampaignBudgetPaise),
    minDailyBudgetPaise: money(1).default(DEFAULT_SETTINGS.minDailyBudgetPaise),
    floorBannerCpmPaise: money(1).default(DEFAULT_SETTINGS.floorBannerCpmPaise),
    floorBannerCpcPaise: money(1).default(DEFAULT_SETTINGS.floorBannerCpcPaise),
    floorVideoCpmPaise: money(1).default(DEFAULT_SETTINGS.floorVideoCpmPaise),
    floorCpvPaise: money(1).default(DEFAULT_SETTINGS.floorCpvPaise),
    /** Native ads (NAT-01, plan 14 N5). */
    floorNativeCpmPaise: money(1).default(DEFAULT_SETTINGS.floorNativeCpmPaise),
    floorNativeCpcPaise: money(1).default(DEFAULT_SETTINGS.floorNativeCpcPaise),
    cpvViewSeconds: count(1, 60).default(DEFAULT_SETTINGS.cpvViewSeconds),
    viewabilityMinVisiblePercent: count(1, 100).default(
      DEFAULT_SETTINGS.viewabilityMinVisiblePercent,
    ),
    viewabilityBannerMs: count(100, 10_000).default(DEFAULT_SETTINGS.viewabilityBannerMs),
    viewabilityVideoMs: count(100, 10_000).default(DEFAULT_SETTINGS.viewabilityVideoMs),
    skipAfterSeconds: count(0, 60).default(VIDEO_RULES.defaultSkipAfterSeconds),
    bannerMaxBytes: count(1_024, BANNER_RULES.hardMaxBytes).default(BANNER_RULES.defaultMaxBytes),
    videoMaxBytes: count(1_024 * 1_024, VIDEO_RULES.hardMaxBytes).default(
      VIDEO_RULES.defaultMaxBytes,
    ),
    videoMaxDurationSeconds: count(VIDEO_RULES.minDurationSeconds, 300).default(
      VIDEO_RULES.defaultMaxDurationSeconds,
    ),
    /** Largest native image (main, square and logo), at most 500 KB (plan 14 N4). */
    nativeImageMaxBytes: count(1_024, NATIVE_RULES.hardMaxBytes).default(
      NATIVE_RULES.defaultMaxBytes,
    ),
    payoutThresholdPaise: money(0).default(DEFAULT_SETTINGS.payoutThresholdPaise),
    payoutDayOfMonth: count(1, 28).default(DEFAULT_SETTINGS.payoutDayOfMonth),
    earningsHoldDays: count(0, 90).default(DEFAULT_SETTINGS.earningsHoldDays),
    /** TDS on publisher payouts. Confirm with your CA. Empty = not set yet. */
    tdsBps: bps.nullable().default(null),
    rawEventRetentionDays: count(7, 730).default(DEFAULT_SETTINGS.rawEventRetentionDays),
    /** "Advertise with Adspherio" in empty `blank` units (SRV-07). */
    houseAdsEnabled: z.boolean().default(true),
    /** Starting click rate for CPC ranking (SRV-02), 50 = 0.5%. */
    defaultCtrBps: bps.default(50),
    /** Starting view rate for CPV ranking (SRV-02), 3000 = 30%. */
    defaultViewRateBps: bps.default(3_000),
    /** A conversion counts if it comes at most this many days after the ad click (CNV-02). */
    conversionClickWindowDays: count(1, 30).default(7),
    /**
     * Larger conversion values are capped to this and flagged (plan 12 C2). At most ₹1 crore, so
     * value × 10,000 micros stays far below Number.MAX_SAFE_INTEGER even when summed.
     */
    conversionMaxValuePaise: money(100).max(MAX_CONVERSION_VALUE_PAISE).default(10_00_000_00),
    /**
     * Interest targeting (INT-02, plan 14 S7). Off: campaigns cannot save a new interest list, and
     * campaigns that list interests do not serve at all (so no one pays for pages outside the
     * interests they chose); campaigns without interests serve as usual. The reach estimate of a
     * campaign that lists interests is zero while it is off. Page interests are still worked out
     * and recorded on events for reports.
     */
    interestTargetingEnabled: z.boolean().default(true),
    /**
     * Native ads (NAT-01, NAT-02, plan 14 S7). Off: new native campaigns and native ad units
     * cannot be made (create, duplicate, or a draft switched to native), and the ad server serves
     * no native ads: native units answer "no ad" with their own no-fill behaviour, test cards
     * included. Existing native campaigns, ads and units stay and can still be edited; they serve
     * again as soon as the switch is back on. Nothing is billed while it is off.
     */
    nativeAdsEnabled: z.boolean().default(true),
    /**
     * In-stream video (VST-01, plan 14 S7). Off: no new in-stream ad units, campaigns cannot newly
     * add the `instream` video placement (keeping a list that already has it is allowed, and new
     * campaigns start with outstream only), and `/ad/v1/vast` answers an empty VAST with the
     * reason `instream_disabled` for every request, test ones included. Existing in-stream units
     * and campaigns stay and can be edited; they serve again as soon as the switch is back on.
     * Outstream video is not affected.
     */
    instreamVideoEnabled: z.boolean().default(true),
    /**
     * Publisher apps and the SDKs (M13, plan 15 P15). Off (the default until the SDKs can be
     * downloaded): apps cannot be added and `/ad/v1/app/*` answers `apps_disabled` (the public
     * test ids still fill). Apps already added stay and can be edited.
     */
    appsEnabled: z.boolean().default(false),
    /**
     * AI assistant (M14, plan 16 A7). Off: the ad text writer and the targeting helper answer
     * 403 and no review notes are made. On without an API key the assistant runs in test mode
     * (fixed sample answers).
     */
    aiEnabled: z.boolean().default(true),
    /** AI requests (ad text and targeting) one account may make per IST day. 0 = none. */
    aiDailyRequestsPerAccount: count(0, 10_000).default(50),
    /**
     * Platform AI spend per IST month, in US cents (5,000 = $50). Reached: requests answer 429
     * and no review notes are made. Only the super admin may raise it.
     */
    aiMonthlyBudgetUsdCents: count(0, 100_000_000).default(5_000),
    /**
     * The most one account's AI use (its suggestions and the review notes on its ads) may cost
     * in an IST month, as a share of the monthly budget in basis points (2,000 = 20%). Reached:
     * that account's requests answer 429 and its ads get no review note until the next month.
     * Only the super admin may raise it.
     */
    aiAccountMonthlyShareBps: bps.default(2_000),
    /**
     * AI review notes made per account per IST day (separate from its own requests, so review
     * notes never use up an advertiser's suggestions). Beyond it the ad goes to review without a
     * note. 0 = none.
     */
    aiDailyReviewsPerAccount: count(0, 10_000).default(20),
    /**
     * Instagram, Facebook and Google ads (M15, plan 17 S2). Works only while the API's
     * `SOCIAL_ADS_ENABLED` is also on. Off: advertisers' social routes answer 404 and the social
     * jobs do nothing; admins see the setup page only. Social campaigns already made stay.
     */
    socialAdsEnabled: z.boolean().default(false),
    /**
     * New advertisers and publishers must open the link we email before they fill in their
     * profile. Off (the default until the sending domain is set up): they go straight to the
     * profile step; admins still approve every account, and the email shows as not verified.
     */
    emailVerificationRequired: z.boolean().default(false),
    /**
     * Adspherio's service fee on Instagram, Facebook and Google spend (plan 17 S9), charged from
     * the wallet with the spend: 1,500 = 15%. A campaign keeps the fee it was launched with.
     */
    socialServiceFeeBps: bps.default(1_500),
  })
  .refine((value) => value.maxTopupPaise >= value.minTopupPaise, {
    path: ['maxTopupPaise'],
    message: 'Must be at least the minimum top-up',
  })
  .refine((value) => value.minCampaignBudgetPaise >= value.minDailyBudgetPaise, {
    path: ['minCampaignBudgetPaise'],
    message: 'Must be at least the minimum daily budget',
  });
export type BusinessSettings = z.output<typeof businessSettingsSchema>;

export const companyAddressSchema = z.object({
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(2).max(100),
  stateCode: z
    .string()
    .trim()
    .toUpperCase()
    .refine((code) => stateByCode(code) !== undefined, 'Choose a state'),
  pincode: pincodeSchema,
});

export const companySettingsSchema = z
  .object({
    legalName: z.string().trim().min(2).max(200).default('Adspherio'),
    tradeName: z.string().trim().min(2).max(200).default('Adspherio'),
    address: companyAddressSchema.nullable().default(null),
    gstin: gstinSchema.nullable().default(null),
    pan: panSchema.nullable().default(null),
    /** INDIAN_STATES code of the registered office: decides CGST+SGST or IGST. */
    stateCode: z
      .string()
      .trim()
      .toUpperCase()
      .refine((code) => stateByCode(code) !== undefined, 'Choose a state')
      .nullable()
      .default(null),
    /** Services Accounting Code on invoices. Confirm with your CA. */
    sacCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'SAC codes have 6 digits')
      .nullable()
      .default(null),
    invoicePrefix: z
      .string()
      .trim()
      .regex(/^[A-Z0-9-]{1,10}$/, 'Capital letters, digits and dashes (max 10)')
      .default('ADS'),
    creditNotePrefix: z
      .string()
      .trim()
      .regex(/^[A-Z0-9-]{1,10}$/, 'Capital letters, digits and dashes (max 10)')
      .default('ADS-CN'),
    /** Billing contact printed on invoices. */
    email: z.email().nullable().default(null),
    phone: z.string().trim().min(5).max(20).nullable().default(null),
    /** Support contact in the panels and emails. Empty = the server's default. */
    supportEmail: z.email().nullable().default(null),
    supportPhone: z.string().trim().min(5).max(20).nullable().default(null),
  })
  .refine(
    (value) =>
      !value.gstin ||
      !value.stateCode ||
      stateByCode(value.stateCode)?.gstCode === value.gstin.slice(0, 2),
    {
      path: ['gstin'],
      message: 'The GSTIN state does not match the company state',
    },
  )
  .refine(
    (value) => !value.address || !value.stateCode || value.address.stateCode === value.stateCode,
    {
      path: ['stateCode'],
      message: 'Must be the state of the address',
    },
  );
export type CompanySettings = z.output<typeof companySettingsSchema>;

/** Invoices can be issued only when these are filled in (plan 04, M8). */
export function missingInvoiceDetails(company: CompanySettings): string[] {
  const missing: string[] = [];
  if (!company.address) missing.push('address');
  if (!company.gstin) missing.push('gstin');
  if (!company.stateCode) missing.push('stateCode');
  if (!company.sacCode) missing.push('sacCode');
  return missing;
}

export const fraudSettingsSchema = z.object({
  tokenTtlSeconds: count(60, 3_600).default(15 * 60),
  minClickDelayMs: count(0, 10_000).default(1_000),
  repeatClickWindowMinutes: count(1, 1_440).default(60),
  maxAdRequestsPerIpPerMinute: count(1, 10_000).default(60),
  maxClicksPerIpPerHour: count(1, 1_000).default(10),
  blockDatacenterIps: z.boolean().default(true),
  ctrAlertPercent: z.number().min(0.1).max(100).default(10),
  ivtAlertPercent: z.number().min(1).max(100).default(20),
  /** Apps (plan 15 F2): emulators get no paid ad and their events are invalid `emulator`. */
  blockEmulators: z.boolean().default(true),
  /** Apps (F4): off = rooted or jailbroken phones are only flagged (common among real users). */
  blockRootedDevices: z.boolean().default(false),
  /**
   * Apps (R16): an app event from another IP than the ad was served to is flagged; while this is
   * on it is still billed when the install matches (phones move between Wi-Fi and mobile data).
   */
  billAppIpMismatch: z.boolean().default(true),
  /** Apps (F3): ad requests per install per minute and clicks per install per hour. */
  maxAdRequestsPerInstallPerMinute: count(1, 10_000).default(30),
  maxClicksPerInstallPerHour: count(1, 1_000).default(10),
  /** Apps (F3): new install ids per IP per hour; high, as Indian mobile networks share IPs. */
  maxNewInstallsPerIpPerHour: count(1, 1_000_000).default(100),
});
export type FraudSettings = z.output<typeof fraudSettingsSchema>;

export const SETTINGS_SCHEMAS = {
  business: businessSettingsSchema,
  company: companySettingsSchema,
  fraud: fraudSettingsSchema,
} as const;
export type SettingKey = keyof typeof SETTINGS_SCHEMAS;
export const SETTING_KEY_LIST = Object.keys(SETTINGS_SCHEMAS) as SettingKey[];

export interface SettingsGroup<K extends SettingKey = SettingKey> {
  key: K;
  values: z.output<(typeof SETTINGS_SCHEMAS)[K]>;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

export const updateSettingsRequestSchema = z.strictObject({
  /** The version the edit started from; a newer saved version means someone else changed it (409). */
  version: z.number().int().min(1),
  values: z.record(z.string(), z.unknown()),
  note: z.string().trim().max(500).optional(),
});

/** Public values the web app needs before login (footer, signup). */
export const publicConfigSchema = z.object({
  supportEmail: z.string(),
  supportPhone: z.string(),
  termsVersion: z.string(),
  privacyVersion: z.string(),
  minTopupPaise: z.number(),
  gstRateBps: z.number(),
  /**
   * The plan 14 S7 switches, so the publisher's unit dialog can hide native and in-stream units
   * while they are off (the API refuses them anyway). Not secret.
   */
  nativeAdsEnabled: z.boolean(),
  instreamVideoEnabled: z.boolean(),
  /** Publisher apps (plan 15 P15): the panel shows "Apps" only while it is on. */
  appsEnabled: z.boolean(),
});
export type PublicConfig = z.infer<typeof publicConfigSchema>;
