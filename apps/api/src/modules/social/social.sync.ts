/**
 * The 15-minute sync (M15, plan 17 S8): first the changes that could not be pushed, then the
 * channel's state of every launched campaign: status, the channel's review and changes made on
 * the channel's own website (pause, resume, removal, budget, end date).
 *
 * Security fixes H1, M2 (2026-12-17): advertisers cannot use the channel's website (agency
 * model), so the channel may only make a campaign spend less, never more:
 * - while one of our changes waits to be pushed (`pendingPush`), the channel's state is not taken
 *   over (it would undo a pause that has not reached it yet);
 * - a channel answer it could not read properly (`readError`) changes nothing here;
 * - a lower budget, an earlier end date, a pause or a removal on the channel is taken over and
 *   audited; a higher budget, a later or removed end date, or a resume is pushed back to ours;
 * - a status counts as changed on the channel only when it differs from the last one we knew.
 */
import {
  CampaignStatus,
  ChannelCampaignStatus,
  ChannelReviewStatus,
  MICROS_PER_PAISE,
  SOCIAL_CHANNELS,
  SOCIAL_CHANNEL_LABELS,
  type SocialChannel,
} from '@adspherio/shared';
import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { FINAL_STATUSES } from '@/modules/campaigns/campaign.status';
import { notify } from '@/modules/notifications/notification.service';

import { callChannel, markJobRun } from './connection.service';
import { desiredChannelState } from './mapping';
import type { ChannelCampaignState } from './providers';
import { pushStatus, pushUpdate, retryPendingPushes, type SocialCampaignDoc } from './social.push';
import { socialActive } from './social.switch';

export interface SyncResult {
  campaigns: number;
  changed: number;
  reviews: number;
  pushes: { retried: number; failed: number };
  errors: number;
}

/** Same instant to the second: Meta and Google keep end times in whole seconds. */
const sameTime = (a: Date | null | undefined, b: Date | null | undefined) =>
  (a ? Math.floor(a.getTime() / 1000) : null) === (b ? Math.floor(b.getTime() / 1000) : null);

/** Groups launched campaigns by channel and account. */
function byAccount(rows: SocialCampaignDoc[]) {
  const groups = new Map<
    string,
    { channel: SocialChannel; account: string; rows: SocialCampaignDoc[] }
  >();
  for (const row of rows) {
    const account = row.social?.externalIds?.accountId;
    if (!account) continue;
    const key = `${row.channel}:${account}`;
    const group = groups.get(key) ?? { channel: row.channel as SocialChannel, account, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Applies one campaign's channel state. Returns what changed. */
async function applyState(
  campaign: SocialCampaignDoc,
  state: ChannelCampaignState,
  now: Date,
): Promise<{ changed: boolean; review: boolean }> {
  const social = campaign.social!;
  const label = SOCIAL_CHANNEL_LABELS[campaign.channel as SocialChannel];
  const notice = {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
    channel: label,
  };
  let changed = false;
  let reviewChanged = false;
  const set: Record<string, unknown> = {
    'social.lastSyncAt': now,
    'social.channelStatus': state.status,
  };

  // The channel's review (S7).
  if (
    state.review.status !== social.review.status ||
    (state.review.reason ?? null) !== (social.review.reason ?? null)
  ) {
    reviewChanged = true;
    set['social.review'] = {
      status: state.review.status,
      ...(state.review.reason ? { reason: state.review.reason.slice(0, 500) } : {}),
      at: now,
    };
    await audit(SYSTEM_CONTEXT, {
      action: 'social.review',
      targetType: 'campaign',
      targetId: campaign._id,
      before: { review: social.review.status },
      after: { review: state.review.status, reason: state.review.reason },
    });
    if (state.review.status === ChannelReviewStatus.Rejected)
      await notify(campaign.advertiserId, 'campaigns.social_review_rejected', {
        ...notice,
        reason: state.review.reason ?? 'No reason given',
      });
  }

  // Budget and end date changed on the channel (S8, M2): only less spend is taken over.
  const waiting = social.pendingPush === true;
  const unreadable = Boolean(state.readError);
  let pushOursBack = false;
  const channelDaily = Math.floor(state.dailyBudgetMicros / MICROS_PER_PAISE);
  const ourChannelDaily = social.channelDailyBudgetPaise ?? null;
  if (!waiting && !unreadable && ourChannelDaily !== null && channelDaily !== ourChannelDaily) {
    if (channelDaily > 0 && channelDaily < ourChannelDaily) {
      const feeBps = social.feeBps ?? 0;
      const daily = Math.round((channelDaily * (10_000 + feeBps)) / 10_000);
      set['social.channelDailyBudgetPaise'] = channelDaily;
      set.dailyBudgetPaise = daily;
      changed = true;
      await audit(SYSTEM_CONTEXT, {
        action: 'social.sync_conflict',
        targetType: 'campaign',
        targetId: campaign._id,
        before: { dailyBudgetPaise: campaign.dailyBudgetPaise },
        after: { dailyBudgetPaise: daily, channelDailyBudgetPaise: channelDaily },
        note: 'Daily budget lowered on the channel; taken over',
      });
    } else {
      pushOursBack = true;
      await audit(SYSTEM_CONTEXT, {
        action: 'social.sync_conflict',
        targetType: 'campaign',
        targetId: campaign._id,
        before: { channelDailyBudgetPaise: channelDaily },
        after: { channelDailyBudgetPaise: ourChannelDaily },
        note: 'Daily budget raised or missing on the channel; ours pushed back',
      });
    }
  }
  const ourEnd = campaign.schedule.endAt ?? null;
  if (
    !waiting &&
    !unreadable &&
    !sameTime(state.endAt, ourEnd) &&
    !FINAL_STATUSES.includes(campaign.status)
  ) {
    if (state.endAt && (!ourEnd || state.endAt.getTime() < ourEnd.getTime())) {
      set['schedule.endAt'] = state.endAt;
      changed = true;
      await audit(SYSTEM_CONTEXT, {
        action: 'social.sync_conflict',
        targetType: 'campaign',
        targetId: campaign._id,
        before: { endAt: ourEnd?.toISOString() ?? null },
        after: { endAt: state.endAt.toISOString() },
        note: 'End date brought forward on the channel; taken over',
      });
    } else {
      pushOursBack = true;
      await audit(SYSTEM_CONTEXT, {
        action: 'social.sync_conflict',
        targetType: 'campaign',
        targetId: campaign._id,
        before: { endAt: state.endAt?.toISOString() ?? null },
        after: { endAt: ourEnd?.toISOString() ?? null },
        note: 'End date removed or moved later on the channel; ours pushed back',
      });
    }
  }
  await CampaignModel.updateOne({ _id: campaign._id }, { $set: set });
  if (pushOursBack) {
    await pushUpdate(campaign, SYSTEM_CONTEXT, now);
    changed = true;
  }
  if (waiting || unreadable) {
    if (unreadable)
      logger.warn(
        { campaignId: campaign._id.toString(), readError: state.readError },
        'social sync: channel answer not understood, nothing taken over',
      );
    return { changed, review: reviewChanged };
  }

  // Status (S8).
  const want = desiredChannelState(campaign.status);
  const conflict = async (
    to: CampaignStatus,
    reason: string,
    why: 'channel' | 'removed' | null,
  ) => {
    const moved = await moveCampaign(campaign, to, SYSTEM_CONTEXT, {
      now,
      reason,
      fromChannel: true,
    });
    if (!moved) return;
    changed = true;
    await audit(SYSTEM_CONTEXT, {
      action: 'social.sync_conflict',
      targetType: 'campaign',
      targetId: campaign._id,
      before: { status: campaign.status },
      after: { status: to, channelStatus: state.status },
      note: 'Status changed on the channel; the channel wins',
    });
    if (why) await notify(campaign.advertiserId, 'campaigns.social_paused', { ...notice, why });
  };
  const holdAgain = async () => {
    await pushStatus(
      { ...campaign, social: { ...social, channelStatus: state.status } },
      SYSTEM_CONTEXT,
      now,
    );
    changed = true;
    await audit(SYSTEM_CONTEXT, {
      action: 'social.sync_conflict',
      targetType: 'campaign',
      targetId: campaign._id,
      before: { channelStatus: state.status },
      after: { channelStatus: want === 'stopped' ? 'removed' : want, status: campaign.status },
      note: 'Changed on the channel while Adspherio holds the campaign; held again',
    });
  };
  // A status differs from ours either because the channel changed it (it differs from the last
  // state we knew) or because our change has not reached it; only the first is taken over.
  const movedOnChannel = state.status !== (social.channelStatus ?? null);
  if (state.status === ChannelCampaignStatus.Removed) {
    if (!FINAL_STATUSES.includes(campaign.status))
      await conflict(CampaignStatus.Stopped, 'channel_removed', 'removed');
  } else if (state.status === ChannelCampaignStatus.Paused && want === 'active') {
    // A pause on the channel only spends less: taken over when it really happened there.
    if (movedOnChannel) await conflict(CampaignStatus.Paused, 'channel_paused', 'channel');
    else await holdAgain();
  } else if (state.status === ChannelCampaignStatus.Active && want !== 'active') {
    // Never resumed from the channel (H1): ours is pushed back.
    await holdAgain();
  }
  return { changed, review: reviewChanged };
}

/** One sync run (the `social.sync` job, every 15 minutes). Does nothing while switched off. */
export async function syncSocialCampaigns(now = new Date()): Promise<SyncResult> {
  const result: SyncResult = {
    campaigns: 0,
    changed: 0,
    reviews: 0,
    pushes: { retried: 0, failed: 0 },
    errors: 0,
  };
  if (!(await socialActive())) return result;
  result.pushes = await retryPendingPushes(now);
  const rows = await CampaignModel.find({
    channel: trusted({ $in: SOCIAL_CHANNELS }),
    'social.externalIds.campaignId': trusted({ $exists: true }),
    $or: [
      { status: trusted({ $nin: FINAL_STATUSES }) },
      // Ended here but maybe not yet removed on the channel.
      { 'social.channelStatus': trusted({ $ne: ChannelCampaignStatus.Removed }) },
    ],
  }).lean<SocialCampaignDoc[]>();
  const synced = new Set<SocialChannel>();
  for (const group of byAccount(rows)) {
    let states: ChannelCampaignState[];
    try {
      states = await callChannel(group.channel, 'readCampaigns', (provider, call) =>
        provider.readCampaigns(
          call,
          group.account,
          group.rows.map((row) => row.social!.externalIds!.campaignId!),
        ),
      );
    } catch (error) {
      result.errors += 1;
      logger.warn({ channel: group.channel, err: error }, 'social sync: read failed');
      continue;
    }
    synced.add(group.channel);
    for (const campaign of group.rows) {
      const state = states.find(
        (item) => item.campaignId === campaign.social!.externalIds!.campaignId,
      );
      if (!state) continue;
      result.campaigns += 1;
      try {
        const outcome = await applyState(campaign, state, now);
        if (outcome.changed) result.changed += 1;
        if (outcome.review) result.reviews += 1;
      } catch (error) {
        result.errors += 1;
        logger.warn(
          { campaignId: campaign._id.toString(), err: error },
          'social sync: apply failed',
        );
      }
    }
  }
  for (const channel of synced) await markJobRun(channel, 'lastSyncAt', now);
  return result;
}
