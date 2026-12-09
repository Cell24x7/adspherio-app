/**
 * Scheduled campaign work (CMP-06, plan 06 A19).
 * - `campaignsTick` (every minute): start scheduled campaigns whose start has come; complete
 *   campaigns whose end has passed.
 * - `campaignsDailyReset` (00:00 IST): campaigns that hit their daily budget run again.
 * - `onDailyBudgetReached` / `onBudgetFinished`: called by spend tracking (WAL-05, M6).
 */
import { CampaignStatus } from '@adspherio/shared';
import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { notify } from '@/modules/notifications/notification.service';

import { CampaignModel, type Campaign } from './campaign.model';
import { moveCampaign } from './campaign.service';

type Row = Pick<Campaign, '_id' | 'status' | 'name' | 'advertiserId' | 'schedule'>;
const FIELDS = '_id status name advertiserId schedule';

/** Statuses that end when the end date passes. Admin pauses end too: the dates still apply. */
const ENDABLE: CampaignStatus[] = [
  CampaignStatus.Scheduled,
  CampaignStatus.Active,
  CampaignStatus.Paused,
  CampaignStatus.PausedByAdmin,
  CampaignStatus.PausedInsufficientFunds,
  CampaignStatus.DailyBudgetReached,
];

async function complete(row: Row, why: string, reason: string, now: Date): Promise<boolean> {
  const moved = await moveCampaign(row, CampaignStatus.Completed, SYSTEM_CONTEXT, {
    now,
    reason,
    unset: { adminHold: 1 },
  });
  if (moved)
    await notify(row.advertiserId, 'campaigns.completed', {
      campaignName: row.name,
      campaignId: row._id.toString(),
      why,
    });
  return moved;
}

export async function campaignsTick(
  now = new Date(),
): Promise<{ started: number; completed: number }> {
  let completed = 0;
  const ending = await CampaignModel.find({
    status: trusted({ $in: ENDABLE }),
    'schedule.endAt': trusted({ $lte: now }),
  })
    .select(FIELDS)
    .limit(1_000)
    .lean<Row[]>();
  for (const row of ending) {
    if (await complete(row, 'its end date has passed.', 'end_date', now)) completed++;
  }

  let started = 0;
  const starting = await CampaignModel.find({
    status: CampaignStatus.Scheduled,
    'schedule.startAt': trusted({ $lte: now }),
  })
    .select(FIELDS)
    .limit(1_000)
    .lean<Row[]>();
  for (const row of starting) {
    if (
      await moveCampaign(row, CampaignStatus.Active, SYSTEM_CONTEXT, { now, reason: 'start_date' })
    ) {
      started++;
      await notify(row.advertiserId, 'campaigns.started', {
        campaignName: row.name,
        campaignId: row._id.toString(),
      });
    }
  }
  if (started || completed) logger.info({ started, completed }, 'campaign schedule tick');
  return { started, completed };
}

export async function campaignsDailyReset(now = new Date()): Promise<{ resumed: number }> {
  const rows = await CampaignModel.find({ status: CampaignStatus.DailyBudgetReached })
    .select(FIELDS)
    .lean<Row[]>();
  let resumed = 0;
  for (const row of rows) {
    if (row.schedule.endAt && row.schedule.endAt <= now) continue; // the tick completes it
    if (
      await moveCampaign(row, CampaignStatus.Active, SYSTEM_CONTEXT, { now, reason: 'daily_reset' })
    )
      resumed++;
  }
  logger.info({ resumed }, 'daily budgets reset');
  return { resumed };
}

/** WAL-05 (M6): today's spend reached the daily budget. */
export async function onDailyBudgetReached(campaignId: string, now = new Date()): Promise<void> {
  const row = await CampaignModel.findById(campaignId).select(FIELDS).lean<Row>();
  if (row?.status !== CampaignStatus.Active) return;
  if (
    await moveCampaign(row, CampaignStatus.DailyBudgetReached, SYSTEM_CONTEXT, {
      now,
      reason: 'daily_budget',
    })
  )
    await notify(row.advertiserId, 'campaigns.daily_budget_reached', {
      campaignName: row.name,
      campaignId: row._id.toString(),
    });
}

/** WAL-05 (M6): the total budget is used up. */
export async function onBudgetFinished(campaignId: string, now = new Date()): Promise<void> {
  const row = await CampaignModel.findById(campaignId).select(FIELDS).lean<Row>();
  if (!row || !ENDABLE.includes(row.status)) return;
  if (await complete(row, 'its total budget is used up.', 'budget_used', now))
    await notify(row.advertiserId, 'campaigns.budget_finished', {
      campaignName: row.name,
      campaignId: row._id.toString(),
    });
}
