/** Home dashboard answers (plan 09 R9): one request per home page. Money in paise. */
import type { ChannelStats } from './social';

export interface DashboardPoint {
  date: string;
  impressions: number;
  clicks: number;
  spendPaise: number;
  publisherRevenuePaise: number;
  platformRevenuePaise: number;
}

export interface DashboardAlert {
  kind: string;
  level: 'info' | 'warning' | 'error';
  text: string;
  link?: string;
}

/** RPT-07 */
export interface AdvertiserDashboard {
  walletPaise: number;
  lowBalanceAlertPaise: number | null;
  today: {
    spendPaise: number;
    impressions: number;
    viewableImpressions: number;
    clicks: number;
    /** Conversions counted today (IST), from the same stats as the reports (CNV-05). */
    conversions: number;
    conversionValuePaise: number;
  };
  last30: DashboardPoint[];
  activeCampaigns: {
    id: string;
    name: string;
    spentPaise: number;
    totalBudgetPaise: number;
    todaySpentPaise: number;
  }[];
  adsInReview: number;
  alerts: DashboardAlert[];
  /**
   * One card per channel for the last 30 days (M15, plan 17 S11): Adspherio, Instagram,
   * Facebook, Google. Null while Instagram, Facebook and Google ads are switched off.
   */
  channels?: ChannelStats | null;
  lastUpdated: string | null;
}

/** PUB-06 */
export interface PublisherDashboard {
  earnings: { todayPaise: number; yesterdayPaise: number; last7Paise: number; monthPaise: number };
  last7: {
    impressions: number;
    clicks: number;
    ctr: number | null;
    ecpmPaise: number | null;
    fillRate: number | null;
  };
  last30: DashboardPoint[];
  topSites: { id: string; label: string; earningsPaise: number; impressions: number }[];
  topUnits: {
    id: string;
    label: string;
    site: string;
    earningsPaise: number;
    impressions: number;
  }[];
  /** PAY-01 stages; "available" and "paid" fill in with payouts (M8). */
  balance: { pendingPaise: number; availablePaise: number; onHoldPaise: number; paidPaise: number };
  alerts: DashboardAlert[];
  lastUpdated: string | null;
}

/** ADM-01 */
export interface AdminDashboard {
  today: {
    spendPaise: number;
    platformRevenuePaise: number;
    publisherRevenuePaise: number;
    topupsPaise: number;
  };
  month: {
    spendPaise: number;
    platformRevenuePaise: number;
    publisherRevenuePaise: number;
    topupsPaise: number;
  };
  activeCampaigns: number;
  activeSites: number;
  waiting: {
    advertisers: number;
    publishers: number;
    sites: number;
    ads: number;
    kyc: number;
    refunds: number;
    payouts: number;
    fraudAlerts: number;
  };
  /** Invalid share of impressions in the last 7 days (0–1). */
  invalidRate7: number | null;
  /**
   * The most frequent VAST error codes players reported in the last 7 days (plan 14 V13), most
   * first; `other` = a code the IAB does not define. Empty when there are none (or Redis is down).
   */
  vastErrors7: { code: string; count: number }[];
  last30: DashboardPoint[];
  lastUpdated: string | null;
}
