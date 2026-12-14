/**
 * Fraud dashboard (FRD-06, plan 09 R13): invalid traffic per site and publisher with a trend,
 * the most suspicious IPs and sites, open alerts, IVT spike alerts, and the publisher earnings
 * hold. Every admin action is audit logged.
 */
import { EventType, SiteKind, istDayKey, type FraudOverview } from '@adspherio/shared';
import { Types, trusted, type Model } from 'mongoose';

import { notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { EventModel } from '@/modules/events/event.model';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { SiteModel } from '@/modules/sites/site.model';
import { siteLabel } from '@/modules/sites/site.service';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';

import { FraudAlertModel } from './fraudAlert.model';

const DAY = 86_400_000;
const MIN_IMPRESSIONS = 200;
const stats = StatsDailyModel as unknown as Model<never>;
const events = EventModel as unknown as Model<never>;

interface Grouped {
  _id: Types.ObjectId;
  impressions: number;
  invalidImpressions: number;
  clicks: number;
  invalidClicks: number;
}

const rate = (row: { impressions: number; invalidImpressions: number }) => {
  const all = row.impressions + row.invalidImpressions;
  return all > 0 ? row.invalidImpressions / all : null;
};

async function trafficBy(
  field: 'siteId' | 'publisherId',
  from: string,
  limit = 20,
): Promise<Grouped[]> {
  return stats.aggregate<Grouped>([
    { $match: { date: { $gte: from } } },
    {
      $group: {
        _id: `$${field}`,
        impressions: { $sum: '$impressions' },
        invalidImpressions: { $sum: '$invalidImpressions' },
        clicks: { $sum: '$clicks' },
        invalidClicks: { $sum: '$invalidClicks' },
      },
    },
    { $set: { all: { $add: ['$impressions', '$invalidImpressions'] } } },
    { $match: { all: { $gte: 50 } } },
    { $set: { share: { $divide: ['$invalidImpressions', '$all'] } } },
    { $sort: { share: -1, invalidImpressions: -1 } },
    { $limit: limit },
  ]);
}

/** Apps in the period (plan 15 F4, R16): rooted impressions and IP-mismatch events. */
async function appTraffic(since: Date): Promise<FraudOverview['apps']> {
  const appIds = await SiteModel.distinct('_id', { kind: SiteKind.App });
  if (appIds.length === 0) return null;
  const [row] = await events.aggregate<NonNullable<FraudOverview['apps']>>([
    { $match: { siteId: { $in: appIds }, at: { $gte: since } } },
    {
      $group: {
        _id: null,
        impressions: { $sum: { $cond: [{ $eq: ['$type', EventType.Rendered] }, 1, 0] } },
        rootedImpressions: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ['$type', EventType.Rendered] }, { $eq: ['$rooted', true] }] },
              1,
              0,
            ],
          },
        },
        ipMismatchEvents: { $sum: { $cond: [{ $eq: ['$ipMismatch', true] }, 1, 0] } },
        ipMismatchBilled: {
          $sum: {
            $cond: [{ $and: [{ $eq: ['$ipMismatch', true] }, { $eq: ['$billable', true] }] }, 1, 0],
          },
        },
      },
    },
    { $project: { _id: 0 } },
  ]);
  return row ?? { impressions: 0, rootedImpressions: 0, ipMismatchEvents: 0, ipMismatchBilled: 0 };
}

export async function fraudOverview(days = 7, now = new Date()): Promise<FraudOverview> {
  const from = istDayKey(new Date(now.getTime() - (days - 1) * DAY));
  // Raw events of the same IST days as the rollups.
  const since = new Date(`${from}T00:00:00+05:30`);
  const [totalsRow] = await stats.aggregate<Grouped>([
    { $match: { date: { $gte: from } } },
    {
      $group: {
        _id: null,
        impressions: { $sum: '$impressions' },
        invalidImpressions: { $sum: '$invalidImpressions' },
        clicks: { $sum: '$clicks' },
        invalidClicks: { $sum: '$invalidClicks' },
      },
    },
  ]);
  const trendRows = await stats.aggregate<{
    _id: string;
    impressions: number;
    invalidImpressions: number;
  }>([
    { $match: { date: { $gte: from } } },
    {
      $group: {
        _id: '$date',
        impressions: { $sum: '$impressions' },
        invalidImpressions: { $sum: '$invalidImpressions' },
      },
    },
  ]);
  const byDate = new Map(trendRows.map((row) => [row._id, row]));
  const trend = Array.from({ length: days }, (_, index) => {
    const date = istDayKey(new Date(now.getTime() - (days - 1 - index) * DAY));
    const row = byDate.get(date) ?? { impressions: 0, invalidImpressions: 0 };
    return {
      date,
      impressions: row.impressions,
      invalidImpressions: row.invalidImpressions,
      invalidRate: rate(row),
    };
  });

  const [siteRows, publisherRows] = await Promise.all([
    trafficBy('siteId', from),
    trafficBy('publisherId', from),
  ]);
  const sites = await SiteModel.find({ _id: trusted({ $in: siteRows.map((row) => row._id) }) })
    .select('kind domain name app publisherId status')
    .lean();
  const profiles = await PublisherProfileModel.find({
    userId: trusted({ $in: publisherRows.map((row) => row._id) }),
  })
    .select('userId displayName earningsHold')
    .lean();

  const suspicious = await events.aggregate<{
    _id: string;
    invalidEvents: number;
    reasons: string[];
    sites: Types.ObjectId[];
  }>([
    {
      $match: {
        at: { $gte: new Date(now.getTime() - DAY) },
        invalidReason: { $exists: true },
        ipHash: { $exists: true },
      },
    },
    {
      $group: {
        _id: '$ipHash',
        invalidEvents: { $sum: 1 },
        reasons: { $addToSet: '$invalidReason' },
        sites: { $addToSet: '$siteId' },
      },
    },
    { $sort: { invalidEvents: -1 } },
    { $limit: 10 },
  ]);
  const [apps, reasonRows] = await Promise.all([
    appTraffic(since),
    events.aggregate<{ _id: string; events: number }>([
      { $match: { invalidReason: { $exists: true }, at: { $gte: since } } },
      { $group: { _id: '$invalidReason', events: { $sum: 1 } } },
      { $sort: { events: -1, _id: 1 } },
    ]),
  ]);

  const alertRows = await FraudAlertModel.find({
    status: trusted({ $in: ['open', 'acknowledged'] }),
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  const alertSites = await SiteModel.find({
    _id: trusted({ $in: alertRows.map((row) => row.siteId).filter(Boolean) }),
  })
    .select('kind domain name app')
    .lean();
  const alertLabel = (siteId: Types.ObjectId | null | undefined) => {
    const site = siteId && alertSites.find((item) => item._id.equals(siteId));
    return site ? siteLabel(site) : null;
  };

  const totals = totalsRow ?? {
    impressions: 0,
    invalidImpressions: 0,
    clicks: 0,
    invalidClicks: 0,
  };
  return {
    days,
    totals: {
      impressions: totals.impressions,
      invalidImpressions: totals.invalidImpressions,
      clicks: totals.clicks,
      invalidClicks: totals.invalidClicks,
      invalidRate: rate(totals),
    },
    trend,
    sites: siteRows.map((row) => {
      const site = sites.find((item) => item._id.equals(row._id));
      return {
        id: row._id.toString(),
        label: site ? siteLabel(site) : 'Website',
        publisherId: site?.publisherId.toString() ?? '',
        status: site?.status ?? 'unknown',
        impressions: row.impressions,
        invalidImpressions: row.invalidImpressions,
        clicks: row.clicks,
        invalidClicks: row.invalidClicks,
        invalidRate: rate(row),
      };
    }),
    publishers: publisherRows.map((row) => {
      const profile = profiles.find((item) => item.userId.equals(row._id));
      return {
        id: row._id.toString(),
        label: profile?.displayName ?? 'Publisher',
        impressions: row.impressions,
        invalidImpressions: row.invalidImpressions,
        clicks: row.clicks,
        invalidClicks: row.invalidClicks,
        invalidRate: rate(row),
        earningsHold: profile?.earningsHold
          ? { reason: profile.earningsHold.reason, at: profile.earningsHold.at.toISOString() }
          : null,
      };
    }),
    apps,
    byReason: reasonRows.map((row) => ({ reason: row._id, events: row.events })),
    suspiciousIps: suspicious.map((row) => ({
      ipHash: row._id.slice(0, 12),
      invalidEvents: row.invalidEvents,
      reasons: row.reasons,
      sites: row.sites.length,
    })),
    alerts: alertRows.map((row) => ({
      id: row._id.toString(),
      type: row.type,
      severity: row.severity,
      siteId: row.siteId?.toString() ?? null,
      site: alertLabel(row.siteId),
      metrics: (row.metrics ?? {}) as Record<string, unknown>,
      status: row.status,
      createdAt: (row as { createdAt?: Date }).createdAt?.toISOString() ?? new Date().toISOString(),
    })),
  };
}

/** FRD-06 "alerts on sudden spikes": a site whose invalid share in 24 hours is too high. */
export async function checkIvtSpikes(now = new Date()): Promise<number> {
  const fraud = await getSettings('fraud');
  const rows = await events.aggregate<{
    _id: { siteId: Types.ObjectId; publisherId: Types.ObjectId };
    valid: number;
    invalid: number;
  }>([
    {
      $match: { at: { $gte: new Date(now.getTime() - DAY), $lte: now }, type: EventType.Rendered },
    },
    {
      $group: {
        _id: { siteId: '$siteId', publisherId: '$publisherId' },
        valid: { $sum: { $cond: [{ $eq: [{ $type: '$invalidReason' }, 'missing'] }, 1, 0] } },
        invalid: { $sum: { $cond: [{ $eq: [{ $type: '$invalidReason' }, 'missing'] }, 0, 1] } },
      },
    },
    { $match: { $expr: { $gte: [{ $add: ['$valid', '$invalid'] }, MIN_IMPRESSIONS] } } },
  ]);
  const periodStart = new Date(`${istDayKey(now)}T00:00:00+05:30`);
  let raised = 0;
  for (const row of rows) {
    const share = (row.invalid / (row.valid + row.invalid)) * 100;
    if (share <= fraud.ivtAlertPercent) continue;
    const result = await FraudAlertModel.updateOne(
      { type: 'ivt_spike', siteId: row._id.siteId, periodStart },
      {
        $setOnInsert: {
          type: 'ivt_spike',
          severity: share > fraud.ivtAlertPercent * 2 ? 'high' : 'medium',
          publisherId: row._id.publisherId,
          siteId: row._id.siteId,
          periodStart,
          periodEnd: now,
          metrics: {
            impressions: row.valid + row.invalid,
            invalidImpressions: row.invalid,
            invalidPercent: Math.round(share * 100) / 100,
            thresholdPercent: fraud.ivtAlertPercent,
          },
          status: 'open',
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount === 1) {
      raised += 1;
      const site = await SiteModel.findById(row._id.siteId).select('kind domain name app').lean();
      await notifyAdmins('fraud.alert', {
        domain: site ? siteLabel(site) : 'a site',
        what: `${share.toFixed(1)}% invalid impressions in the last 24 hours (alert level ${fraud.ivtAlertPercent.toString()}%)`,
      });
    }
  }
  if (raised) logger.info({ raised }, 'IVT spike alerts raised');
  return raised;
}

export async function updateAlert(
  id: string,
  status: 'acknowledged' | 'resolved' | 'dismissed',
  note: string | undefined,
  ctx: RequestContext,
): Promise<void> {
  const alert = await FraudAlertModel.findById(id);
  if (!alert) throw notFound('Alert not found');
  const before = alert.status;
  alert.set({
    status,
    ...(note ? { note } : {}),
    ...(status === 'acknowledged' ? {} : { resolvedAt: new Date(), resolvedBy: ctx.actorId }),
  });
  await alert.save();
  await audit(ctx, {
    action: `fraud.alert_${status}`,
    targetType: 'fraud_alert',
    targetId: alert._id,
    before: { status: before },
    after: { status },
    ...(note ? { note } : {}),
  });
}

/** FRD-06 "hold publisher earnings": PAY (M8) pays nothing while a hold is set. */
export async function setEarningsHold(
  publisherId: string,
  hold: boolean,
  reason: string | undefined,
  ctx: RequestContext,
): Promise<void> {
  const profile = await PublisherProfileModel.findOne({ userId: new Types.ObjectId(publisherId) });
  if (!profile) throw notFound('Publisher not found');
  const before = profile.earningsHold ? { reason: profile.earningsHold.reason } : null;
  if (hold)
    profile.set('earningsHold', {
      reason: reason ?? 'Invalid traffic review',
      at: new Date(),
      by: ctx.actorId,
    });
  else profile.set('earningsHold', undefined);
  await profile.save();
  // PAY-01: finalised earnings not yet in a payout follow the hold.
  const { applyEarningsHold } = await import('@/modules/earnings/earnings.service');
  await applyEarningsHold(profile.userId, hold);
  if (hold)
    await notify(profile.userId, 'payouts.earnings_hold', {
      reason: reason ?? 'Invalid traffic review',
    });
  else if (before) await notify(profile.userId, 'payouts.earnings_released', {});
  await audit(ctx, {
    action: hold ? 'publisher.earnings_hold' : 'publisher.earnings_release',
    targetType: 'user',
    targetId: profile.userId,
    before: { earningsHold: before },
    after: { earningsHold: hold ? { reason: reason ?? 'Invalid traffic review' } : null },
    ...(reason ? { note: reason } : {}),
  });
}
