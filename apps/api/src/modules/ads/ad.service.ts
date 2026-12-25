/**
 * Advertiser ads inside a campaign (CRE-01..03; plan 06 A5–A7).
 * - In a draft campaign, ads stay drafts until the campaign is submitted.
 * - In a submitted campaign, a new or fixed ad goes to review at once (a video once it is ready).
 * - Edits to an approved ad's images, video, native texts, landing URL or category wait in
 *   `pendingChange`; the approved version keeps running until the change is approved.
 */
import {
  AD_POLICY_VERSION,
  AdFormat,
  AdPausedBy,
  AdStatus,
  CampaignStatus,
  ExperimentStopReason,
  addUtmTags,
  landingDomainOf,
  nativeCtaLabel,
  type AdBannerInfo,
  type AdCreativeInfo,
  type AdInfo,
  type AdNativeImageInfo,
  type AdNativeInfo,
  type AdRequest,
  type AdVideoInfo,
  type NativeCtaKey,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { enqueueMedia } from '@/jobs/queues';
import { badRequest, conflict, notFound } from '@/lib/errors';
import { SYSTEM_CONTEXT, type RequestContext } from '@/lib/requestContext';
import { queueAiReviews } from '@/modules/ai/reviewQueue';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { FINAL_STATUSES } from '@/modules/campaigns/campaign.status';
import { ownCampaign, syncCampaignWithAds } from '@/modules/campaigns/campaign.service';
import { CategoryModel } from '@/modules/categories/category.model';
import {
  restartExperimentsOfAd,
  stopExperimentsOfAd,
} from '@/modules/experiments/experiment.lifecycle';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import {
  existingFiles,
  existingNativeImages,
  resolveBanner,
  resolveNativeImage,
  resolveVideo,
  type StoredBanner,
  type StoredNativeImage,
} from './ad.creative';
import { assertAdChangeAllowed } from '@/modules/social/social.takedown';

import { AdModel, type Ad } from './ad.model';

export type AdDoc = Ad & { createdAt: Date; updatedAt: Date };
type VideoDoc = NonNullable<Ad['video']>;
type NativeDoc = NonNullable<Ad['native']>;
type NativeImageDoc = NonNullable<NativeDoc['squareImage']>;
interface BannerDoc {
  sizeKey: string;
  size: { width: number; height: number };
  file: { key: string; url?: string | null; mime: string; bytes: number };
}

const MAX_ADS_PER_CAMPAIGN = 20;
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const oid = (id: string) => new Types.ObjectId(id);

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

function bannerInfo(banner: BannerDoc): AdBannerInfo {
  return {
    size: banner.sizeKey,
    width: banner.size.width,
    height: banner.size.height,
    key: banner.file.key,
    url: banner.file.url ?? '',
    mime: banner.file.mime,
    bytes: banner.file.bytes,
  };
}

function videoInfo(video: VideoDoc | null | undefined): AdVideoInfo | null {
  if (!video) return null;
  return {
    key: video.file.key,
    url: video.file.url ?? '',
    mime: video.file.mime,
    bytes: video.file.bytes,
    processing: video.processing,
    processingError: video.processingError ?? null,
    durationMs: video.durationMs ?? null,
    width: video.size?.width ?? null,
    height: video.size?.height ?? null,
    aspectRatio: video.aspectRatio ?? null,
    posterUrl: video.poster?.url ?? null,
    transcodedUrl: video.transcoded?.url ?? null,
    skippable: video.skippable,
    skipAfterSeconds: video.skipAfterSeconds ?? null,
    ctaText: video.ctaText ?? null,
    companionBanner: video.companionBanner ? bannerInfo(video.companionBanner) : null,
  };
}

function nativeImageInfo(image: NativeImageDoc): AdNativeImageInfo {
  return {
    key: image.file.key,
    url: image.file.url ?? '',
    mime: image.file.mime,
    bytes: image.file.bytes,
    width: image.size.width,
    height: image.size.height,
    smallUrl: image.small.url ?? '',
  };
}

function nativeInfo(native: NativeDoc | null | undefined): AdNativeInfo | null {
  if (!native) return null;
  return {
    headline: native.headline,
    body: native.body,
    brandName: native.brandName,
    ctaKey: native.ctaKey,
    ctaLabel: nativeCtaLabel(native.ctaKey),
    image: nativeImageInfo(native.image),
    squareImage: native.squareImage ? nativeImageInfo(native.squareImage) : null,
    logo: nativeImageInfo(native.logo),
  };
}

const creativeInfo = (source: {
  banners: BannerDoc[];
  video?: VideoDoc | null;
  native?: NativeDoc | null;
  landingUrl: string;
  landingDomain: string;
}): AdCreativeInfo => ({
  banners: source.banners.map(bannerInfo),
  video: videoInfo(source.video),
  native: nativeInfo(source.native),
  landingUrl: source.landingUrl,
  landingDomain: source.landingDomain,
});

export function toAdInfo(ad: AdDoc): AdInfo {
  return {
    id: ad._id.toString(),
    campaignId: ad.campaignId.toString(),
    name: ad.name,
    format: ad.format,
    status: ad.status,
    ...creativeInfo(ad),
    altText: ad.altText ?? null,
    categorySlug: ad.categorySlug,
    appendClickId: ad.appendClickId !== false,
    policyAcceptedAt: iso(ad.policyAcceptedAt),
    review: ad.review
      ? {
          decision: ad.review.decision,
          reason: ad.review.reason ?? null,
          note: ad.review.note ?? null,
          at: ad.review.reviewedAt.toISOString(),
        }
      : null,
    pendingChange: ad.pendingChange
      ? {
          ...creativeInfo(ad.pendingChange),
          categorySlug: ad.pendingChange.categorySlug,
          submittedAt: ad.pendingChange.submittedAt.toISOString(),
        }
      : null,
    adminHold: ad.adminHold
      ? {
          action: ad.adminHold.action,
          reason: ad.adminHold.reason,
          at: ad.adminHold.at.toISOString(),
        }
      : null,
    pausedBy: ad.status === AdStatus.Paused ? (ad.pausedBy ?? null) : null,
    submittedAt: iso(ad.submittedAt),
    createdAt: ad.createdAt.toISOString(),
    updatedAt: ad.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

export async function ownAd(advertiserId: string, adId: string): Promise<AdDoc> {
  if (!Types.ObjectId.isValid(adId)) throw notFound('Ad not found');
  const ad = await AdModel.findOne({
    _id: oid(adId),
    advertiserId: oid(advertiserId),
  }).lean<AdDoc>();
  if (!ad) throw notFound('Ad not found');
  return ad;
}

export async function listAds(
  advertiserId: string,
  campaignId: string,
  includeArchived: boolean,
): Promise<AdInfo[]> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  const ads = await AdModel.find({
    campaignId: campaign._id,
    ...(includeArchived ? {} : { status: trusted({ $ne: AdStatus.Archived }) }),
  })
    .sort({ createdAt: 1 })
    .lean<AdDoc[]>();
  return ads.map(toAdInfo);
}

// ---------------------------------------------------------------------------------------------
// Building the creative from a request
// ---------------------------------------------------------------------------------------------

interface StoredNative {
  headline: string;
  body: string;
  brandName: string;
  ctaKey: NativeCtaKey;
  image: StoredNativeImage;
  squareImage?: StoredNativeImage;
  logo: StoredNativeImage;
}

interface BuiltCreative {
  banners: StoredBanner[];
  video?: Record<string, unknown>;
  native?: StoredNative;
  /** Video file that the media job must process, if any. */
  newVideoKey?: string;
  landingUrl: string;
  landingDomain: string;
  categorySlug: string;
}

async function assertCategory(slug: string, path = 'categorySlug'): Promise<void> {
  if (!(await CategoryModel.exists({ slug, active: true })))
    throw badRequest('Choose a category from the list', [{ path, message: 'Unknown category' }]);
}

/** The stored video (live or pending) that has this file, to keep its processing results. */
function knownVideo(ad: AdDoc | null, key: string): VideoDoc | undefined {
  if (ad?.video?.file.key === key) return ad.video;
  if (ad?.pendingChange?.video?.file.key === key) return ad.pendingChange.video;
  return undefined;
}

async function buildCreative(
  input: AdRequest,
  advertiserId: string,
  campaignId: string,
  ad: AdDoc | null,
): Promise<BuiltCreative> {
  await assertCategory(input.categorySlug);
  const existing = existingFiles(ad);
  const landingUrl =
    input.addUtm === false
      ? input.landingUrl
      : addUtmTags(input.landingUrl, { medium: input.format, campaign: campaignId });
  const base = {
    landingUrl,
    landingDomain: landingDomainOf(landingUrl),
    categorySlug: input.categorySlug,
  };

  if (input.format === AdFormat.Native) {
    // Native (NAT-01, plan 14 N2, N4): texts come checked from the schema; each image is checked,
    // re-encoded and copied small, unless the ad already has it.
    const images = existingNativeImages(ad);
    const { native } = input;
    const image = await resolveNativeImage(
      'image',
      native.imageKey,
      advertiserId,
      'native.imageKey',
      images,
    );
    const squareImage = native.squareImageKey
      ? await resolveNativeImage(
          'squareImage',
          native.squareImageKey,
          advertiserId,
          'native.squareImageKey',
          images,
        )
      : undefined;
    const logo = await resolveNativeImage(
      'logo',
      native.logoKey,
      advertiserId,
      'native.logoKey',
      images,
    );
    return {
      ...base,
      banners: [],
      native: {
        headline: native.headline,
        body: native.body,
        brandName: native.brandName,
        ctaKey: native.ctaKey,
        image,
        ...(squareImage ? { squareImage } : {}),
        logo,
      },
    };
  }

  if (input.format === AdFormat.Banner) {
    const banners: StoredBanner[] = [];
    for (const [index, banner] of input.banners.entries())
      banners.push(
        await resolveBanner(banner, advertiserId, `banners.${index.toString()}.fileKey`, existing),
      );
    return { ...base, banners };
  }

  const settings = await getSettings('business');
  const { file, isNew } = await resolveVideo(input.videoKey, advertiserId, existing);
  const companion = input.companionBanner
    ? await resolveBanner(input.companionBanner, advertiserId, 'companionBanner.fileKey', existing)
    : undefined;
  const known = isNew ? undefined : knownVideo(ad, file.key);
  const processed = known
    ? {
        processing: known.processing,
        ...(known.processingError ? { processingError: known.processingError } : {}),
        ...(known.durationMs ? { durationMs: known.durationMs } : {}),
        ...(known.size ? { size: known.size } : {}),
        ...(known.aspectRatio ? { aspectRatio: known.aspectRatio } : {}),
        ...(known.codec ? { codec: known.codec } : {}),
        ...(known.poster ? { poster: known.poster } : {}),
        ...(known.transcoded ? { transcoded: known.transcoded } : {}),
      }
    : { processing: 'pending' };
  return {
    ...base,
    banners: [],
    video: {
      file,
      ...processed,
      skippable: input.skippable,
      ...(input.skippable ? { skipAfterSeconds: settings.skipAfterSeconds } : {}),
      ...(input.ctaText ? { ctaText: input.ctaText } : {}),
      ...(companion ? { companionBanner: companion } : {}),
    },
    ...(known ? {} : { newVideoKey: file.key }),
  };
}

/** A stable description of what needs review, to compare an edit with the live version. */
function creativeKey(source: {
  banners: { sizeKey: string; file: { key: string } }[];
  video?:
    | { file: { key: string }; companionBanner?: { file: { key: string } } | null }
    | null
    | Record<string, unknown>;
  native?: {
    headline: string;
    body: string;
    brandName: string;
    ctaKey: string;
    image: { file: { key: string } };
    squareImage?: { file: { key: string } } | null;
    logo: { file: { key: string } };
  } | null;
  landingUrl: string;
  categorySlug: string;
}): string {
  const native = source.native;
  const video = source.video as
    | { file: { key: string }; companionBanner?: { file: { key: string } } | null }
    | null
    | undefined;
  return JSON.stringify({
    banners: source.banners.map((banner) => `${banner.sizeKey}:${banner.file.key}`).sort(),
    video: video?.file.key ?? null,
    companion: video?.companionBanner?.file.key ?? null,
    native: native
      ? [
          native.headline,
          native.body,
          native.brandName,
          native.ctaKey,
          native.image.file.key,
          native.squareImage?.file.key ?? null,
          native.logo.file.key,
        ]
      : null,
    landingUrl: source.landingUrl,
    category: source.categorySlug,
  });
}

/** Banner and video ads have a description; a native ad's headline is its alt text (N2). */
const altTextOf = (input: AdRequest): string | undefined =>
  input.format === AdFormat.Native ? undefined : input.altText;

const hasApproval = (status: AdStatus) =>
  status === AdStatus.Approved || status === AdStatus.Paused;

async function adReviewNeeded(advertiserId: string | Types.ObjectId, count = 1): Promise<void> {
  const advertiser = await UserModel.findById(advertiserId).select('name isHouse').lean();
  if (advertiser?.isHouse) {
    // House ads need no review (house ads): approved at once, no admin alert.
    const { approveHouseAds } = await import('@/modules/house/house.service');
    await approveHouseAds(advertiserId, SYSTEM_CONTEXT);
    return;
  }
  await notifyAdmins('admin.ad_review_needed', {
    count,
    advertiser: advertiser?.name ?? 'An advertiser',
  });
}

// ---------------------------------------------------------------------------------------------
// Advertiser actions
// ---------------------------------------------------------------------------------------------

export async function createAd(
  advertiserId: string,
  campaignId: string,
  input: AdRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<AdInfo> {
  const campaign = await ownCampaign(advertiserId, campaignId);
  if (FINAL_STATUSES.includes(campaign.status))
    throw conflict('This campaign has ended. Duplicate it to add new ads.');
  if (input.format !== campaign.format)
    throw badRequest(`This is a ${campaign.format} campaign`, [
      { path: 'format', message: `Add a ${campaign.format} ad` },
    ]);
  const count = await AdModel.countDocuments({
    campaignId: campaign._id,
    status: trusted({ $ne: AdStatus.Archived }),
  });
  if (count >= MAX_ADS_PER_CAMPAIGN)
    throw conflict(`A campaign can have up to ${MAX_ADS_PER_CAMPAIGN.toString()} ads`);

  const built = await buildCreative(input, advertiserId, campaign._id.toString(), null);
  const toReview = campaign.status !== CampaignStatus.Draft && !built.newVideoKey;
  const status = toReview ? AdStatus.PendingReview : AdStatus.Draft;
  const ad = await AdModel.create({
    campaignId: campaign._id,
    advertiserId: oid(advertiserId),
    name: input.name,
    format: input.format,
    banners: built.banners,
    ...(built.video ? { video: built.video } : {}),
    ...(built.native ? { native: built.native } : {}),
    landingUrl: built.landingUrl,
    landingDomain: built.landingDomain,
    ...(altTextOf(input) ? { altText: altTextOf(input) } : {}),
    categorySlug: built.categorySlug,
    appendClickId: input.appendClickId,
    policyAcceptedAt: now,
    policyVersion: AD_POLICY_VERSION,
    status,
    statusHistory: [
      { status: AdStatus.Draft, at: now, by: oid(advertiserId) },
      ...(toReview ? [{ status: AdStatus.PendingReview, at: now, by: oid(advertiserId) }] : []),
    ],
    ...(toReview ? { submittedAt: now } : {}),
  });
  if (built.newVideoKey)
    await enqueueMedia({ adId: ad._id.toString(), target: 'live', key: built.newVideoKey });
  await audit(ctx, {
    action: 'ad.create',
    targetType: 'ad',
    targetId: ad._id,
    after: { campaignId, name: input.name, status },
  });
  if (toReview) {
    await syncCampaignWithAds(campaign._id, ctx, now);
    await adReviewNeeded(advertiserId);
    await queueAiReviews([ad._id]);
  }
  return toAdInfo(ad.toObject());
}

export async function updateAd(
  advertiserId: string,
  adId: string,
  input: AdRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<AdInfo> {
  const ad = await ownAd(advertiserId, adId);
  if (ad.status === AdStatus.Archived) throw conflict('This ad was removed and cannot be changed');
  if (ad.adminHold)
    throw conflict('Adspherio has put this ad on hold. Contact support to change it.');
  if (input.format !== ad.format) throw badRequest('The format of an ad cannot change');
  const campaign = await CampaignModel.findById(ad.campaignId).select('status').lean();
  if (!campaign || FINAL_STATUSES.includes(campaign.status))
    throw conflict('This campaign has ended. Duplicate it to change its ads.');

  const built = await buildCreative(input, advertiserId, ad.campaignId.toString(), ad);
  const altText = altTextOf(input);
  const direct = {
    name: input.name,
    appendClickId: input.appendClickId,
    ...(altText ? { altText } : {}),
  };
  const unsetAlt: Record<string, 1> = altText ? {} : { altText: 1 };

  if (hasApproval(ad.status)) {
    const changed = creativeKey(built) !== creativeKey({ ...ad, categorySlug: ad.categorySlug });
    const set: Record<string, unknown> = { ...direct };
    const unset: Record<string, 1> = { ...unsetAlt };
    // Settings that need no review apply to the running video at once.
    if (ad.video && input.format === AdFormat.Video) {
      set['video.skippable'] = input.skippable;
      if (input.ctaText) set['video.ctaText'] = input.ctaText;
      else unset['video.ctaText'] = 1;
    }
    if (changed) {
      set.pendingChange = {
        banners: built.banners,
        ...(built.video ? { video: built.video } : {}),
        ...(built.native ? { native: built.native } : {}),
        landingUrl: built.landingUrl,
        landingDomain: built.landingDomain,
        categorySlug: built.categorySlug,
        submittedAt: now,
      };
    } else {
      unset.pendingChange = 1;
    }
    await AdModel.updateOne(
      { _id: ad._id },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    );
    if (changed && built.newVideoKey)
      await enqueueMedia({ adId, target: 'pending', key: built.newVideoKey });
    // A/B test (plan 13 D4): saving a creative change starts a new epoch. Approving the change
    // starts another one, once the new creative is the one served.
    if (changed) await restartExperimentsOfAd(ad._id, 'creative_changed', ctx, now);
    await audit(ctx, {
      action: changed ? 'ad.change_submitted' : 'ad.update',
      targetType: 'ad',
      targetId: ad._id,
      before: { landingUrl: ad.landingUrl, categorySlug: ad.categorySlug },
      after: {
        landingUrl: built.landingUrl,
        categorySlug: built.categorySlug,
        needsReview: changed,
      },
    });
    const pendingVideo = built.video as { processing?: string } | undefined;
    if (changed && (!pendingVideo || pendingVideo.processing === 'ready')) {
      await adReviewNeeded(advertiserId);
      await queueAiReviews([ad._id]);
    }
    return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
  }

  // Not approved yet: the ad itself changes, and goes (back) to review in a submitted campaign.
  const videoReady = !built.video || (built.video as { processing: string }).processing === 'ready';
  const toReview = campaign.status !== CampaignStatus.Draft && videoReady;
  const status = toReview ? AdStatus.PendingReview : AdStatus.Draft;
  await AdModel.updateOne(
    { _id: ad._id },
    {
      $set: {
        ...direct,
        banners: built.banners,
        ...(built.video ? { video: built.video } : {}),
        ...(built.native ? { native: built.native } : {}),
        landingUrl: built.landingUrl,
        landingDomain: built.landingDomain,
        categorySlug: built.categorySlug,
        policyAcceptedAt: now,
        policyVersion: AD_POLICY_VERSION,
        status,
        ...(toReview && ad.status !== AdStatus.PendingReview ? { submittedAt: now } : {}),
      },
      $unset: {
        ...unsetAlt,
        review: 1,
        // The texts may have changed: an AI note about the old ones is no longer valid (A11).
        aiReview: 1,
        ...(built.video ? {} : { video: 1 }),
        ...(built.native ? {} : { native: 1 }),
      },
      ...(status !== ad.status
        ? { $push: { statusHistory: { status, at: now, by: oid(advertiserId), reason: 'edited' } } }
        : {}),
    },
  );
  if (built.newVideoKey) await enqueueMedia({ adId, target: 'live', key: built.newVideoKey });
  await audit(ctx, {
    action: 'ad.update',
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status, landingUrl: ad.landingUrl },
    after: { status, landingUrl: built.landingUrl },
  });
  if (status !== ad.status) {
    await syncCampaignWithAds(ad.campaignId, ctx, now);
    if (toReview) await adReviewNeeded(advertiserId);
  }
  if (toReview) await queueAiReviews([ad._id]);
  return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
}

async function setAdStatus(
  ad: AdDoc,
  to: AdStatus,
  ctx: RequestContext,
  now: Date,
  extra: { set?: Record<string, unknown>; unset?: Record<string, 1>; reason?: string } = {},
): Promise<void> {
  const result = await AdModel.updateOne(
    { _id: ad._id, status: ad.status },
    {
      $set: { status: to, ...extra.set },
      ...(extra.unset ? { $unset: extra.unset } : {}),
      $push: {
        statusHistory: {
          status: to,
          at: now,
          ...(ctx.actorId ? { by: oid(ctx.actorId) } : {}),
          ...(extra.reason ? { reason: extra.reason } : {}),
        },
      },
    },
  );
  if (result.modifiedCount !== 1) throw conflict('The ad changed meanwhile. Reload and try again.');
}

export async function pauseAd(
  advertiserId: string,
  adId: string,
  ctx: RequestContext,
  now = new Date(),
) {
  const ad = await ownAd(advertiserId, adId);
  if (ad.status !== AdStatus.Approved) throw conflict('Only approved ads can be paused');
  await assertAdChangeAllowed(ad.campaignId);
  await setAdStatus(ad, AdStatus.Paused, ctx, now, { set: { pausedBy: AdPausedBy.Advertiser } });
  await audit(ctx, { action: 'ad.pause', targetType: 'ad', targetId: ad._id });
  return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
}

export async function resumeAd(
  advertiserId: string,
  adId: string,
  ctx: RequestContext,
  now = new Date(),
) {
  const ad = await ownAd(advertiserId, adId);
  if (ad.adminHold) throw conflict('Adspherio paused this ad. Contact support to resume it.');
  if (ad.status !== AdStatus.Paused) throw conflict('This ad is not paused');
  await setAdStatus(ad, AdStatus.Approved, ctx, now, { unset: { pausedBy: 1 } });
  await audit(ctx, { action: 'ad.resume', targetType: 'ad', targetId: ad._id });
  // A/B test (plan 13 D4): a variant running again starts a new epoch.
  await restartExperimentsOfAd(ad._id, 'variant_running_again', ctx, now);
  return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
}

/** Removes an ad from its campaign (final). */
export async function archiveAd(
  advertiserId: string,
  adId: string,
  ctx: RequestContext,
  now = new Date(),
) {
  const ad = await ownAd(advertiserId, adId);
  if (ad.status === AdStatus.Archived) throw conflict('This ad is already removed');
  await assertAdChangeAllowed(ad.campaignId);
  await setAdStatus(ad, AdStatus.Archived, ctx, now, { unset: { pendingChange: 1, pausedBy: 1 } });
  await audit(ctx, {
    action: 'ad.archive',
    targetType: 'ad',
    targetId: ad._id,
    before: { status: ad.status },
  });
  // A/B test (plan 13 D5): a removed variant ends the test.
  await stopExperimentsOfAd(ad._id, ExperimentStopReason.VariantArchived, ctx, now);
  await syncCampaignWithAds(ad.campaignId, ctx, now);
  return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
}

/** Sends a draft or rejected ad of a submitted campaign for review without changing it. */
export async function submitAd(
  advertiserId: string,
  adId: string,
  ctx: RequestContext,
  now = new Date(),
) {
  const ad = await ownAd(advertiserId, adId);
  if (ad.status !== AdStatus.Draft && ad.status !== AdStatus.Rejected)
    throw conflict('Only draft or rejected ads can be sent for review');
  const campaign = await CampaignModel.findById(ad.campaignId).select('status').lean();
  if (!campaign || campaign.status === CampaignStatus.Draft)
    throw conflict('Submit the campaign to send its ads for review');
  if (FINAL_STATUSES.includes(campaign.status)) throw conflict('This campaign has ended');
  if (ad.video && ad.video.processing !== 'ready')
    throw conflict(
      ad.video.processing === 'failed'
        ? 'The video could not be used. Upload another video.'
        : 'The video is still being checked. It goes to review by itself when ready.',
    );
  await setAdStatus(ad, AdStatus.PendingReview, ctx, now, {
    set: { submittedAt: now, policyAcceptedAt: ad.policyAcceptedAt ?? now },
    unset: { review: 1 },
  });
  await audit(ctx, { action: 'ad.submit', targetType: 'ad', targetId: ad._id });
  await syncCampaignWithAds(ad.campaignId, ctx, now);
  await adReviewNeeded(advertiserId);
  await queueAiReviews([ad._id]);
  return toAdInfo((await AdModel.findById(ad._id).lean<AdDoc>())!);
}
