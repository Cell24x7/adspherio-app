import { z } from 'zod';

import type { PageMeta } from './pagination';

/** How rows can be grouped (RPT-01, plan 09 R5). */
export const REPORT_GROUP_BYS = [
  'date',
  'hour',
  'hourOfDay',
  'campaign',
  'ad',
  'advertiser',
  'site',
  'unit',
  'publisher',
  'country',
  'state',
  'city',
  'device',
  'os',
  /** Approximate pincode (RPX-01), from its own rollup. */
  'pincode',
  /** Interest of the page the ad showed on (INT-02, plan 14 I11), from its own rollup. */
  'interest',
  /**
   * Kind of ad unit (plan 14 V21): banner, native, video in the page or in the player, through
   * the ad unit.
   */
  'unitType',
  /** Admins: by ad format and pricing model (RPT-04), through the campaign. */
  'format',
  'pricingModel',
  /**
   * Websites or apps (plan 15 R19), through the site; for advertisers and admins also Instagram,
   * Facebook and Google from `socialStatsDaily` (plan 17 S11).
   */
  'channel',
] as const;
export type ReportGroupBy = (typeof REPORT_GROUP_BYS)[number];

/** Groupings each role may use. Publishers do not see advertisers' campaigns, and the reverse. */
export const REPORT_GROUPS_FOR = {
  advertiser: [
    'date',
    'hour',
    'hourOfDay',
    'campaign',
    'ad',
    'site',
    'country',
    'state',
    'city',
    'pincode',
    'interest',
    'unitType',
    'channel',
    'device',
    'os',
  ],
  publisher: [
    'date',
    'hour',
    'hourOfDay',
    'site',
    'unit',
    'country',
    'state',
    'city',
    'pincode',
    'interest',
    'unitType',
    'channel',
    'device',
    'os',
  ],
  admin: REPORT_GROUP_BYS,
} as const satisfies Record<string, readonly ReportGroupBy[]>;

/** Groupings read from the hourly rollup (at most 31 days). */
export const HOURLY_GROUP_BYS: readonly ReportGroupBy[] = ['hour', 'hourOfDay'];
export const MAX_HOURLY_DAYS = 31;
export const MAX_REPORT_DAYS = 400;

/** Groupings that can be filtered by conversion goal: the dimensions `conversionDaily` keeps. */
export const GOAL_GROUP_BYS: readonly ReportGroupBy[] = [
  'date',
  'campaign',
  'ad',
  'site',
  'advertiser',
];
/** Pincode rows with fewer impressions are folded into one "Other (small areas)" row. */
export const PINCODE_MIN_IMPRESSIONS = 10;
export const PINCODE_OTHER_KEY = 'other';
/**
 * Row names of the `channel` grouping: websites and apps (plan 15 R19), and for advertisers and
 * admins Instagram, Facebook and Google (M15, plan 17 S11). The grouping's totals are the
 * "All channels" view: Adspherio's numbers plus every social channel.
 */
export const CHANNEL_LABELS = {
  web: 'Websites',
  app: 'Apps',
  instagram: 'Instagram',
  facebook: 'Facebook',
  google: 'Google',
} as const;

export const REPORT_SORTS = [
  'key',
  'impressions',
  'viewableImpressions',
  'clicks',
  'ctr',
  'spend',
  'publisherRevenue',
  'videoViews',
  'requests',
  'conversions',
  'conversionValue',
] as const;

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const objectId = z.string().regex(/^[a-f0-9]{24}$/);

export const reportQuerySchema = z
  .object({
    from: dateKey,
    to: dateKey,
    groupBy: z.enum(REPORT_GROUP_BYS).default('date'),
    campaignId: objectId.optional(),
    adId: objectId.optional(),
    siteId: objectId.optional(),
    unitId: objectId.optional(),
    /** Conversion goal (advertisers and admins): conversion columns count this goal only. */
    goalId: objectId.optional(),
    /** Admins only. */
    advertiserId: objectId.optional(),
    publisherId: objectId.optional(),
    sort: z
      .string()
      .regex(new RegExp(`^-?(${REPORT_SORTS.join('|')})$`))
      .optional(),
    /** RPX-02: also return the totals of the period of the same length just before. */
    compare: z.enum(['previous']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(500).default(50),
  })
  .refine((query) => query.from <= query.to, {
    path: ['to'],
    message: 'The end is before the start',
  });
export type ReportQuery = z.input<typeof reportQuerySchema>;

export const reportExportQuerySchema = reportQuerySchema.and(
  z.object({ format: z.enum(['csv', 'xlsx', 'pdf']).default('csv') }),
);

/** Totals of one row. Money in paise (may have decimals: reports keep micros precision). */
export interface ReportMetrics {
  impressions: number;
  viewableImpressions: number;
  clicks: number;
  videoStarts: number;
  videoQ25: number;
  videoQ50: number;
  videoQ75: number;
  videoCompletes: number;
  videoViews: number;
  videoSkips: number;
  invalidImpressions: number;
  invalidClicks: number;
  spendPaise: number;
  publisherRevenuePaise: number;
  /** Spend − publisher revenue (admins only; 0 for others). */
  platformRevenuePaise: number;
  /** Requests and paid fills (publisher and admin views grouped by date, site, unit or publisher). */
  requests: number | null;
  filled: number | null;
  /** Conversions and their value (plan 12 C10); null for publishers, who never see them. */
  conversions: number | null;
  conversionValuePaise: number | null;
  /** Derived (plan 09 R7); null when the base is 0. */
  ctr: number | null;
  avgCpmPaise: number | null;
  avgCpcPaise: number | null;
  viewRate: number | null;
  ecpmPaise: number | null;
  fillRate: number | null;
  invalidRate: number | null;
  /** Conversions ÷ clicks, spend ÷ conversions, value ÷ spend; null for publishers or a 0 base. */
  conversionRate: number | null;
  costPerConversionPaise: number | null;
  roas: number | null;
}

export interface ReportRow extends ReportMetrics {
  key: string;
  label: string;
}

export interface ReportResult {
  groupBy: ReportGroupBy;
  from: string;
  to: string;
  rows: ReportRow[];
  totals: ReportMetrics;
  meta: PageMeta;
  /** Events up to this time are in the report (ISO); null before the first rollup. */
  lastUpdated: string | null;
  /**
   * With `compare=previous` (RPX-02, plan 12 C12): the period of the same length just before.
   * `series` is set for date grouping only, one row per current date (same offset), in date order.
   */
  previous?: { from: string; to: string; totals: ReportMetrics; series: ReportRow[] | null };
}

/** Saved report views (RPX-02, plan 12 C13). */
export const MAX_REPORT_VIEWS = 30;

export const reportViewRequestSchema = z.strictObject({
  name: z.string().trim().min(1, 'Enter a name').max(60),
  query: reportQuerySchema,
});
export type ReportViewRequest = z.input<typeof reportViewRequestSchema>;

export interface ReportViewDto {
  id: string;
  name: string;
  query: z.output<typeof reportQuerySchema>;
  createdAt: string;
  updatedAt: string;
}

/** Video funnel (RPX-05, plan 12 C16): same scope and filters as the reports. */
export const videoFunnelQuerySchema = z
  .object({
    from: dateKey,
    to: dateKey,
    /** `total` = one funnel; `ad` or `site` = also one row per ad or website. */
    groupBy: z.enum(['total', 'ad', 'site']).default('total'),
    /** Only video in the page (outstream) or in the player (in-stream), plan 14 V21. */
    unitType: z.enum(['video_outstream', 'video_instream']).optional(),
    campaignId: objectId.optional(),
    adId: objectId.optional(),
    siteId: objectId.optional(),
    /** Admins only. */
    advertiserId: objectId.optional(),
    publisherId: objectId.optional(),
  })
  .refine((query) => query.from <= query.to, {
    path: ['to'],
    message: 'The end is before the start',
  });
export type VideoFunnelQuery = z.input<typeof videoFunnelQuerySchema>;

export interface VideoFunnel {
  starts: number;
  q25: number;
  q50: number;
  q75: number;
  completes: number;
  views: number;
  skips: number;
  mutes: number;
  unmutes: number;
  /** views ÷ starts and completes ÷ starts; null when nothing started. */
  viewRate: number | null;
  completionRate: number | null;
  /**
   * About how much of the video people watched on average (0–1), estimated from the quartiles
   * (no extra events). Shown as "about".
   */
  averageWatchedShare: number | null;
  /** averageWatchedShare × the video length, when one ad with a known length is selected. */
  averageWatchSeconds: number | null;
}

export interface VideoFunnelResult {
  from: string;
  to: string;
  totals: VideoFunnel;
  /** One row per ad or website (groupBy `ad` or `site`), most starts first; empty for `total`. */
  rows: (VideoFunnel & { key: string; label: string })[];
}
