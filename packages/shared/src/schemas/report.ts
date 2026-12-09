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
  /** Admins: by ad format and pricing model (RPT-04), through the campaign. */
  'format',
  'pricingModel',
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
    'device',
    'os',
  ],
  admin: REPORT_GROUP_BYS,
} as const satisfies Record<string, readonly ReportGroupBy[]>;

/** Groupings read from the hourly rollup (at most 31 days). */
export const HOURLY_GROUP_BYS: readonly ReportGroupBy[] = ['hour', 'hourOfDay'];
export const MAX_HOURLY_DAYS = 31;
export const MAX_REPORT_DAYS = 400;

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
    /** Admins only. */
    advertiserId: objectId.optional(),
    publisherId: objectId.optional(),
    sort: z
      .string()
      .regex(new RegExp(`^-?(${REPORT_SORTS.join('|')})$`))
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(500).default(50),
  })
  .refine((query) => query.from <= query.to, {
    path: ['to'],
    message: 'The end is before the start',
  });
export type ReportQuery = z.input<typeof reportQuerySchema>;

export const reportExportQuerySchema = reportQuerySchema.and(
  z.object({ format: z.enum(['csv', 'xlsx']).default('csv') }),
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
  invalidImpressions: number;
  invalidClicks: number;
  spendPaise: number;
  publisherRevenuePaise: number;
  /** Spend − publisher revenue (admins only; 0 for others). */
  platformRevenuePaise: number;
  /** Requests and paid fills (publisher and admin views grouped by date, site, unit or publisher). */
  requests: number | null;
  filled: number | null;
  /** Derived (plan 09 R7); null when the base is 0. */
  ctr: number | null;
  avgCpmPaise: number | null;
  avgCpcPaise: number | null;
  viewRate: number | null;
  ecpmPaise: number | null;
  fillRate: number | null;
  invalidRate: number | null;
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
}
