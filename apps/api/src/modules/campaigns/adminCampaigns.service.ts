/**
 * Admin oversight of campaigns (ADM-04, plan 06 A21): list all, open any, pause or stop with a
 * reason, release an admin pause. The advertiser is notified and every action is audit logged.
 */
import {
  AdStatus,
  CampaignStatus,
  type CampaignDetail,
  type CampaignInfo,
  type PageMeta,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { conflict } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { toAdInfo, type AdDoc } from '@/modules/ads/ad.service';
import { audit } from '@/modules/audit/audit.service';
import { notify } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { CampaignModel } from './campaign.model';
import { FINAL_STATUSES, runningStatusFor } from './campaign.status';
import {
  listCampaigns,
  loadCampaign,
  moveCampaign,
  toCampaignDetail,
  type CampaignListFilter,
} from './campaign.service';

export interface AdminCampaignItem extends CampaignInfo {
  advertiser: { id: string; name: string; email: string; businessName: string | null };
}

async function advertisersFor(ids: string[]) {
  const objectIds = [...new Set(ids)].map((id) => new Types.ObjectId(id));
  const [users, profiles] = await Promise.all([
    UserModel.find({ _id: trusted({ $in: objectIds }) })
      .select('name email')
      .lean(),
    AdvertiserProfileModel.find({ userId: trusted({ $in: objectIds }) })
      .select('userId businessName')
      .lean(),
  ]);
  const userById = new Map(users.map((row) => [row._id.toString(), row]));
  const profileById = new Map(profiles.map((row) => [row.userId.toString(), row]));
  return (id: string) => ({
    id,
    name: userById.get(id)?.name ?? 'Unknown',
    email: userById.get(id)?.email ?? '',
    businessName: profileById.get(id)?.businessName ?? null,
  });
}

export async function listCampaignsForAdmin(
  filter: CampaignListFilter,
): Promise<{ items: AdminCampaignItem[]; meta: PageMeta }> {
  const { items, meta } = await listCampaigns(filter);
  const owners = await CampaignModel.find({
    _id: trusted({ $in: items.map((item) => new Types.ObjectId(item.id)) }),
  })
    .select('advertiserId')
    .lean();
  const ownerById = new Map(owners.map((row) => [row._id.toString(), row.advertiserId.toString()]));
  const ownerIds = items.map((item) => ownerById.get(item.id) ?? '');
  const advertiser = await advertisersFor(ownerIds);
  return {
    items: items.map((item, index) => ({ ...item, advertiser: advertiser(ownerIds[index]!) })),
    meta,
  };
}

export async function campaignDetailForAdmin(campaignId: string): Promise<{
  campaign: CampaignDetail & { advertiser: AdminCampaignItem['advertiser'] };
  ads: ReturnType<typeof toAdInfo>[];
}> {
  const campaign = await loadCampaign(campaignId);
  const advertiser = await advertisersFor([campaign.advertiserId.toString()]);
  const ads = await AdModel.find({ campaignId: campaign._id })
    .sort({ createdAt: 1 })
    .lean<AdDoc[]>();
  return {
    campaign: {
      ...(await toCampaignDetail(campaign)),
      advertiser: advertiser(campaign.advertiserId.toString()),
    },
    ads: ads.map(toAdInfo),
  };
}

export async function adminPauseCampaign(
  campaignId: string,
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await loadCampaign(campaignId);
  if (campaign.status === CampaignStatus.PausedByAdmin)
    throw conflict('This campaign is already paused by an admin');
  if (campaign.status === CampaignStatus.Draft || FINAL_STATUSES.includes(campaign.status))
    throw conflict('Only submitted campaigns that have not ended can be paused');
  const moved = await moveCampaign(campaign, CampaignStatus.PausedByAdmin, ctx, {
    now,
    reason: 'admin_pause',
    note: reason,
    set: { adminHold: { reason, at: now, by: new Types.ObjectId(ctx.actorId!) } },
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.admin_pause',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.PausedByAdmin, reason },
  });
  await notify(campaign.advertiserId, 'campaigns.admin_action', {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
    action: 'paused',
    reason,
  });
}

export async function adminStopCampaign(
  campaignId: string,
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await loadCampaign(campaignId);
  if (FINAL_STATUSES.includes(campaign.status)) throw conflict('This campaign has already ended');
  const moved = await moveCampaign(campaign, CampaignStatus.Stopped, ctx, {
    now,
    reason: 'admin_stop',
    note: reason,
    unset: { adminHold: 1 },
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await AdModel.updateMany({ campaignId: campaign._id }, { $unset: { pendingChange: 1 } });
  await audit(ctx, {
    action: 'campaign.admin_stop',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: CampaignStatus.Stopped, reason },
  });
  await notify(campaign.advertiserId, 'campaigns.admin_action', {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
    action: 'stopped',
    reason,
  });
}

/** Lifts an admin pause. The campaign goes where its ads and dates say. */
export async function adminReleaseCampaign(
  campaignId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const campaign = await loadCampaign(campaignId);
  if (campaign.status !== CampaignStatus.PausedByAdmin)
    throw conflict('This campaign is not paused by an admin');
  const [approved, pending] = await Promise.all([
    AdModel.countDocuments({
      campaignId: campaign._id,
      status: trusted({ $in: [AdStatus.Approved, AdStatus.Paused] }),
    }),
    AdModel.countDocuments({ campaignId: campaign._id, status: AdStatus.PendingReview }),
  ]);
  const next =
    approved > 0
      ? runningStatusFor(campaign.schedule, now)
      : pending > 0
        ? CampaignStatus.PendingReview
        : CampaignStatus.Rejected;
  const moved = await moveCampaign(campaign, next, ctx, {
    now,
    reason: 'admin_release',
    unset: { adminHold: 1 },
  });
  if (!moved) throw conflict('The campaign changed meanwhile. Reload and try again.');
  await audit(ctx, {
    action: 'campaign.admin_release',
    targetType: 'campaign',
    targetId: campaign._id,
    before: { status: campaign.status },
    after: { status: next },
  });
  await notify(campaign.advertiserId, 'campaigns.admin_action', {
    campaignName: campaign.name,
    campaignId: campaign._id.toString(),
    action: 'released',
  });
}
