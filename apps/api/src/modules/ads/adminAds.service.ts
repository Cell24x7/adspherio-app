/**
 * Admin ad review and oversight (REV-01, ADM-04; plan 06 A2, A7, A8, A21). Every action is audit
 * logged and the advertiser is told about decisions.
 */
import {
  AD_REJECTION_REASON_LABELS,
  AdPausedBy,
  AdStatus,
  ExperimentStopReason,
  buildPageMeta,
  type AdInfo,
  type AdRejectionReason,
  type AiReviewInfo,
  type PageMeta,
} from '@adspherio/shared';
import { Types, trusted, type PipelineStage } from 'mongoose';

import { badRequest, conflict, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { SafeFetchError, safeFetch } from '@/lib/safeFetch';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { aiReviewInfo, recordReviewOutcome } from '@/modules/ai/review.service';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { syncCampaignWithAds } from '@/modules/campaigns/campaign.service';
import { CategoryModel } from '@/modules/categories/category.model';
import {
  restartExperimentsOfAd,
  stopExperimentsOfAd,
} from '@/modules/experiments/experiment.lifecycle';
import { notify } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { toSocialCampaignInfo } from '@/modules/social/social.info';
import { holdSocialCampaignForAd } from '@/modules/social/social.takedown';

import { AdModel } from './ad.model';
import { toAdInfo, type AdDoc } from './ad.service';

const oid = (id: string) => new Types.ObjectId(id);

export interface AdminAdItem extends AdInfo {
  advertiser: { id: string; name: string; email: string; businessName: string | null };
  campaign: { id: string; name: string; status: string };
  /** When the ad (or its change) entered the queue. */
  queuedAt: string | null;
  /** True when this queue entry is a change to an approved ad. */
  isChange: boolean;
  /** The AI review note (AIA-04), only a hint; `current` = about the version in review. */
  aiReview: AiReviewInfo | null;
}

async function withContext(ads: AdDoc[]): Promise<AdminAdItem[]> {
  const advertiserIds = [...new Set(ads.map((ad) => ad.advertiserId.toString()))].map(oid);
  const campaignIds = [...new Set(ads.map((ad) => ad.campaignId.toString()))].map(oid);
  const [users, profiles, campaigns] = await Promise.all([
    UserModel.find({ _id: trusted({ $in: advertiserIds }) })
      .select('name email')
      .lean(),
    AdvertiserProfileModel.find({ userId: trusted({ $in: advertiserIds }) })
      .select('userId businessName')
      .lean(),
    CampaignModel.find({ _id: trusted({ $in: campaignIds }) })
      .select('name status')
      .lean(),
  ]);
  const userById = new Map(users.map((row) => [row._id.toString(), row]));
  const profileById = new Map(profiles.map((row) => [row.userId.toString(), row]));
  const campaignById = new Map(campaigns.map((row) => [row._id.toString(), row]));
  return ads.map((ad) => {
    const user = userById.get(ad.advertiserId.toString());
    const campaign = campaignById.get(ad.campaignId.toString());
    const isChange = ad.status !== AdStatus.PendingReview && Boolean(ad.pendingChange);
    const queuedAt = isChange ? ad.pendingChange?.submittedAt : ad.submittedAt;
    return {
      ...toAdInfo(ad),
      advertiser: {
        id: ad.advertiserId.toString(),
        name: user?.name ?? 'Unknown',
        email: user?.email ?? '',
        businessName: profileById.get(ad.advertiserId.toString())?.businessName ?? null,
      },
      campaign: {
        id: ad.campaignId.toString(),
        name: campaign?.name ?? 'Unknown',
        status: campaign?.status ?? 'unknown',
      },
      queuedAt: queuedAt ? queuedAt.toISOString() : null,
      isChange,
      aiReview: aiReviewInfo(ad),
    };
  });
}

/** Ads waiting for a decision: new ads, and changes to approved ads whose video is ready. */
export const REVIEW_QUEUE_MATCH = {
  $or: [
    { status: AdStatus.PendingReview },
    {
      status: trusted({ $in: [AdStatus.Approved, AdStatus.Paused] }),
      pendingChange: trusted({ $exists: true }),
      $or: [
        { 'pendingChange.video': trusted({ $exists: false }) },
        { 'pendingChange.video.processing': 'ready' },
      ],
    },
  ],
};

export async function countReviewQueue(): Promise<number> {
  return AdModel.countDocuments(REVIEW_QUEUE_MATCH);
}

export async function listAdsForAdmin(filter: {
  page: number;
  limit: number;
  view: 'review' | 'all';
  status?: string | undefined;
  format?: string | undefined;
  advertiserId?: string | undefined;
}): Promise<{ items: AdminAdItem[]; meta: PageMeta }> {
  const match: Record<string, unknown> = filter.view === 'review' ? { ...REVIEW_QUEUE_MATCH } : {};
  if (filter.status) match.status = filter.status;
  if (filter.format) match.format = filter.format;
  if (filter.advertiserId) match.advertiserId = oid(filter.advertiserId);
  const pipeline: PipelineStage[] = [
    { $match: match },
    ...(filter.view === 'review'
      ? ([
          { $addFields: { queuedAt: { $ifNull: ['$pendingChange.submittedAt', '$submittedAt'] } } },
          { $sort: { queuedAt: 1, _id: 1 } },
        ] as PipelineStage[])
      : ([{ $sort: { createdAt: -1 } }] as PipelineStage[])),
    { $skip: (filter.page - 1) * filter.limit },
    { $limit: filter.limit },
  ];
  const [rows, total] = await Promise.all([
    AdModel.aggregate<AdDoc>(pipeline),
    AdModel.countDocuments(match),
  ]);
  return { items: await withContext(rows), meta: buildPageMeta(filter.page, filter.limit, total) };
}

async function loadAd(adId: string): Promise<AdDoc> {
  if (!Types.ObjectId.isValid(adId)) throw notFound('Ad not found');
  const ad = await AdModel.findById(adId).lean<AdDoc>();
  if (!ad) throw notFound('Ad not found');
  return ad;
}

export async function adDetailForAdmin(adId: string) {
  const ad = await loadAd(adId);
  const [item] = await withContext([ad]);
  const category = await CategoryModel.findOne({
    slug: ad.pendingChange?.categorySlug ?? ad.categorySlug,
  })
    .select('name sensitive')
    .lean();
  // M15 security fixes M6: approving the ad launches a social campaign with its own text, so the
  // reviewer sees that text here too.
  const campaign = await CampaignModel.findById(ad.campaignId).select('channel social').lean();
  return {
    ad: item!,
    social: campaign ? toSocialCampaignInfo(campaign) : null,
    category: category ? { name: category.name, sensitive: category.sensitive } : null,
    statusHistory: ad.statusHistory.map((entry) => ({
      status: entry.status,
      at: entry.at.toISOString(),
      reason: entry.reason ?? null,
      note: entry.note ?? null,
    })),
  };
}

export interface LinkCheck {
  url: string;
  ok: boolean;
  https: boolean;
  status: number | null;
  finalUrl: string | null;
  error: string | null;
}

/** Opens the landing URL (and the changed one) with the SSRF-safe fetch (A8). */
export async function checkLandingLinks(adId: string): Promise<LinkCheck[]> {
  const ad = await loadAd(adId);
  const urls = [
    ...new Set([ad.landingUrl, ad.pendingChange?.landingUrl].filter(Boolean) as string[]),
  ];
  return Promise.all(
    urls.map(async (url): Promise<LinkCheck> => {
      const https = url.startsWith('https://');
      try {
        const res = await safeFetch(url, { maxBytes: 256 * 1024 });
        return {
          url,
          ok: res.status >= 200 && res.status < 400,
          https,
          status: res.status,
          finalUrl: res.url,
          error: null,
        };
      } catch (error) {
        return {
          url,
          ok: false,
          https,
          status: null,
          finalUrl: null,
          error: error instanceof SafeFetchError ? error.message : 'Could not be reached',
        };
      }
    }),
  );
}

async function campaignName(ad: AdDoc): Promise<string> {
  return (
    (await CampaignModel.findById(ad.campaignId).select('name').lean())?.name ?? 'your campaign'
  );
}

/** Approves a new ad, or applies an approved ad's pending change. */
export async function approveAd(
  adId: string,
  input: { note?: string | undefined; categorySlug?: string | undefined },
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const ad = await loadAd(adId);
  if (input.categorySlug && !(await CategoryModel.exists({ slug: input.categorySlug })))
    throw badRequest('Unknown category', [{ path: 'categorySlug', message: 'Unknown category' }]);
  const review = {
    reviewedBy: oid(ctx.actorId!),
    reviewedAt: now,
    decision: 'approved' as const,
    ...(input.note ? { note: input.note } : {}),
  };

  if (ad.status === AdStatus.PendingReview) {
    if (ad.video && ad.video.processing !== 'ready') throw conflict('The video is not ready yet');
    const result = await AdModel.updateOne(
      { _id: ad._id, status: AdStatus.PendingReview },
      {
        $set: {
          status: AdStatus.Approved,
          review,
          ...(input.categorySlug ? { categorySlug: input.categorySlug } : {}),
        },
        $push: {
          statusHistory: {
            status: AdStatus.Approved,
            at: now,
            by: oid(ctx.actorId!),
            ...(input.note ? { note: input.note } : {}),
          },
        },
      },
    );
    if (result.modifiedCount !== 1)
      throw conflict('The ad changed meanwhile. Reload and try again.');
  } else if (
    ad.pendingChange &&
    (ad.status === AdStatus.Approved || ad.status === AdStatus.Paused)
  ) {
    const change = ad.pendingChange;
    if (change.video && change.video.processing !== 'ready')
      throw conflict('The new video is not ready yet');
    const result = await AdModel.updateOne(
      { _id: ad._id, 'pendingChange.submittedAt': change.submittedAt },
      {
        $set: {
          banners: change.banners,
          ...(change.video ? { video: change.video } : {}),
          ...(change.native ? { native: change.native } : {}),
          landingUrl: change.landingUrl,
          landingDomain: change.landingDomain,
          categorySlug: input.categorySlug ?? change.categorySlug,
          review,
        },
        $unset: { pendingChange: 1 },
        $push: {
          statusHistory: {
            status: ad.status,
            at: now,
            by: oid(ctx.actorId!),
            reason: 'change_approved',
            ...(input.note ? { note: input.note } : {}),
          },
        },
      },
    );
    if (result.modifiedCount !== 1)
      throw conflict('The ad changed meanwhile. Reload and try again.');
  } else {
    throw conflict('This ad is not waiting for review');
  }

  await audit(ctx, {
    action: 'ad.approve',
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status, categorySlug: ad.pendingChange?.categorySlug ?? ad.categorySlug },
    after: {
      status: ad.status === AdStatus.PendingReview ? AdStatus.Approved : ad.status,
      categorySlug: input.categorySlug ?? ad.pendingChange?.categorySlug ?? ad.categorySlug,
      change: ad.status !== AdStatus.PendingReview,
    },
    ...(input.note ? { note: input.note } : {}),
  });
  // Plan 16 A11: did the reviewer agree with the AI note?
  await recordReviewOutcome(ad, 'approved', now);
  // A/B test (plan 13 D4): an approved change is the new creative served, so a new epoch.
  if (ad.status !== AdStatus.PendingReview)
    await restartExperimentsOfAd(ad._id, 'creative_changed', ctx, now);
  await notify(ad.advertiserId, 'campaigns.ad_approved', {
    adName: ad.name,
    campaignName: await campaignName(ad),
    campaignId: ad.campaignId.toString(),
  });
  await syncCampaignWithAds(ad.campaignId, ctx, now);
}

export async function rejectAd(
  adId: string,
  input: { reason: AdRejectionReason; note?: string | undefined },
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const ad = await loadAd(adId);
  const review = {
    reviewedBy: oid(ctx.actorId!),
    reviewedAt: now,
    decision: 'rejected' as const,
    reason: input.reason,
    ...(input.note ? { note: input.note } : {}),
  };
  const historyEntry = (status: string, reason: string) => ({
    status,
    at: now,
    by: oid(ctx.actorId!),
    reason,
    ...(input.note ? { note: input.note } : {}),
  });

  let changeOnly = false;
  if (ad.status === AdStatus.PendingReview) {
    const result = await AdModel.updateOne(
      { _id: ad._id, status: AdStatus.PendingReview },
      {
        $set: { status: AdStatus.Rejected, review },
        $push: { statusHistory: historyEntry(AdStatus.Rejected, input.reason) },
      },
    );
    if (result.modifiedCount !== 1)
      throw conflict('The ad changed meanwhile. Reload and try again.');
  } else if (ad.pendingChange) {
    changeOnly = true;
    await AdModel.updateOne(
      { _id: ad._id },
      {
        $set: { review },
        $unset: { pendingChange: 1 },
        $push: { statusHistory: historyEntry(ad.status, `change_rejected:${input.reason}`) },
      },
    );
  } else {
    throw conflict('This ad is not waiting for review');
  }

  await audit(ctx, {
    action: changeOnly ? 'ad.reject_change' : 'ad.reject',
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status },
    after: {
      status: changeOnly ? ad.status : AdStatus.Rejected,
      reason: input.reason,
      note: input.note ?? null,
    },
  });
  await notify(ad.advertiserId, 'campaigns.ad_rejected', {
    adName: ad.name,
    campaignName: await campaignName(ad),
    campaignId: ad.campaignId.toString(),
    reason: AD_REJECTION_REASON_LABELS[input.reason],
    ...(input.note ? { note: input.note } : {}),
    ...(changeOnly ? { changeOnly: true } : {}),
  });
  // Plan 16 A11: did the reviewer agree with the AI note?
  await recordReviewOutcome(ad, 'rejected', now);
  // A/B test (plan 13 D5): a rejected variant ends the test. A rejected change does not: the
  // approved creative keeps running.
  if (!changeOnly)
    await stopExperimentsOfAd(ad._id, ExperimentStopReason.VariantRejected, ctx, now);
  if (!changeOnly) await syncCampaignWithAds(ad.campaignId, ctx, now);
}

/** Approves up to 50 ads; each one that cannot be approved is reported, not thrown. */
export async function bulkApproveAds(
  ids: string[],
  ctx: RequestContext,
  now = new Date(),
): Promise<{ approved: string[]; failed: { id: string; message: string }[] }> {
  const approved: string[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of ids) {
    try {
      await approveAd(id, {}, ctx, now);
      approved.push(id);
    } catch (error) {
      failed.push({ id, message: error instanceof Error ? error.message : 'Failed' });
    }
  }
  return { approved, failed };
}

/** ADM-04: pause or remove any ad, with a reason. The advertiser cannot undo it. */
export async function holdAd(
  adId: string,
  action: 'pause' | 'archive',
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const ad = await loadAd(adId);
  if (ad.status === AdStatus.Archived) throw conflict('This ad is already removed');
  if (action === 'pause' && ad.status !== AdStatus.Approved && ad.status !== AdStatus.Paused)
    throw conflict('Only approved ads can be paused. Reject or remove the others.');
  const status = action === 'pause' ? AdStatus.Paused : AdStatus.Archived;
  await AdModel.updateOne(
    { _id: ad._id },
    {
      $set: {
        status,
        adminHold: { action, reason, at: now, by: oid(ctx.actorId!) },
        ...(action === 'pause' ? { pausedBy: AdPausedBy.Admin } : {}),
      },
      ...(action === 'archive' ? { $unset: { pendingChange: 1, pausedBy: 1 } } : {}),
      $push: {
        statusHistory: {
          status,
          at: now,
          by: oid(ctx.actorId!),
          reason: `admin_${action}`,
          note: reason,
        },
      },
    },
  );
  await audit(ctx, {
    action: `ad.admin_${action}`,
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status },
    after: { status, reason },
  });
  await notify(ad.advertiserId, 'campaigns.ad_held', {
    adName: ad.name,
    campaignName: await campaignName(ad),
    campaignId: ad.campaignId.toString(),
    action: action === 'pause' ? 'paused' : 'removed',
    reason,
  });
  // A/B test (plan 13 D5): a removed variant ends the test; a paused one only stops counting.
  if (action === 'archive')
    await stopExperimentsOfAd(ad._id, ExperimentStopReason.VariantArchived, ctx, now);
  await syncCampaignWithAds(ad.campaignId, ctx, now);
  // Instagram, Facebook and Google (M15 security fixes M6): the takedown reaches the channel.
  await holdSocialCampaignForAd(ad.campaignId, ctx, now);
}

/** Lifts an admin pause: the ad runs again. Removed ads stay removed. */
export async function releaseAd(
  adId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const ad = await loadAd(adId);
  if (ad.adminHold?.action !== 'pause') throw conflict('This ad is not paused by an admin');
  await AdModel.updateOne(
    { _id: ad._id },
    {
      $set: { status: AdStatus.Approved },
      $unset: { adminHold: 1, pausedBy: 1 },
      $push: {
        statusHistory: {
          status: AdStatus.Approved,
          at: now,
          by: oid(ctx.actorId!),
          reason: 'admin_release',
        },
      },
    },
  );
  await audit(ctx, {
    action: 'ad.admin_release',
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status },
    after: { status: AdStatus.Approved },
  });
  await notify(ad.advertiserId, 'campaigns.ad_held', {
    adName: ad.name,
    campaignName: await campaignName(ad),
    campaignId: ad.campaignId.toString(),
    action: 'released',
  });
  // A/B test (plan 13 D4): a variant running again starts a new epoch.
  await restartExperimentsOfAd(ad._id, 'variant_running_again', ctx, now);
}
