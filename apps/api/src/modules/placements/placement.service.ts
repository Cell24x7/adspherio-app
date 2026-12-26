/**
 * Placement rules (plan 18): the super admin decides where a campaign may show and how much, on
 * top of the automatic auction. Every admin can read them; only the super admin changes them
 * (the routes check that). Every change is audit logged; the model rebuilds the serving snapshot.
 */
import {
  SiteKind,
  SiteStatus,
  isSocialChannel,
  type FieldError,
  type PlacementInfo,
  type PlacementSiteMode,
  type SitePlacements,
  type placementRequestSchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { badRequest, notFound } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { FINAL_STATUSES } from '@/modules/campaigns/campaign.status';
import { campaignSiteImpressions } from '@/modules/serving/counters';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';

import { CampaignPlacementModel } from './placement.model';

export type PlacementBody = z.output<typeof placementRequestSchema>;

/** Sites that can never take a rule: refused or blocked by us. */
const CLOSED_SITE_STATUSES: readonly string[] = [SiteStatus.Rejected, SiteStatus.Blocked];

interface RuleDoc {
  _id: Types.ObjectId;
  campaignId: Types.ObjectId;
  sites?: { mode?: PlacementSiteMode | null; siteIds?: Types.ObjectId[] | null } | null;
  shares?: { siteId: Types.ObjectId; unitId?: Types.ObjectId | null; percent: number }[] | null;
  caps?: { siteId: Types.ObjectId; dailyImpressions: number }[] | null;
  note?: string | null;
  updatedAt?: Date | null;
}

interface CampaignRow {
  _id: Types.ObjectId;
  name: string;
  status: string;
  format: string;
  advertiserId: Types.ObjectId;
  channel?: string | null;
}

const CAMPAIGN_FIELDS = 'name status format advertiserId channel';

/** The rules in plain form (string ids), as audit logs and comparisons use them. */
function plainRules(doc: RuleDoc | null) {
  return {
    sites: {
      mode: doc?.sites?.mode ?? 'all',
      siteIds: (doc?.sites?.siteIds ?? []).map(String),
    },
    shares: (doc?.shares ?? []).map((share) => ({
      siteId: share.siteId.toString(),
      unitId: share.unitId ? share.unitId.toString() : null,
      percent: share.percent,
    })),
    caps: (doc?.caps ?? []).map((cap) => ({
      siteId: cap.siteId.toString(),
      dailyImpressions: cap.dailyImpressions,
    })),
    note: doc?.note ?? null,
  };
}

const hasRules = (rules: ReturnType<typeof plainRules>) =>
  rules.sites.mode !== 'all' || rules.shares.length > 0 || rules.caps.length > 0;

/** Redis may be slow or away: the admin screen then shows "unknown" instead of waiting. */
async function todayCounts(
  campaignId: string,
  siteIds: string[],
  now: Date,
): Promise<Map<string, number> | null> {
  if (siteIds.length === 0) return new Map();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      campaignSiteImpressions(campaignId, siteIds, now),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('redis timeout')), 1_000);
        timer.unref();
      }),
    ]);
  } catch (error) {
    logger.warn({ err: error, campaignId }, 'placement caps: live counts not available');
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function advertiserNames(ids: Types.ObjectId[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.map(String))].map((id) => new Types.ObjectId(id));
  if (unique.length === 0) return new Map();
  const [users, profiles] = await Promise.all([
    UserModel.find({ _id: trusted({ $in: unique }) })
      .select('name')
      .lean(),
    AdvertiserProfileModel.find({ userId: trusted({ $in: unique }) })
      .select('userId businessName')
      .lean(),
  ]);
  const names = new Map(users.map((user) => [user._id.toString(), user.name]));
  for (const profile of profiles)
    if (profile.businessName) names.set(profile.userId.toString(), profile.businessName);
  return names;
}

async function siteAndUnitNames(docs: RuleDoc[]) {
  const siteIds = new Set<string>();
  const unitIds = new Set<string>();
  for (const doc of docs) {
    for (const id of doc.sites?.siteIds ?? []) siteIds.add(id.toString());
    for (const share of doc.shares ?? []) {
      siteIds.add(share.siteId.toString());
      if (share.unitId) unitIds.add(share.unitId.toString());
    }
    for (const cap of doc.caps ?? []) siteIds.add(cap.siteId.toString());
  }
  const [sites, units] = await Promise.all([
    siteIds.size > 0
      ? SiteModel.find({ _id: trusted({ $in: [...siteIds].map((id) => new Types.ObjectId(id)) }) })
          .select('name domain')
          .lean()
      : [],
    unitIds.size > 0
      ? AdUnitModel.find({
          _id: trusted({ $in: [...unitIds].map((id) => new Types.ObjectId(id)) }),
        })
          .select('name')
          .lean()
      : [],
  ]);
  return {
    site: new Map(sites.map((site) => [site._id.toString(), site])),
    unit: new Map(units.map((unit) => [unit._id.toString(), unit.name])),
  };
}

/** The screens' view of the rules of each campaign (defaults when it has none). */
async function infosOf(
  campaigns: CampaignRow[],
  docs: Map<string, RuleDoc>,
  now: Date,
): Promise<PlacementInfo[]> {
  const present = campaigns
    .map((campaign) => docs.get(campaign._id.toString()))
    .filter((doc): doc is RuleDoc => doc !== undefined);
  const [names, advertisers] = await Promise.all([
    siteAndUnitNames(present),
    advertiserNames(campaigns.map((campaign) => campaign.advertiserId)),
  ]);
  const siteName = (id: string) => names.site.get(id)?.name ?? 'Unknown website';
  return Promise.all(
    campaigns.map(async (campaign): Promise<PlacementInfo> => {
      const id = campaign._id.toString();
      const doc = docs.get(id) ?? null;
      const rules = plainRules(doc);
      const counts = await todayCounts(
        id,
        rules.caps.map((cap) => cap.siteId),
        now,
      );
      return {
        campaignId: id,
        campaignName: campaign.name,
        advertiserId: campaign.advertiserId.toString(),
        advertiserName: advertisers.get(campaign.advertiserId.toString()) ?? 'Unknown',
        campaignStatus: campaign.status,
        sites: {
          mode: rules.sites.mode,
          siteIds: rules.sites.siteIds,
          siteRefs: rules.sites.siteIds.map((siteId) => ({
            id: siteId,
            name: siteName(siteId),
            domain: names.site.get(siteId)?.domain ?? null,
          })),
        },
        shares: rules.shares.map((share) => ({
          siteId: share.siteId,
          siteName: siteName(share.siteId),
          unitId: share.unitId,
          unitName: share.unitId ? (names.unit.get(share.unitId) ?? 'Unknown ad unit') : null,
          percent: share.percent,
        })),
        caps: rules.caps.map((cap) => ({
          siteId: cap.siteId,
          siteName: siteName(cap.siteId),
          dailyImpressions: cap.dailyImpressions,
          todayImpressions: counts ? (counts.get(cap.siteId) ?? 0) : null,
        })),
        note: rules.note,
        hasRules: hasRules(rules),
        updatedAt: doc?.updatedAt ? doc.updatedAt.toISOString() : null,
      };
    }),
  );
}

async function loadCampaignRow(campaignId: string): Promise<CampaignRow> {
  if (!Types.ObjectId.isValid(campaignId)) throw notFound('Campaign not found');
  const campaign = await CampaignModel.findById(campaignId)
    .select(CAMPAIGN_FIELDS)
    .lean<CampaignRow>();
  if (!campaign) throw notFound('Campaign not found');
  return campaign;
}

const loadRules = (campaignId: Types.ObjectId) =>
  CampaignPlacementModel.findOne({ campaignId }).lean<RuleDoc>();

/** GET /admin/campaigns/:id/placement: the rules, or the defaults (everything automatic). */
export async function getPlacement(campaignId: string, now = new Date()): Promise<PlacementInfo> {
  const campaign = await loadCampaignRow(campaignId);
  const doc = await loadRules(campaign._id);
  const docs = new Map(doc ? [[campaign._id.toString(), doc]] : []);
  const [info] = await infosOf([campaign], docs, now);
  return info!;
}

/**
 * GET /admin/placements: the campaigns that have rules, last changed first. With `siteId`, only
 * those with a site rule, share or cap on that site.
 */
export async function listPlacements(
  filter: { siteId?: string | undefined },
  now = new Date(),
): Promise<PlacementInfo[]> {
  const siteId = filter.siteId ? new Types.ObjectId(filter.siteId) : null;
  const docs = await CampaignPlacementModel.find(
    siteId
      ? {
          $or: [
            { 'sites.siteIds': siteId, 'sites.mode': trusted({ $in: ['only', 'except'] }) },
            { 'shares.siteId': siteId },
            { 'caps.siteId': siteId },
          ],
        }
      : {},
  )
    .sort({ updatedAt: -1, _id: -1 })
    .lean<RuleDoc[]>();
  const withRules = docs.filter((doc) => hasRules(plainRules(doc)));
  if (withRules.length === 0) return [];
  const campaigns = await CampaignModel.find({
    _id: trusted({ $in: withRules.map((doc) => doc.campaignId) }),
  })
    .select(CAMPAIGN_FIELDS)
    .lean<CampaignRow[]>();
  const byId = new Map(campaigns.map((campaign) => [campaign._id.toString(), campaign]));
  const ordered = withRules
    .map((doc) => byId.get(doc.campaignId.toString()))
    .filter((campaign): campaign is CampaignRow => campaign !== undefined);
  return infosOf(ordered, new Map(withRules.map((doc) => [doc.campaignId.toString(), doc])), now);
}

/**
 * Rules of campaigns that can still serve: a deleted draft or an ended campaign no longer holds
 * a share of a site (the snapshot ignores them too).
 */
async function ofLiveCampaigns(docs: RuleDoc[]): Promise<RuleDoc[]> {
  if (docs.length === 0) return docs;
  const live = await CampaignModel.find({
    _id: trusted({ $in: docs.map((doc) => doc.campaignId) }),
    status: trusted({ $nin: FINAL_STATUSES }),
  })
    .select('_id')
    .lean();
  const ids = new Set(live.map((campaign) => campaign._id.toString()));
  return docs.filter((doc) => ids.has(doc.campaignId.toString()));
}

/** The fixed shares of other live campaigns on the given sites. */
async function otherShares(siteIds: Types.ObjectId[], campaignId: Types.ObjectId) {
  if (siteIds.length === 0) return [];
  const docs = await ofLiveCampaigns(
    await CampaignPlacementModel.find({
      'shares.siteId': trusted({ $in: siteIds }),
      campaignId: trusted({ $ne: campaignId }),
    })
      .select('campaignId shares')
      .lean<RuleDoc[]>(),
  );
  return docs.flatMap((doc) =>
    (doc.shares ?? []).map((share) => ({
      campaignId: doc.campaignId.toString(),
      siteId: share.siteId.toString(),
      unitId: share.unitId ? share.unitId.toString() : null,
      percent: share.percent,
    })),
  );
}

type ShareRow = { siteId: string; unitId: string | null; percent: number };

/**
 * What is left of a site for one more share: of the whole site (`unitId` null), the site-wide
 * shares and the fullest unit's own shares must leave room; of one unit, the site-wide shares and
 * that unit's shares.
 */
function freeOf(shares: ShareRow[], siteId: string, unitId: string | null): number {
  const onSite = shares.filter((share) => share.siteId === siteId);
  const siteWide = onSite
    .filter((share) => share.unitId === null)
    .reduce((sum, share) => sum + share.percent, 0);
  const byUnit = new Map<string, number>();
  for (const share of onSite)
    if (share.unitId) byUnit.set(share.unitId, (byUnit.get(share.unitId) ?? 0) + share.percent);
  const unitTaken = unitId === null ? Math.max(0, ...byUnit.values()) : (byUnit.get(unitId) ?? 0);
  return Math.max(0, 100 - siteWide - unitTaken);
}

/** Checks the request against the database; every problem is reported with its field path. */
async function checkRequest(campaign: CampaignRow, body: PlacementBody): Promise<void> {
  const errors: FieldError[] = [];
  const mode = body.sites.mode;
  const listed = mode === 'all' ? [] : [...new Set(body.sites.siteIds)];
  const allSiteIds = [
    ...new Set([
      ...listed,
      ...body.shares.map((share) => share.siteId),
      ...body.caps.map((cap) => cap.siteId),
    ]),
  ];
  const unitIds = [
    ...new Set(body.shares.map((share) => share.unitId).filter((id): id is string => !!id)),
  ];
  const [sites, units] = await Promise.all([
    allSiteIds.length > 0
      ? SiteModel.find({
          _id: trusted({ $in: allSiteIds.map((id) => new Types.ObjectId(id)) }),
        })
          .select('status kind')
          .lean()
      : [],
    unitIds.length > 0
      ? AdUnitModel.find({ _id: trusted({ $in: unitIds.map((id) => new Types.ObjectId(id)) }) })
          .select('siteId format status')
          .lean()
      : [],
  ]);
  const siteById = new Map(sites.map((site) => [site._id.toString(), site]));
  const unitById = new Map(units.map((unit) => [unit._id.toString(), unit]));
  const siteProblem = (id: string): string | null => {
    const site = siteById.get(id);
    if (!site) return 'This website does not exist';
    if (CLOSED_SITE_STATUSES.includes(site.status))
      return `This ${site.kind === SiteKind.App ? 'app' : 'website'} is ${site.status}`;
    return null;
  };

  body.sites.siteIds.forEach((id, index) => {
    if (mode === 'all') return;
    const problem = siteProblem(id);
    if (problem) errors.push({ path: `sites.siteIds.${String(index)}`, message: problem });
  });

  const allowedBySiteRule = (id: string) =>
    mode === 'all' || (mode === 'only' ? listed.includes(id) : !listed.includes(id));
  const seenShares = new Set<string>();
  body.shares.forEach((share, index) => {
    const path = `shares.${String(index)}`;
    const problem = siteProblem(share.siteId);
    if (problem) {
      errors.push({ path: `${path}.siteId`, message: problem });
      return;
    }
    if (!allowedBySiteRule(share.siteId))
      errors.push({
        path: `${path}.siteId`,
        message: 'The sites rule above does not let this campaign show here',
      });
    const key = `${share.siteId}|${share.unitId ?? ''}`;
    if (seenShares.has(key))
      errors.push({
        path: `${path}.${share.unitId ? 'unitId' : 'siteId'}`,
        message: share.unitId
          ? 'This ad unit already has a share above'
          : 'This website already has a share above',
      });
    seenShares.add(key);
    if (share.unitId) {
      const unit = unitById.get(share.unitId);
      if (!unit || unit.siteId.toString() !== share.siteId)
        errors.push({ path: `${path}.unitId`, message: 'This ad unit is not on that website' });
      else if (unit.status === 'archived')
        errors.push({ path: `${path}.unitId`, message: 'This ad unit is archived' });
      else if (unit.format !== campaign.format)
        errors.push({
          path: `${path}.unitId`,
          message: `This ad unit shows ${unit.format} ads; the campaign is ${campaign.format}`,
        });
    }
  });

  const seenCaps = new Set<string>();
  body.caps.forEach((cap, index) => {
    const path = `caps.${String(index)}.siteId`;
    const problem = siteProblem(cap.siteId);
    if (problem) errors.push({ path, message: problem });
    else if (!allowedBySiteRule(cap.siteId))
      errors.push({ path, message: 'The sites rule above does not let this campaign show here' });
    if (seenCaps.has(cap.siteId))
      errors.push({ path, message: 'This website already has a cap above' });
    seenCaps.add(cap.siteId);
  });
  if (errors.length > 0) throw badRequest(errors[0]!.message, errors);

  // The 100% check: other campaigns' shares plus every share of this request.
  const shareSites = [...new Set(body.shares.map((share) => share.siteId))];
  const others = await otherShares(
    shareSites.map((id) => new Types.ObjectId(id)),
    campaign._id,
  );
  body.shares.forEach((share, index) => {
    const rest = [
      ...others,
      ...body.shares.filter((_other, otherIndex) => otherIndex !== index),
    ].map((row) => ({ siteId: row.siteId, unitId: row.unitId ?? null, percent: row.percent }));
    const free = freeOf(rest, share.siteId, share.unitId);
    if (share.percent > free) {
      const what = share.unitId
        ? 'ad unit'
        : siteById.get(share.siteId)?.kind === SiteKind.App
          ? 'app'
          : 'website';
      errors.push({
        path: `shares.${String(index)}.percent`,
        message: `Only ${String(free)}% of this ${what} is left`,
      });
    }
  });
  if (errors.length > 0) throw badRequest(errors[0]!.message, errors);
}

/** PUT /admin/campaigns/:id/placement (super admin): replaces the campaign's rules. */
export async function savePlacement(
  campaignId: string,
  body: PlacementBody,
  ctx: RequestContext,
  now = new Date(),
): Promise<PlacementInfo> {
  const campaign = await loadCampaignRow(campaignId);
  if (isSocialChannel(campaign.channel))
    throw badRequest('Instagram, Facebook and Google campaigns do not show on our websites');
  await checkRequest(campaign, body);

  const before = await loadRules(campaign._id);
  const mode = body.sites.mode;
  const set = {
    sites: {
      mode,
      siteIds:
        mode === 'all' ? [] : [...new Set(body.sites.siteIds)].map((id) => new Types.ObjectId(id)),
    },
    shares: body.shares.map((share) => ({
      siteId: new Types.ObjectId(share.siteId),
      unitId: share.unitId ? new Types.ObjectId(share.unitId) : null,
      percent: share.percent,
    })),
    caps: body.caps.map((cap) => ({
      siteId: new Types.ObjectId(cap.siteId),
      dailyImpressions: cap.dailyImpressions,
    })),
    ...(ctx.actorId ? { updatedBy: new Types.ObjectId(ctx.actorId) } : {}),
  };
  const note = body.note?.trim();
  const after = await CampaignPlacementModel.findOneAndUpdate(
    { campaignId: campaign._id },
    {
      $set: { ...set, ...(note ? { note } : {}) },
      ...(note ? {} : { $unset: { note: 1 } }),
      $setOnInsert: { campaignId: campaign._id },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean<RuleDoc>();
  await audit(ctx, {
    action: 'placement.update',
    targetType: 'campaign',
    targetId: campaign._id,
    before: before ? plainRules(before) : null,
    after: plainRules(after),
  });
  const [info] = await infosOf(
    [campaign],
    new Map(after ? [[campaign._id.toString(), after]] : []),
    now,
  );
  return info!;
}

/** DELETE /admin/campaigns/:id/placement (super admin): back to automatic. */
export async function removePlacement(campaignId: string, ctx: RequestContext): Promise<void> {
  if (!Types.ObjectId.isValid(campaignId)) throw notFound('Campaign not found');
  const id = new Types.ObjectId(campaignId);
  // Works for a campaign that no longer exists too (a deleted draft left its rules behind).
  const before = await loadRules(id);
  if (!before) {
    if (!(await CampaignModel.exists({ _id: id }))) throw notFound('Campaign not found');
    return;
  }
  await CampaignPlacementModel.deleteOne({ _id: before._id });
  await audit(ctx, {
    action: 'placement.remove',
    targetType: 'campaign',
    targetId: id,
    before: plainRules(before),
  });
}

/** GET /admin/sites/:id/placements: the fixed shares on a site and what is left for the auction. */
export async function sitePlacements(siteId: string): Promise<SitePlacements> {
  if (!Types.ObjectId.isValid(siteId)) throw notFound('Website not found');
  const site = await SiteModel.findById(siteId).select('_id').lean();
  if (!site) throw notFound('Website not found');
  const docs = await ofLiveCampaigns(
    await CampaignPlacementModel.find({ 'shares.siteId': site._id })
      .select('campaignId shares')
      .lean<RuleDoc[]>(),
  );
  const rows = docs.flatMap((doc) =>
    (doc.shares ?? [])
      .filter((share) => share.siteId.equals(site._id))
      .map((share) => ({
        campaignId: doc.campaignId.toString(),
        siteId: share.siteId.toString(),
        unitId: share.unitId ? share.unitId.toString() : null,
        percent: share.percent,
      })),
  );
  const campaigns = await CampaignModel.find({
    _id: trusted({ $in: docs.map((doc) => doc.campaignId) }),
  })
    .select('name advertiserId')
    .lean();
  const campaignById = new Map(campaigns.map((campaign) => [campaign._id.toString(), campaign]));
  const unitIds = [...new Set(rows.map((row) => row.unitId).filter((id): id is string => !!id))];
  const [advertisers, units] = await Promise.all([
    advertiserNames(campaigns.map((campaign) => campaign.advertiserId)),
    unitIds.length > 0
      ? AdUnitModel.find({ _id: trusted({ $in: unitIds.map((id) => new Types.ObjectId(id)) }) })
          .select('name')
          .lean()
      : [],
  ]);
  const unitName = new Map(units.map((unit) => [unit._id.toString(), unit.name]));
  const shares = rows
    .map((row) => {
      const campaign = campaignById.get(row.campaignId);
      return {
        campaignId: row.campaignId,
        campaignName: campaign?.name ?? 'Unknown campaign',
        advertiserName: campaign
          ? (advertisers.get(campaign.advertiserId.toString()) ?? 'Unknown')
          : 'Unknown',
        unitId: row.unitId,
        unitName: row.unitId ? (unitName.get(row.unitId) ?? 'Unknown ad unit') : null,
        percent: row.percent,
      };
    })
    .sort(
      (a, b) =>
        Number(a.unitId !== null) - Number(b.unitId !== null) ||
        b.percent - a.percent ||
        a.campaignName.localeCompare(b.campaignName),
    );
  return { siteId: site._id.toString(), shares, freePercent: freeOf(rows, siteId, null) };
}
