/** Admin website review and management (PUB-03, ADM-03). Every action is audit logged. */
import {
  AppStoreStatus,
  SITE_REJECTION_REASON_LABELS,
  SiteKind,
  SiteStatus,
  buildPageMeta,
  type PageMeta,
  type SiteInfo,
  type SiteRejectionReason,
} from '@adspherio/shared';
import { Types, trusted, type QueryFilter } from 'mongoose';

import { badRequest, notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { ensureDefaultAutoSlots } from '@/modules/autoAds/autoAds.service';
import { CategoryModel } from '@/modules/categories/category.model';
import { notify } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { listUnitsForAdmin } from './adUnit.admin';
import { refreshInterestReview } from './interestReview';
import { SiteModel, type Site } from './site.model';
import { isApp, notifyIds, toSiteInfo } from './site.service';

export interface AdminSiteItem extends SiteInfo {
  publisher: { id: string; name: string; email: string; displayName: string | null };
  /**
   * Since when the site's or a unit's hand-set interests share none with the site's categories
   * or recent pages (security review L7), or null. Admins may want to look at them.
   */
  interestsReviewSince: string | null;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function withPublisher(sites: (Site & { createdAt: Date })[]): Promise<AdminSiteItem[]> {
  const ids = [...new Set(sites.map((site) => site.publisherId.toString()))].map(
    (id) => new Types.ObjectId(id),
  );
  const [users, profiles] = await Promise.all([
    UserModel.find({ _id: trusted({ $in: ids }) })
      .select('name email')
      .lean(),
    PublisherProfileModel.find({ userId: trusted({ $in: ids }) })
      .select('userId displayName sellerId')
      .lean(),
  ]);
  const userById = new Map(users.map((user) => [user._id.toString(), user]));
  const profileById = new Map(profiles.map((profile) => [profile.userId.toString(), profile]));
  return Promise.all(
    sites.map(async (site) => {
      const key = site.publisherId.toString();
      const user = userById.get(key);
      const profile = profileById.get(key);
      return {
        ...(await toSiteInfo(site, profile?.sellerId ?? '')),
        interestsReviewSince: site.interestsReviewAt?.toISOString() ?? null,
        publisher: {
          id: key,
          name: user?.name ?? 'Unknown',
          email: user?.email ?? '',
          displayName: profile?.displayName ?? null,
        },
      };
    }),
  );
}

export async function listSites(filter: {
  page: number;
  limit: number;
  status?: string | undefined;
  kind?: string | undefined;
  publisherId?: string | undefined;
  q?: string | undefined;
  sort?: string | undefined;
}): Promise<{ items: AdminSiteItem[]; meta: PageMeta }> {
  const query: QueryFilter<Site> = {};
  if (filter.status) query.status = filter.status as SiteStatus;
  // Websites saved before M13 have no kind (plan 15 P10).
  if (filter.kind === SiteKind.App) query.kind = SiteKind.App;
  else if (filter.kind === SiteKind.Web) query.kind = trusted({ $ne: SiteKind.App });
  if (filter.publisherId) query.publisherId = new Types.ObjectId(filter.publisherId);
  if (filter.q) {
    const pattern = new RegExp(escapeRegex(filter.q.toLowerCase()), 'i');
    query.$or = [{ domain: trusted({ $regex: pattern }) }, { name: trusted({ $regex: pattern }) }];
  }
  // The review queue is oldest first; other lists newest first.
  const sort: Record<string, 1 | -1> =
    filter.status === SiteStatus.PendingApproval ? { updatedAt: 1 } : { createdAt: -1 };
  const [rows, total] = await Promise.all([
    SiteModel.find(query)
      .sort(sort)
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<(Site & { createdAt: Date })[]>(),
    SiteModel.countDocuments(query),
  ]);
  return {
    items: await withPublisher(rows),
    meta: buildPageMeta(filter.page, filter.limit, total),
  };
}

async function loadSite(siteId: string): Promise<Site & { createdAt: Date }> {
  if (!Types.ObjectId.isValid(siteId)) throw notFound('Site not found');
  const site = await SiteModel.findById(siteId).lean<Site & { createdAt: Date }>();
  if (!site) throw notFound('Site not found');
  return site;
}

export async function siteDetail(siteId: string) {
  const site = await loadSite(siteId);
  const [item] = await withPublisher([site]);
  const app = isApp(site) ? site.app : undefined;
  const [sameDomain, units, sameApp] = await Promise.all([
    site.domain
      ? SiteModel.countDocuments({ domain: site.domain, _id: trusted({ $ne: site._id }) })
      : 0,
    listUnitsForAdmin(site),
    // Other publishers that claim the same store id (plan 15 P4, P11).
    app
      ? SiteModel.find({
          kind: SiteKind.App,
          'app.platform': app.platform,
          'app.storeId': app.storeId,
          _id: trusted({ $ne: site._id }),
        })
          .select('publisherId status')
          .lean()
      : [],
  ]);
  return {
    site: item!,
    otherPublishersWithDomain: sameDomain,
    /** Apps only: other publishers' records of the same store id (P11). */
    otherClaims: sameApp.map((other) => ({
      siteId: other._id.toString(),
      publisherId: other.publisherId.toString(),
      status: other.status,
    })),
    statusHistory: site.statusHistory.map((entry) => ({
      status: entry.status,
      at: entry.at.toISOString(),
      reason: entry.reason ?? null,
      note: entry.note ?? null,
    })),
    block: site.block ? { reason: site.block.reason, at: site.block.at.toISOString() } : null,
    units,
  };
}

const ids = (site: Site) => notifyIds(site);

export async function approveSite(
  siteId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const site = await loadSite(siteId);
  if (site.status !== SiteStatus.PendingApproval)
    throw badRequest('Only websites waiting for approval can be approved');
  if (!site.verification.verifiedAt) throw badRequest('The website is not verified');
  await SiteModel.updateOne(
    { _id: site._id, status: SiteStatus.PendingApproval },
    {
      $set: { status: SiteStatus.Approved, approvedAt: now },
      $unset: { rejection: 1 },
      $push: { statusHistory: { status: SiteStatus.Approved, at: now, by: ctx.actorId } },
    },
  );
  await audit(ctx, {
    action: 'site.approve',
    targetType: 'site',
    targetId: site._id,
    before: { status: site.status },
    after: { status: SiteStatus.Approved },
  });
  await ensureDefaultAutoSlots(site._id).catch((error: unknown) =>
    logger.warn({ err: error }, 'auto ad spaces not made'),
  );
  await notify(site.publisherId, 'publishing.site_approved', ids(site));
}

export async function rejectSite(
  siteId: string,
  input: { reason: SiteRejectionReason; note?: string | undefined },
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const site = await loadSite(siteId);
  if (site.status !== SiteStatus.PendingApproval)
    throw badRequest('Only websites waiting for approval can be rejected');
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: {
        status: SiteStatus.Rejected,
        rejection: { reason: input.reason, ...(input.note ? { note: input.note } : {}) },
      },
      $push: {
        statusHistory: {
          status: SiteStatus.Rejected,
          at: now,
          by: ctx.actorId,
          reason: input.reason,
          ...(input.note ? { note: input.note } : {}),
        },
      },
    },
  );
  await audit(ctx, {
    action: 'site.reject',
    targetType: 'site',
    targetId: site._id,
    before: { status: site.status },
    after: { status: SiteStatus.Rejected, reason: input.reason, note: input.note ?? null },
  });
  await notify(site.publisherId, 'publishing.site_rejected', {
    ...ids(site),
    reason: SITE_REJECTION_REASON_LABELS[input.reason],
    ...(input.note ? { note: input.note } : {}),
  });
}

export async function blockSite(
  siteId: string,
  reason: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const site = await loadSite(siteId);
  if (site.status === SiteStatus.Blocked) throw badRequest('This website is already blocked');
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: {
        status: SiteStatus.Blocked,
        block: { reason, at: now, ...(ctx.actorId ? { by: ctx.actorId } : {}) },
      },
      $push: {
        statusHistory: { status: SiteStatus.Blocked, at: now, by: ctx.actorId, note: reason },
      },
    },
  );
  await audit(ctx, {
    action: 'site.block',
    targetType: 'site',
    targetId: site._id,
    before: { status: site.status },
    after: { status: SiteStatus.Blocked, reason },
  });
  await notify(site.publisherId, 'publishing.site_blocked', { ...ids(site), reason });
}

/** Back to approved if it was approved before, otherwise to the review queue (or verification). */
export async function unblockSite(
  siteId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const site = await loadSite(siteId);
  if (site.status !== SiteStatus.Blocked) throw badRequest('This website is not blocked');
  const next = site.approvedAt
    ? SiteStatus.Approved
    : site.verification.verifiedAt
      ? SiteStatus.PendingApproval
      : SiteStatus.PendingVerification;
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: { status: next },
      $unset: { block: 1 },
      $push: { statusHistory: { status: next, at: now, by: ctx.actorId, reason: 'unblocked' } },
    },
  );
  await audit(ctx, {
    action: 'site.unblock',
    targetType: 'site',
    targetId: site._id,
    before: { status: SiteStatus.Blocked },
    after: { status: next },
  });
  await notify(site.publisherId, 'publishing.site_unblocked', ids(site));
}

/**
 * Apps (plan 15 P9): the developer domain, set by an admin after checking the store page by hand
 * when it cannot be read. Audited with the admin's note. Only when the store gave no developer
 * website: a domain read from the store is never overridden (security review L1). A new domain
 * needs app-ads.txt there again, so the app goes back to pending verification (a blocked or
 * rejected app keeps its status).
 */
export async function setDeveloperDomain(
  siteId: string,
  input: { domain: string; note: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const site = await loadSite(siteId);
  if (!isApp(site)) throw badRequest('Only apps have a developer domain');
  const app = site.app!;
  if (app.storeStatus !== AppStoreStatus.Unknown && app.developerUrl)
    throw badRequest('The store listing gives the developer website: it cannot be changed by hand');
  const changed = input.domain !== (site.domain ?? null);
  const backToVerification =
    changed && site.status !== SiteStatus.Blocked && site.status !== SiteStatus.Rejected;
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: {
        domain: input.domain,
        ...(ctx.actorId ? { 'app.developerDomainSetBy': ctx.actorId } : {}),
        ...(backToVerification ? { status: SiteStatus.PendingVerification } : {}),
      },
      // The old domain's check says nothing about the new one.
      ...(changed
        ? {
            $unset: {
              'verification.verifiedAt': 1,
              'verification.lastCheckOk': 1,
              'verification.failingSince': 1,
            },
          }
        : {}),
      ...(backToVerification && site.status !== SiteStatus.PendingVerification
        ? {
            $push: {
              statusHistory: {
                status: SiteStatus.PendingVerification,
                at: now,
                by: ctx.actorId,
                reason: 'developer_domain_changed',
              },
            },
          }
        : {}),
    },
  );
  await audit(ctx, {
    action: 'app.developer_domain',
    targetType: 'site',
    targetId: site._id,
    before: { domain: site.domain ?? null, status: site.status },
    after: {
      domain: input.domain,
      status: backToVerification ? SiteStatus.PendingVerification : site.status,
    },
    note: input.note,
  });
}

export async function changeSiteCategory(
  siteId: string,
  input: { primaryCategory: string; secondaryCategory: string | null },
  ctx: RequestContext,
): Promise<void> {
  const site = await loadSite(siteId);
  if (input.secondaryCategory && input.secondaryCategory === input.primaryCategory)
    throw badRequest('Choose a different second category');
  const slugs = [input.primaryCategory, input.secondaryCategory].filter((slug): slug is string =>
    Boolean(slug),
  );
  if ((await CategoryModel.countDocuments({ slug: trusted({ $in: slugs }) })) !== slugs.length)
    throw badRequest('Unknown category');
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: { primaryCategory: input.primaryCategory },
      ...(input.secondaryCategory
        ? {
            $set: {
              primaryCategory: input.primaryCategory,
              secondaryCategory: input.secondaryCategory,
            },
          }
        : { $unset: { secondaryCategory: 1 } }),
    },
  );
  await audit(ctx, {
    action: 'site.change_category',
    targetType: 'site',
    targetId: site._id,
    before: {
      primaryCategory: site.primaryCategory,
      secondaryCategory: site.secondaryCategory ?? null,
    },
    after: { primaryCategory: input.primaryCategory, secondaryCategory: input.secondaryCategory },
  });
  // The categories are one side of the interest review (review L7).
  await refreshInterestReview(site._id);
}
