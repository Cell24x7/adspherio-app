/**
 * Default business settings (task file section 0.3). Seeded into admin settings (ADM-05),
 * where they can be changed. Units are in every field name: Paise, Bps (1% = 100), Seconds,
 * Ms, Days.
 */
export const DEFAULT_SETTINGS = {
  commissionBps: 3_000,
  gstRateBps: 1_800,
  minTopupPaise: 50_000,
  minCampaignBudgetPaise: 1_00_000,
  minDailyBudgetPaise: 20_000,
  floorBannerCpmPaise: 1_500,
  floorBannerCpcPaise: 200,
  floorVideoCpmPaise: 4_000,
  floorCpvPaise: 50,
  /** Native ads (plan 14 N5): ₹20 CPM and ₹2.50 CPC. */
  floorNativeCpmPaise: 2_000,
  floorNativeCpcPaise: 250,
  cpvViewSeconds: 10,
  viewabilityMinVisiblePercent: 50,
  viewabilityBannerMs: 1_000,
  viewabilityVideoMs: 2_000,
  payoutThresholdPaise: 1_00_000,
  payoutDayOfMonth: 21,
  earningsHoldDays: 15,
  rawEventRetentionDays: 90,
} as const;

export type DefaultSettings = typeof DEFAULT_SETTINGS;

export const TIMEZONE = 'Asia/Kolkata';
export const CURRENCY = 'INR';
/** IST is always UTC+05:30 (India has no daylight saving). */
export const IST_OFFSET_MINUTES = 330;
