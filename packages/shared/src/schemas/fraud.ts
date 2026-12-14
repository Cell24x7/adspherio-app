import { z } from 'zod';

import { paginationQuerySchema } from './pagination';

/** Traffic block rules (FRD-02, plan 07 G13). */
export const BLOCKLIST_RULE_TYPES = ['ip', 'ip_range', 'user_agent', 'domain'] as const;
export type BlocklistRuleType = (typeof BLOCKLIST_RULE_TYPES)[number];

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/;

/** Rough shape check per type; the API checks IPs and ranges again exactly. */
export function blocklistValueError(type: BlocklistRuleType, value: string): string | null {
  const v = value.trim();
  if (type === 'ip')
    return IPV4.test(v) || (IPV6.test(v) && v.includes(':'))
      ? null
      : 'Enter an IPv4 or IPv6 address';
  if (type === 'ip_range') {
    const [ip = '', bits = ''] = v.split('/');
    return (IPV4.test(ip) || (IPV6.test(ip) && ip.includes(':'))) && /^\d{1,3}$/.test(bits)
      ? null
      : 'Enter a range like 203.0.113.0/24';
  }
  if (type === 'domain')
    return DOMAIN.test(v.toLowerCase()) ? null : 'Enter a domain like example.com';
  return v.length >= 3 ? null : 'Enter at least 3 characters';
}

export const blocklistCreateSchema = z
  .strictObject({
    type: z.enum(BLOCKLIST_RULE_TYPES),
    value: z.string().trim().min(3).max(500),
    reason: z.string().trim().min(3, 'Say why').max(500),
    /** Empty = permanent. */
    expiresAt: z.iso.datetime().optional(),
  })
  .superRefine((input, ctx) => {
    const error = blocklistValueError(input.type, input.value);
    if (error) ctx.addIssue({ code: 'custom', path: ['value'], message: error });
  });
export type BlocklistCreateRequest = z.input<typeof blocklistCreateSchema>;

export const blocklistUpdateSchema = z.strictObject({ active: z.boolean() });

export const blocklistQuerySchema = paginationQuerySchema
  .pick({ page: true, limit: true, q: true })
  .extend({
    type: z.enum(BLOCKLIST_RULE_TYPES).optional(),
    /** `manual` hides the thousands of data-centre ranges. */
    source: z.enum(['manual', 'datacenter', 'all']).default('manual'),
    active: z.enum(['true', 'false']).optional(),
  });

export interface BlocklistItem {
  id: string;
  type: BlocklistRuleType;
  value: string;
  reason: string;
  active: boolean;
  expiresAt: string | null;
  createdBy: { name: string; email: string } | null;
  createdAt: string;
}

/** FRD-05: reverse a site's billed traffic in a time range. */
export const reversalRequestSchema = z
  .strictObject({
    siteId: z.string().regex(/^[a-f0-9]{24}$/),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    reason: z.string().trim().min(10, 'Explain the reason (at least 10 characters)').max(1_000),
  })
  .refine((input) => new Date(input.to) > new Date(input.from), {
    path: ['to'],
    message: 'The end must be after the start',
  });

export const fraudOverviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
});

export const fraudAlertUpdateSchema = z.strictObject({
  status: z.enum(['acknowledged', 'resolved', 'dismissed']),
  note: z.string().trim().max(2_000).optional(),
});

export const earningsHoldSchema = z.strictObject({
  hold: z.boolean(),
  reason: z.string().trim().min(5, 'Say why').max(2_000).optional(),
});

/** Fraud dashboard (FRD-06). */
export interface TrafficRow {
  id: string;
  label: string;
  impressions: number;
  invalidImpressions: number;
  clicks: number;
  invalidClicks: number;
  invalidRate: number | null;
}

export interface FraudOverview {
  days: number;
  totals: {
    impressions: number;
    invalidImpressions: number;
    clicks: number;
    invalidClicks: number;
    invalidRate: number | null;
  };
  trend: {
    date: string;
    impressions: number;
    invalidImpressions: number;
    invalidRate: number | null;
  }[];
  sites: (TrafficRow & { publisherId: string; status: string })[];
  publishers: (TrafficRow & { earningsHold: { reason: string; at: string } | null })[];
  /**
   * Apps in the period (plan 15 F4, R16), from the raw events of app sites: impressions (rendered,
   * valid and invalid), those on rooted or jailbroken phones, and IP-mismatch events split by
   * whether they were billed. Null when there are no apps.
   */
  apps: {
    impressions: number;
    rootedImpressions: number;
    ipMismatchEvents: number;
    ipMismatchBilled: number;
  } | null;
  /** Invalid events in the period by reason (all channels), most first. */
  byReason: { reason: string; events: number }[];
  /** Last 24 hours, from the raw events. IP hashes only (never raw IPs). */
  suspiciousIps: { ipHash: string; invalidEvents: number; reasons: string[]; sites: number }[];
  alerts: {
    id: string;
    type: string;
    severity: string;
    siteId: string | null;
    site: string | null;
    metrics: Record<string, unknown>;
    status: string;
    createdAt: string;
  }[];
}
