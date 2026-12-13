/**
 * Conversion processor (CNV-02, plan 12 C1–C5). For each queued conversion call:
 * 1. find the goal by its public key (unknown keys are dropped: nobody to show them to)
 * 2. find the ad click by its click id; it may still be in the events queue, so a missing click is
 *    retried a few times before it is logged as unknown
 * 3. check the click: same advertiser, valid traffic, inside the click window
 * 4. store a `conversion` event that copies the click's dimensions, so the report rollups count it
 *    like any other event; the unique `dedupeKey` drops repeats: one per click for `one_per_click`
 *    goals (whatever the order id), one per order for `every` goals, and for `every` calls without
 *    an order id one per queued call (its nonce), so a job retry never counts twice
 * Browser calls (script and pixel) get at most MAX_BROWSER_CONVERSIONS_PER_CLICK conversions per
 * click and goal; signed postbacks have no such cap. Values above the cap are cut and flagged.
 * Every call, counted or not, is written to the hit log for "Test my setup".
 */
import {
  ConversionCounting,
  ConversionGoalStatus,
  ConversionHitResult,
  EventType,
  MICROS_PER_PAISE,
} from '@adspherio/shared';
import type { Types } from 'mongoose';

import type { ConversionsJobData } from '@/jobs/queues';
import { getSettings } from '@/modules/settings/settings.service';
import { EventModel } from '@/modules/events/event.model';

import { CONVERSION_HIT_TTL_DAYS, ConversionHitModel } from './conversionHit.model';
import { ConversionGoalModel } from './conversionGoal.model';

/** Thrown while the click may still arrive; the job retries. */
export class ClickNotYetStored extends Error {
  constructor() {
    super('click not stored yet');
    this.name = 'ClickNotYetStored';
  }
}

export interface ConversionOutcome {
  result: ConversionHitResult | 'unknown_goal';
}

const DAY_MS = 86_400_000;
/** Most conversions a browser (script or pixel) may add to one click for one goal. */
export const MAX_BROWSER_CONVERSIONS_PER_CLICK = 5;

/**
 * Processes one conversion call. `lastAttempt` is true on the final try: a click that is still
 * missing is then logged as unknown instead of retried.
 */
export async function processConversion(
  data: ConversionsJobData,
  { lastAttempt, now = Date.now() }: { lastAttempt: boolean; now?: number },
): Promise<ConversionOutcome> {
  const goal = await ConversionGoalModel.findOne({ key: data.goalKey }).lean();
  if (!goal) return { result: 'unknown_goal' };

  const at = new Date(now);
  const valuePaiseRaw = data.valuePaise ?? goal.defaultValuePaise ?? undefined;
  const business = await getSettings('business');
  const valuePaise =
    valuePaiseRaw === undefined
      ? undefined
      : Math.min(valuePaiseRaw, business.conversionMaxValuePaise);
  const valueCapped =
    valuePaiseRaw !== undefined && valuePaiseRaw > business.conversionMaxValuePaise;

  const log = async (
    result: ConversionHitResult,
    extra: { campaignId?: Types.ObjectId } = {},
  ): Promise<ConversionOutcome> => {
    await Promise.all([
      ConversionHitModel.create({
        at,
        advertiserId: goal.advertiserId,
        goalId: goal._id,
        source: data.source,
        result,
        ...(data.clickId ? { clickIdEnd: data.clickId.slice(-6) } : {}),
        ...(valuePaise !== undefined ? { valuePaise } : {}),
        ...(valueCapped ? { valueCapped: true } : {}),
        ...extra,
        expiresAt: new Date(now + CONVERSION_HIT_TTL_DAYS * DAY_MS),
      }),
      ConversionGoalModel.updateOne({ _id: goal._id }, { $set: { lastHitAt: at } }),
    ]);
    return { result };
  };

  if (goal.status !== ConversionGoalStatus.Active) return log(ConversionHitResult.GoalArchived);
  if (!data.clickId) return log(ConversionHitResult.NoClick);

  const click = await EventModel.findOne({ clickId: data.clickId, type: EventType.Click }).lean();
  if (!click) {
    if (!lastAttempt) throw new ClickNotYetStored();
    return log(ConversionHitResult.UnknownClick);
  }
  if (!click.advertiserId?.equals(goal.advertiserId)) return log(ConversionHitResult.UnknownClick);
  if (click.invalidReason) return log(ConversionHitResult.InvalidClick);
  if (now - click.at.getTime() > business.conversionClickWindowDays * DAY_MS)
    return log(ConversionHitResult.OutsideWindow);

  if (data.source !== 'postback') {
    const already = await EventModel.countDocuments({
      clickId: data.clickId,
      type: EventType.Conversion,
      goalId: goal._id,
    });
    if (already >= MAX_BROWSER_CONVERSIONS_PER_CLICK) return log(ConversionHitResult.ClickLimit);
  }

  const goalId = goal._id.toString();
  const dedupeKey =
    goal.counting === ConversionCounting.OnePerClick
      ? `cv:${goalId}:c:${data.clickId}`
      : data.orderHash
        ? `cv:${goalId}:o:${data.orderHash}`
        : data.nonce
          ? `cv:${goalId}:n:${data.nonce}`
          : undefined;
  try {
    await EventModel.create({
      type: EventType.Conversion,
      at,
      impressionId: click.impressionId,
      ...(dedupeKey ? { dedupeKey } : {}),
      advertiserId: click.advertiserId,
      campaignId: click.campaignId,
      adId: click.adId,
      publisherId: click.publisherId,
      siteId: click.siteId,
      adUnitId: click.adUnitId,
      ...(click.pricingModel ? { pricingModel: click.pricingModel } : {}),
      billable: false,
      costMicros: 0,
      ...(click.geo ? { geo: click.geo } : {}),
      ...(click.device ? { device: click.device } : {}),
      ...(click.os ? { os: click.os } : {}),
      clickId: data.clickId,
      // A/B test (plan 13 D7): the conversion counts for the variant of its click.
      ...(click.experimentId
        ? { experimentId: click.experimentId, experimentEpoch: click.experimentEpoch }
        : {}),
      // Interest of the page the click came from (plan 14 I10).
      ...(click.interest ? { interest: click.interest } : {}),
      goalId: goal._id,
      ...(valuePaise !== undefined ? { valueMicros: valuePaise * MICROS_PER_PAISE } : {}),
      ...(valueCapped ? { valueCapped: true } : {}),
      expiresAt: new Date(now + business.rawEventRetentionDays * DAY_MS),
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return log(ConversionHitResult.Duplicate);
    throw error;
  }
  return log(ConversionHitResult.Counted, click.campaignId ? { campaignId: click.campaignId } : {});
}
