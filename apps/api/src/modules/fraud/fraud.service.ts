/**
 * Fraud follow-up (plan 07 G14):
 * - CTR alerts (FRD-03): an hourly job raises a `ctr_anomaly` alert for a site whose valid CTR over
 *   the last 24 hours is above `ctrAlertPercent`, with at least 200 impressions
 * - Reversals (FRD-05): an admin reverses a site's billed events for a time range. Advertisers get
 *   the money back (`ivt_reversal_credit`), publisher earnings not yet finalised get an
 *   `invalidDeductionMicros`, and the events are marked `admin_reversal`. Every click of the site
 *   in the range, billable or not (CPM and CPV campaigns, budget-capped clicks), is marked invalid
 *   too, without money, and the conversions of those clicks are marked invalid (CNV-02)
 * - A/B tests whose counted traffic was reversed are flagged (plan 13, security review L4): a
 *   running one restarts its leader streak, a decided one tells the advertiser
 */
import {
  EarningStage,
  EventType,
  InvalidTrafficReason,
  LedgerEntryType,
  MICROS_PER_PAISE,
  micros,
  splitRevenue,
  startOfIstDay,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { badRequest, notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { EventModel } from '@/modules/events/event.model';
import { onWalletChanged } from '@/modules/events/spend.service';
import {
  flagReversedTraffic,
  type ReversedEpoch,
} from '@/modules/experiments/experiment.lifecycle';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { SiteModel } from '@/modules/sites/site.model';
import { inTransaction, postLedgerEntries } from '@/modules/wallet/ledger.service';

import { FraudAlertModel } from './fraudAlert.model';

const CTR_MIN_IMPRESSIONS = 200;
const DAY_MS = 86_400_000;
/** Clicks handled per step when their conversions are marked invalid. */
const CONVERSION_PAGE = 1_000;

/** FRD-03: one `ctr_anomaly` alert per site per IST day at most. Returns how many were raised. */
export async function checkCtrAnomalies(now = new Date()): Promise<number> {
  const fraud = await getSettings('fraud');
  const since = new Date(now.getTime() - DAY_MS);
  const rows = await EventModel.aggregate<{
    _id: { siteId: Types.ObjectId; publisherId: Types.ObjectId };
    impressions: number;
    clicks: number;
  }>([
    {
      $match: {
        at: { $gte: since, $lte: now },
        type: { $in: [EventType.Rendered, EventType.Click] },
        invalidReason: { $exists: false },
      },
    },
    {
      $group: {
        _id: { siteId: '$siteId', publisherId: '$publisherId' },
        impressions: { $sum: { $cond: [{ $eq: ['$type', EventType.Rendered] }, 1, 0] } },
        clicks: { $sum: { $cond: [{ $eq: ['$type', EventType.Click] }, 1, 0] } },
      },
    },
    { $match: { impressions: { $gte: CTR_MIN_IMPRESSIONS } } },
  ]);
  const periodStart = startOfIstDay(now);
  let raised = 0;
  for (const row of rows) {
    const ctrPercent = (row.clicks / row.impressions) * 100;
    if (ctrPercent <= fraud.ctrAlertPercent) continue;
    const result = await FraudAlertModel.updateOne(
      { type: 'ctr_anomaly', siteId: row._id.siteId, periodStart },
      {
        $setOnInsert: {
          type: 'ctr_anomaly',
          severity: ctrPercent > fraud.ctrAlertPercent * 2 ? 'high' : 'medium',
          publisherId: row._id.publisherId,
          siteId: row._id.siteId,
          periodStart,
          periodEnd: now,
          metrics: {
            impressions: row.impressions,
            clicks: row.clicks,
            ctrPercent: Math.round(ctrPercent * 100) / 100,
            thresholdPercent: fraud.ctrAlertPercent,
          },
          status: 'open',
        },
      },
      { upsert: true },
    );
    if (result.upsertedCount === 1) {
      raised += 1;
      const site = await SiteModel.findById(row._id.siteId).select('domain').lean();
      await notifyAdmins('fraud.alert', {
        domain: site?.domain ?? 'a site',
        what: `CTR ${ctrPercent.toFixed(1)}% over the last 24 hours (alert level ${fraud.ctrAlertPercent.toString()}%)`,
      });
    }
  }
  if (raised) logger.info({ raised }, 'CTR alerts raised');
  return raised;
}

/** The distinct (experiment, epoch) pairs of the events a reversal touched. */
class EpochSet {
  private readonly items = new Map<string, ReversedEpoch>();

  add(experimentId: Types.ObjectId | null | undefined, epoch: number | null | undefined): void {
    if (!experimentId || !epoch) return;
    this.items.set(`${experimentId.toString()}:${epoch.toString()}`, { experimentId, epoch });
  }

  clear(): void {
    this.items.clear();
  }

  list(): ReversedEpoch[] {
    return [...this.items.values()];
  }
}

export interface ReversalInput {
  siteId: string;
  from: Date;
  to: Date;
  reason: string;
}

export interface ReversalResult {
  reversalId: string;
  events: number;
  creditedPaise: number;
  advertisers: number;
}

/**
 * FRD-05: reverses the billed events of a site in a time range. Billed (batched) events are
 * credited back to the advertiser; events not billed yet simply never will be.
 */
export async function reverseSiteTraffic(
  input: ReversalInput,
  ctx: RequestContext,
): Promise<ReversalResult> {
  if (input.to <= input.from) throw badRequest('The end must be after the start');
  if (input.to.getTime() - input.from.getTime() > 31 * DAY_MS)
    throw badRequest('Reverse at most 31 days at a time');
  const site = await SiteModel.findById(input.siteId).select('domain publisherId').lean();
  if (!site) throw notFound('Website not found');
  const reversalId = new Types.ObjectId();
  const match = {
    siteId: site._id,
    at: trusted({ $gte: input.from, $lt: input.to }),
    billable: true,
    reversedAt: trusted({ $exists: false }),
  };
  const business = await getSettings('business');
  const profile = await PublisherProfileModel.findOne({ userId: site.publisherId })
    .select('commissionBpsOverride')
    .lean();
  const bps = profile?.commissionBpsOverride ?? business.commissionBps;

  let result: ReversalResult = {
    reversalId: reversalId.toString(),
    events: 0,
    creditedPaise: 0,
    advertisers: 0,
  };
  const advertiserIds = new Set<string>();
  const experimentEpochs = new EpochSet();
  await inTransaction(async (session) => {
    advertiserIds.clear();
    experimentEpochs.clear();
    const events = await EventModel.find(match)
      .select(
        '_id advertiserId campaignId costMicros at billingBatchId experimentId experimentEpoch',
      )
      .session(session)
      .lean();
    if (events.length === 0) {
      result = { ...result, events: 0, creditedPaise: 0, advertisers: 0 };
      return;
    }
    // Only batched events took money from a wallet.
    const perCampaign = new Map<string, { advertiserId: Types.ObjectId; micros: number }>();
    const perDay = new Map<string, number>();
    for (const event of events) {
      experimentEpochs.add(event.experimentId, event.experimentEpoch);
      if (!event.billingBatchId || !event.campaignId || !event.advertiserId) continue;
      const key = event.campaignId.toString();
      const entry = perCampaign.get(key) ?? { advertiserId: event.advertiserId, micros: 0 };
      entry.micros += event.costMicros;
      perCampaign.set(key, entry);
      const day = new Date(event.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      perDay.set(day, (perDay.get(day) ?? 0) + event.costMicros);
    }

    let credited = 0;
    for (const [campaignId, entry] of perCampaign) {
      const amount = Math.floor(entry.micros / MICROS_PER_PAISE);
      if (amount <= 0) continue;
      await postLedgerEntries(
        entry.advertiserId,
        [
          {
            type: LedgerEntryType.IvtReversalCredit,
            bucket: 'paid',
            amountPaise: amount,
            idempotencyKey: `ivt:${reversalId.toString()}:${campaignId}`,
            description: `Invalid traffic credit: ${site.domain}`,
            reference: { type: 'ivt_reversal', id: reversalId },
            ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
          },
        ],
        { session },
      );
      await CampaignModel.updateOne(
        { _id: new Types.ObjectId(campaignId) },
        { $inc: { spentPaise: -amount } },
        { session },
      );
      credited += amount;
      advertiserIds.add(entry.advertiserId.toString());
    }

    // Publisher earnings that are still estimates lose the publisher's share.
    for (const [day, dayMicros] of perDay) {
      const { publisherMicros } = splitRevenue(micros(dayMicros), bps);
      await PublisherEarningModel.updateOne(
        { siteId: site._id, date: day, stage: EarningStage.Estimated },
        { $inc: { invalidDeductionMicros: publisherMicros } },
        { session },
      );
    }

    await EventModel.updateMany(
      { _id: trusted({ $in: events.map((event) => event._id) }) },
      {
        $set: {
          billable: false,
          reversedAt: new Date(),
          invalidReason: InvalidTrafficReason.AdminReversal,
        },
      },
      { session },
    );
    result = {
      reversalId: reversalId.toString(),
      events: events.length,
      creditedPaise: credited,
      advertisers: advertiserIds.size,
    };
  });

  // Outside the money transaction: it may touch many events, and it is safe to run again.
  const conversions = await invalidateClickConversions(
    site._id,
    input.from,
    input.to,
    experimentEpochs,
  );

  await audit(ctx, {
    action: 'fraud.reversal',
    targetType: 'site',
    targetId: site._id,
    after: {
      reversalId: result.reversalId,
      from: input.from.toISOString(),
      to: input.to.toISOString(),
      events: result.events,
      creditedPaise: result.creditedPaise,
      clicksInvalidated: conversions.clicks,
      conversionsInvalidated: conversions.conversions,
    },
    note: input.reason,
  });
  for (const advertiserId of advertiserIds) await onWalletChanged(advertiserId);
  // Reports must match the events again (plan 09 R4).
  if (result.events > 0 || conversions.clicks > 0 || conversions.conversions > 0) {
    const { rebuildSiteStats } = await import('@/modules/stats/rollup.service');
    // Conversions are counted on their own day, which can be after the reversed period.
    const latest = conversions.lastConversionAt;
    const until = latest && latest > input.to ? latest : input.to;
    await rebuildSiteStats(site._id, input.from, until);
  }
  // After the rebuild, so the experiment numbers no longer include the reversed traffic.
  await flagReversedTraffic(experimentEpochs.list(), ctx);
  return result;
}

/**
 * Marks every click of the site in the range invalid (`admin_reversal`) when it is not already, no
 * matter whether it was billable (no money changes here: billable ones were credited above), and
 * the conversions of those clicks invalid. Clicks are read with one cursor and handled
 * CONVERSION_PAGE at a time, so no query gets a huge `$in`. Returns what changed and the time of
 * the latest conversion it marked, so the stats rebuild can cover that day.
 */
async function invalidateClickConversions(
  siteId: Types.ObjectId,
  from: Date,
  to: Date,
  experimentEpochs: EpochSet,
): Promise<{ clicks: number; conversions: number; lastConversionAt: Date | null }> {
  const outcome = { clicks: 0, conversions: 0, lastConversionAt: null as Date | null };
  type PageClick = {
    _id: Types.ObjectId;
    clickId: string;
    valid: boolean;
    experimentId?: Types.ObjectId | null;
    experimentEpoch?: number | null;
  };
  const handle = async (page: PageClick[]) => {
    const stillValid = page.filter((click) => click.valid);
    if (stillValid.length > 0) {
      const marked = await EventModel.updateMany(
        {
          _id: trusted({ $in: stillValid.map((click) => click._id) }),
          invalidReason: trusted({ $exists: false }),
        },
        { $set: { invalidReason: InvalidTrafficReason.AdminReversal } },
      );
      outcome.clicks += marked.modifiedCount;
      if (marked.modifiedCount > 0)
        for (const click of stillValid)
          experimentEpochs.add(click.experimentId, click.experimentEpoch);
    }
    const conversionMatch = {
      type: EventType.Conversion,
      clickId: trusted({ $in: page.map((click) => click.clickId) }),
      invalidReason: trusted({ $exists: false }),
    };
    const latest = await EventModel.findOne(conversionMatch).sort({ at: -1 }).select('at').lean();
    if (latest && (!outcome.lastConversionAt || latest.at > outcome.lastConversionAt))
      outcome.lastConversionAt = latest.at;
    if (latest) {
      // Conversions carry the experiment of their click (plan 13 D7).
      const tested = await EventModel.aggregate<{
        _id: { experimentId: Types.ObjectId; epoch: number };
      }>([
        { $match: { ...conversionMatch, experimentId: { $exists: true } } },
        { $group: { _id: { experimentId: '$experimentId', epoch: '$experimentEpoch' } } },
      ]);
      for (const row of tested) experimentEpochs.add(row._id.experimentId, row._id.epoch);
    }
    const marked = await EventModel.updateMany(conversionMatch, {
      $set: { reversedAt: new Date(), invalidReason: InvalidTrafficReason.AdminReversal },
    });
    outcome.conversions += marked.modifiedCount;
  };

  const cursor = EventModel.find({
    siteId,
    at: trusted({ $gte: from, $lt: to }),
    type: EventType.Click,
    clickId: trusted({ $exists: true }),
  })
    .select('_id clickId invalidReason experimentId experimentEpoch')
    .sort({ at: 1 })
    .lean()
    .cursor({ batchSize: CONVERSION_PAGE });
  let page: PageClick[] = [];
  for await (const click of cursor) {
    if (!click.clickId) continue;
    page.push({
      _id: click._id,
      clickId: click.clickId,
      valid: !click.invalidReason,
      experimentId: click.experimentId,
      experimentEpoch: click.experimentEpoch,
    });
    if (page.length >= CONVERSION_PAGE) {
      await handle(page);
      page = [];
    }
  }
  if (page.length > 0) await handle(page);
  return outcome;
}
