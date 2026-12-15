/**
 * Home dashboards (RPT-07, PUB-06, ADM-01; plan 09 R9). Each answers one home page in one
 * request, from the rollups and a few counts.
 */
import {
  AccountStatus,
  AdStatus,
  CampaignStatus,
  KycStatus,
  LedgerEntryType,
  MICROS_PER_PAISE,
  PayoutStatus,
  RefundStatus,
  Role,
  SiteStatus,
  istDayKey,
  startOfIstDay,
  startOfIstMonth,
  type AdminDashboard,
  type AdvertiserDashboard,
  type ChannelStats,
  type DashboardAlert,
  type DashboardPoint,
  type PublisherDashboard,
} from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { AdModel } from '@/modules/ads/ad.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { FraudAlertModel } from '@/modules/fraud/fraudAlert.model';
import { KycModel } from '@/modules/kyc/kyc.model';
import { PayoutModel } from '@/modules/payouts/payout.model';
import { RefundModel } from '@/modules/refunds/refund.model';
import { campaignDelivery, topVastErrors } from '@/modules/serving/counters';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { lastRollupAt } from '@/modules/stats/rollup.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { availableOf } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

const DAY = 86_400_000;
const toPaise = (micros: number) => micros / MICROS_PER_PAISE;
const daysAgo = (now: Date, days: number) => istDayKey(new Date(now.getTime() - days * DAY));
const stats = StatsDailyModel as unknown as Model<never>;

interface Totals {
  impressions: number;
  viewableImpressions: number;
  clicks: number;
  invalidImpressions: number;
  spendMicros: number;
  publisherRevenueMicros: number;
  conversions: number;
  conversionValueMicros: number;
}
const ZERO: Totals = {
  impressions: 0,
  viewableImpressions: 0,
  clicks: 0,
  invalidImpressions: 0,
  spendMicros: 0,
  publisherRevenueMicros: 0,
  conversions: 0,
  conversionValueMicros: 0,
};
const SUMS = Object.fromEntries(Object.keys(ZERO).map((key) => [key, { $sum: `$${key}` }]));

async function totals(match: Record<string, unknown>): Promise<Totals> {
  const [row] = await stats.aggregate<Totals>([
    { $match: match },
    { $group: { _id: null, ...SUMS } },
  ]);
  return row ?? ZERO;
}

/** One point per IST day for the last 30 days, zeros included. */
async function last30(match: Record<string, unknown>, now: Date): Promise<DashboardPoint[]> {
  const from = daysAgo(now, 29);
  const rows = await stats.aggregate<Totals & { _id: string }>([
    { $match: { ...match, date: { $gte: from } } },
    { $group: { _id: '$date', ...SUMS } },
  ]);
  const byDate = new Map(rows.map((row) => [row._id, row]));
  return Array.from({ length: 30 }, (_, index) => {
    const date = daysAgo(now, 29 - index);
    const row = byDate.get(date) ?? ZERO;
    const spend = toPaise(row.spendMicros);
    const revenue = toPaise(row.publisherRevenueMicros);
    return {
      date,
      impressions: row.impressions,
      clicks: row.clicks,
      spendPaise: spend,
      publisherRevenuePaise: revenue,
      platformRevenuePaise: spend - revenue,
    };
  });
}

const updated = async () => (await lastRollupAt())?.toISOString() ?? null;

// --- RPT-07 ---------------------------------------------------------------------------------

export async function advertiserDashboard(
  userId: string,
  now = new Date(),
): Promise<AdvertiserDashboard> {
  const id = new Types.ObjectId(userId);
  const today = istDayKey(now);
  const [wallet, todayTotals, series, running, adsInReview, rejected, pausedForFunds] =
    await Promise.all([
      WalletModel.findOne({ advertiserId: id }).lean(),
      totals({ advertiserId: id, date: today }),
      last30({ advertiserId: id }, now),
      CampaignModel.find({ advertiserId: id, status: CampaignStatus.Active })
        .sort({ updatedAt: -1 })
        .limit(5)
        .select('name spentPaise totalBudgetPaise')
        .lean(),
      AdModel.countDocuments({
        advertiserId: id,
        $or: [{ status: AdStatus.PendingReview }, { pendingChange: trusted({ $exists: true }) }],
      }),
      AdModel.countDocuments({
        advertiserId: id,
        status: AdStatus.Rejected,
        updatedAt: trusted({ $gte: new Date(now.getTime() - 7 * DAY) }),
      }),
      CampaignModel.countDocuments({
        advertiserId: id,
        status: CampaignStatus.PausedInsufficientFunds,
      }),
    ]);
  const walletPaise = wallet ? availableOf(wallet) : 0;
  const level = wallet?.lowBalanceAlertPaise ?? null;
  const alerts: DashboardAlert[] = [];
  if (pausedForFunds > 0)
    alerts.push({
      kind: 'paused_for_funds',
      level: 'error',
      text: `${String(pausedForFunds)} campaign${pausedForFunds === 1 ? ' is' : 's are'} paused because the wallet is empty. Add funds to restart.`,
      link: '/advertiser/wallet',
    });
  else if (level !== null && walletPaise < level)
    alerts.push({
      kind: 'low_balance',
      level: 'warning',
      text: 'Your wallet is below the alert level you set.',
      link: '/advertiser/wallet',
    });
  if (rejected > 0)
    alerts.push({
      kind: 'ad_rejected',
      level: 'warning',
      text: `${String(rejected)} ad${rejected === 1 ? ' was' : 's were'} rejected in the last 7 days. Fix and send again.`,
      link: '/advertiser/campaigns',
    });
  const activeCampaigns = await Promise.all(
    running.map(async (campaign) => {
      const live = await campaignDelivery(campaign._id.toString(), campaign.spentPaise, now).catch(
        () => null,
      );
      return {
        id: campaign._id.toString(),
        name: campaign.name,
        spentPaise: live?.totalSpentPaise ?? campaign.spentPaise,
        totalBudgetPaise: campaign.totalBudgetPaise ?? 0,
        todaySpentPaise: live?.todaySpentPaise ?? 0,
      };
    }),
  );
  return {
    walletPaise,
    lowBalanceAlertPaise: level,
    today: {
      spendPaise: toPaise(todayTotals.spendMicros),
      impressions: todayTotals.impressions,
      viewableImpressions: todayTotals.viewableImpressions,
      clicks: todayTotals.clicks,
      conversions: todayTotals.conversions,
      conversionValuePaise: toPaise(todayTotals.conversionValueMicros),
    },
    last30: series,
    activeCampaigns,
    adsInReview,
    alerts,
    channels: await channelCards(userId, now),
    lastUpdated: await updated(),
  };
}

/** One card per channel for the last 30 days (plan 17 S11); null while social ads are off. */
async function channelCards(userId: string, now: Date): Promise<ChannelStats | null> {
  const { socialActive } = await import('@/modules/social/social.switch');
  if (!(await socialActive())) return null;
  const { channelStats } = await import('@/modules/social/social.stats');
  return channelStats(userId, istDayKey(new Date(now.getTime() - 29 * DAY)), istDayKey(now));
}

// --- PUB-06 ---------------------------------------------------------------------------------

const TAG_SILENT_MS = 2 * DAY;

export async function publisherDashboard(
  userId: string,
  now = new Date(),
): Promise<PublisherDashboard> {
  const id = new Types.ObjectId(userId);
  const today = istDayKey(now);
  const yesterday = daysAgo(now, 1);
  const week = daysAgo(now, 6);
  const month = istDayKey(startOfIstMonth(now));
  const [todayT, yesterdayT, weekT, monthT, series, requests, sites, kyc] = await Promise.all([
    totals({ publisherId: id, date: today }),
    totals({ publisherId: id, date: yesterday }),
    totals({ publisherId: id, date: { $gte: week } }),
    totals({ publisherId: id, date: { $gte: month } }),
    last30({ publisherId: id }, now),
    (UnitStatsDailyModel as unknown as Model<never>).aggregate<{
      requests: number;
      filled: number;
    }>([
      { $match: { publisherId: id, date: { $gte: week } } },
      { $group: { _id: null, requests: { $sum: '$requests' }, filled: { $sum: '$filled' } } },
    ]),
    SiteModel.find({ publisherId: id })
      .select('domain status lastImpressionAt verification')
      .lean(),
    KycModel.findOne({ userId: id }).select('status').lean(),
  ]);
  const top = async (field: 'siteId' | 'adUnitId') =>
    stats.aggregate<{ _id: Types.ObjectId; revenue: number; impressions: number }>([
      { $match: { publisherId: id, date: { $gte: week } } },
      {
        $group: {
          _id: `$${field}`,
          revenue: { $sum: '$publisherRevenueMicros' },
          impressions: { $sum: '$impressions' },
        },
      },
      { $sort: { revenue: -1, impressions: -1 } },
      { $limit: 5 },
    ]);
  const [topSiteRows, topUnitRows] = await Promise.all([top('siteId'), top('adUnitId')]);
  const units = await AdUnitModel.find({ _id: trusted({ $in: topUnitRows.map((row) => row._id) }) })
    .select('name siteId')
    .lean();
  const domainOf = new Map(sites.map((site) => [site._id.toString(), site.domain]));

  // PAY-01: the same balances as the payouts page.
  const { publisherBalances } = await import('@/modules/earnings/earnings.service');
  const balances = await publisherBalances(userId, now);

  const alerts: DashboardAlert[] = [];
  for (const site of sites) {
    if (site.status !== SiteStatus.Approved) continue;
    const last = site.lastImpressionAt?.getTime() ?? 0;
    if (now.getTime() - last > TAG_SILENT_MS)
      alerts.push({
        kind: 'tag_not_detected',
        level: 'warning',
        text: `No ads were shown on ${site.domain} in the last 2 days. Check that the tag code is on the site.`,
        link: '/publisher/install-guide',
      });
    if (site.verification?.lastCheckOk === false)
      alerts.push({
        kind: 'verification_lost',
        level: 'error',
        text: `We could not find the ownership check on ${site.domain}. Put it back to keep earning.`,
        link: `/publisher/sites/${site._id.toString()}`,
      });
  }
  if (!kyc || kyc.status === KycStatus.NotSubmitted || kyc.status === KycStatus.Rejected)
    alerts.push({
      kind: 'kyc_needed',
      level: 'info',
      text: 'Add your PAN and bank details (KYC) before your first payout.',
      link: '/publisher/payouts/kyc',
    });

  const req = requests[0];
  return {
    earnings: {
      todayPaise: toPaise(todayT.publisherRevenueMicros),
      yesterdayPaise: toPaise(yesterdayT.publisherRevenueMicros),
      last7Paise: toPaise(weekT.publisherRevenueMicros),
      monthPaise: toPaise(monthT.publisherRevenueMicros),
    },
    last7: {
      impressions: weekT.impressions,
      clicks: weekT.clicks,
      ctr:
        (weekT.viewableImpressions || weekT.impressions) > 0
          ? weekT.clicks / (weekT.viewableImpressions || weekT.impressions)
          : null,
      ecpmPaise:
        weekT.impressions > 0
          ? (toPaise(weekT.publisherRevenueMicros) / weekT.impressions) * 1_000
          : null,
      fillRate: req && req.requests > 0 ? req.filled / req.requests : null,
    },
    last30: series,
    topSites: topSiteRows.map((row) => ({
      id: row._id.toString(),
      label: domainOf.get(row._id.toString()) ?? 'Removed website',
      earningsPaise: toPaise(row.revenue),
      impressions: row.impressions,
    })),
    topUnits: topUnitRows.map((row) => {
      const unit = units.find((item) => item._id.equals(row._id));
      return {
        id: row._id.toString(),
        label: unit?.name ?? 'Removed ad unit',
        site: unit ? (domainOf.get(unit.siteId.toString()) ?? '') : '',
        earningsPaise: toPaise(row.revenue),
        impressions: row.impressions,
      };
    }),
    balance: {
      pendingPaise: balances.pendingPaise,
      // Final earnings, including those in a payout that is not paid yet.
      availablePaise: balances.availablePaise + balances.inPayoutPaise,
      onHoldPaise: balances.onHoldPaise,
      paidPaise: balances.paidPaise,
    },
    alerts,
    lastUpdated: await updated(),
  };
}

// --- ADM-01 ---------------------------------------------------------------------------------

async function topups(from: Date, to: Date): Promise<number> {
  const [row] = await (LedgerEntryModel as unknown as Model<never>).aggregate<{ total: number }>([
    { $match: { type: LedgerEntryType.TopupCredit, createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: null, total: { $sum: '$amountPaise' } } },
  ]);
  return row?.total ?? 0;
}

export async function adminDashboard(now = new Date()): Promise<AdminDashboard> {
  const today = istDayKey(now);
  const monthStart = startOfIstMonth(now);
  const tomorrow = new Date(startOfIstDay(now).getTime() + DAY);
  const [todayT, monthT, weekT, series, topToday, topMonth] = await Promise.all([
    totals({ date: today }),
    totals({ date: { $gte: istDayKey(monthStart) } }),
    totals({ date: { $gte: daysAgo(now, 6) } }),
    last30({}, now),
    topups(startOfIstDay(now), tomorrow),
    topups(monthStart, tomorrow),
  ]);
  const [
    activeCampaigns,
    activeSites,
    advertisers,
    publishers,
    sites,
    ads,
    kyc,
    refunds,
    payouts,
    fraudAlerts,
  ] = await Promise.all([
    CampaignModel.countDocuments({ status: CampaignStatus.Active }),
    SiteModel.countDocuments({ status: SiteStatus.Approved }),
    UserModel.countDocuments({ role: Role.Advertiser, status: AccountStatus.PendingApproval }),
    UserModel.countDocuments({ role: Role.Publisher, status: AccountStatus.PendingApproval }),
    SiteModel.countDocuments({ status: SiteStatus.PendingApproval }),
    AdModel.countDocuments({
      $or: [{ status: AdStatus.PendingReview }, { pendingChange: trusted({ $exists: true }) }],
    }),
    KycModel.countDocuments({ status: KycStatus.PendingReview }),
    RefundModel.countDocuments({ status: RefundStatus.Requested }),
    PayoutModel.countDocuments({
      status: trusted({ $in: [PayoutStatus.Pending, PayoutStatus.Approved] }),
    }),
    FraudAlertModel.countDocuments({ status: 'open' }),
  ]);
  const money = (row: Totals, topupsPaise: number) => {
    const spend = toPaise(row.spendMicros);
    const revenue = toPaise(row.publisherRevenueMicros);
    return {
      spendPaise: spend,
      platformRevenuePaise: spend - revenue,
      publisherRevenuePaise: revenue,
      topupsPaise,
    };
  };
  const shown = weekT.impressions + weekT.invalidImpressions;
  return {
    today: money(todayT, topToday),
    month: money(monthT, topMonth),
    activeCampaigns,
    activeSites,
    waiting: { advertisers, publishers, sites, ads, kyc, refunds, payouts, fraudAlerts },
    invalidRate7: shown > 0 ? weekT.invalidImpressions / shown : null,
    vastErrors7: await topVastErrors(7, now).catch(() => []),
    last30: series,
    lastUpdated: await updated(),
  };
}
