/**
 * Auto ads (plan 19): the publisher adds only the site script; the script places the ad spaces.
 * Each auto space is an ordinary ad unit with `auto` settings, so serving, reports, earnings and
 * placement rules work for it unchanged. The super admin decides the spaces per website; a
 * website gets the default spaces once, when it is verified (or approved, or by the migration).
 */
import {
  AdFormat,
  AdUnitStatus,
  NoFillBehavior,
  PlacementLabel,
  SiteKind,
  SiteStatus,
  getAdSize,
  type AutoAdPosition,
  type AutoAdsInfo,
  type AutoAdsRequest,
  type AutoAdSlotInfo,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { badRequest, notFound } from '@/lib/errors';
import { newPublicId } from '@/lib/ids';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { adTagUrl } from '@/modules/serving/urls';
import { AdUnitModel, type AdUnit } from '@/modules/sites/adUnit.model';
import { SiteModel, type Site } from '@/modules/sites/site.model';

/** Statuses in which a website has ad spaces (as for units made by hand). */
const SPACE_SITE_STATUSES: readonly SiteStatus[] = [
  SiteStatus.PendingApproval,
  SiteStatus.Approved,
];

interface SlotSpec {
  name: string;
  position: AutoAdPosition;
  paragraph?: number;
  selector?: string;
  sizes: string[];
}

/** The spaces every new website starts with; the super admin can change or remove them. */
export const DEFAULT_AUTO_SLOTS: readonly SlotSpec[] = [
  {
    name: 'Auto: inside the content',
    position: 'in_content',
    paragraph: 2,
    sizes: ['300x250', '336x280'],
  },
  { name: 'Auto: end of the content', position: 'end_of_content', sizes: ['300x250', '728x90'] },
  { name: 'Auto: bottom anchor', position: 'anchor_bottom', sizes: ['320x50', '728x90'] },
];

const LABEL_OF: Record<AutoAdPosition, PlacementLabel> = {
  in_content: PlacementLabel.InContent,
  end_of_content: PlacementLabel.Footer,
  anchor_bottom: PlacementLabel.Other,
  before_selector: PlacementLabel.Other,
  after_selector: PlacementLabel.Other,
};

const sizeDocs = (keys: readonly string[]) =>
  keys.map((key) => {
    const size = getAdSize(key);
    if (!size) throw badRequest('Unknown size');
    return { width: size.width, height: size.height };
  });

const autoDoc = (spec: SlotSpec) => ({
  position: spec.position,
  ...(spec.position === 'in_content' ? { paragraph: spec.paragraph ?? 2 } : {}),
  ...((spec.position === 'before_selector' || spec.position === 'after_selector') && spec.selector
    ? { selector: spec.selector }
    : {}),
});

const isWeb = (site: Pick<Site, 'kind'>) => (site.kind ?? SiteKind.Web) === SiteKind.Web;

/**
 * Makes the default spaces of a website once (verified, approved or the migration). Apps, sites
 * not yet verified and sites already set up are left alone.
 */
export async function ensureDefaultAutoSlots(siteId: Types.ObjectId | string): Promise<number> {
  const site = await SiteModel.findById(siteId).lean();
  if (!site || !isWeb(site) || site.autoAds?.setupAt) return 0;
  if (!SPACE_SITE_STATUSES.includes(site.status)) return 0;
  // Claim the setup first, so two callers never both make the spaces.
  const claimed = await SiteModel.updateOne(
    { _id: site._id, 'autoAds.setupAt': trusted({ $exists: false }) },
    { $set: { 'autoAds.setupAt': new Date() } },
  );
  if (claimed.modifiedCount !== 1) return 0;
  await AdUnitModel.insertMany(
    DEFAULT_AUTO_SLOTS.map((spec) => ({
      siteId: site._id,
      publisherId: site.publisherId,
      publicId: newPublicId(),
      name: spec.name,
      format: AdFormat.Banner,
      sizes: sizeDocs(spec.sizes),
      placement: LABEL_OF[spec.position],
      noFill: { behavior: NoFillBehavior.Collapse },
      auto: autoDoc(spec),
      status: AdUnitStatus.Active,
    })),
  );
  logger.info({ siteId: site._id.toString() }, 'auto ad spaces made');
  return DEFAULT_AUTO_SLOTS.length;
}

const sizeKey = (size: { width: number; height: number }) =>
  `${size.width.toString()}x${size.height.toString()}`;

function slotInfo(unit: AdUnit): AutoAdSlotInfo {
  return {
    id: unit._id.toString(),
    publicId: unit.publicId,
    name: unit.name,
    position: unit.auto!.position,
    paragraph: unit.auto?.paragraph ?? null,
    selector: unit.auto?.selector ?? null,
    sizes: unit.sizes.map(sizeKey),
    active: unit.status === AdUnitStatus.Active,
  };
}

const siteScriptOf = (site: Pick<Site, 'publicId' | 'kind'>) =>
  isWeb(site) ? `<script async src="${adTagUrl()}" data-site="${site.publicId}"></script>` : null;

async function infoOf(site: Site): Promise<AutoAdsInfo> {
  const units = await AdUnitModel.find({
    siteId: site._id,
    auto: trusted({ $exists: true }),
    status: trusted({ $ne: AdUnitStatus.Archived }),
  })
    .sort({ createdAt: 1 })
    .lean<AdUnit[]>();
  return {
    siteId: site._id.toString(),
    enabled: !site.autoAds?.disabled,
    slots: units.map(slotInfo),
    siteScript: siteScriptOf(site),
  };
}

async function loadSite(siteId: string): Promise<Site> {
  if (!Types.ObjectId.isValid(siteId)) throw notFound('Website not found');
  const site = await SiteModel.findById(siteId).lean<Site>();
  if (!site) throw notFound('Website not found');
  return site;
}

/** GET /admin/sites/:id/auto-ads (any admin). */
export async function getAutoAds(siteId: string): Promise<AutoAdsInfo> {
  const site = await loadSite(siteId);
  if (await ensureDefaultAutoSlots(site._id)) return infoOf(await loadSite(siteId));
  return infoOf(site);
}

/** GET /publisher/sites/:id/auto-ads: the publisher's own website, read only. */
export async function getOwnAutoAds(publisherId: string, siteId: string): Promise<AutoAdsInfo> {
  const site = await loadSite(siteId);
  if (!site.publisherId.equals(publisherId)) throw notFound('Website not found');
  if (await ensureDefaultAutoSlots(site._id)) return infoOf(await loadSite(siteId));
  return infoOf(site);
}

/**
 * PUT /admin/sites/:id/auto-ads (super admin): the whole setup. Spaces in the list are updated
 * (by id) or made; auto spaces left out are archived (their reports stay).
 */
export async function saveAutoAds(
  siteId: string,
  body: AutoAdsRequest,
  ctx: RequestContext,
): Promise<AutoAdsInfo> {
  const site = await loadSite(siteId);
  if (!isWeb(site)) throw badRequest('Apps place their ads in the app; auto ads are for websites');
  if (!SPACE_SITE_STATUSES.includes(site.status))
    throw badRequest('Auto ads start once the website is verified');

  const existing = await AdUnitModel.find({
    siteId: site._id,
    auto: trusted({ $exists: true }),
    status: trusted({ $ne: AdUnitStatus.Archived }),
  }).lean<AdUnit[]>();
  const byId = new Map(existing.map((unit) => [unit._id.toString(), unit]));
  const before = { enabled: !site.autoAds?.disabled, slots: existing.map(slotInfo) };

  const slots = body.slots.map((slot) => ({ ...slot, active: slot.active ?? true }));
  slots.forEach((slot, index) => {
    if (slot.id && !byId.has(slot.id))
      throw badRequest('Some fields are invalid', [
        { path: `slots.${index.toString()}.id`, message: 'This ad space is not on this website' },
      ]);
  });

  const keep = new Set<string>();
  for (const slot of slots) {
    const spec: SlotSpec = {
      name: slot.name,
      position: slot.position,
      ...(typeof slot.paragraph === 'number' ? { paragraph: slot.paragraph } : {}),
      ...(slot.selector ? { selector: slot.selector } : {}),
      sizes: slot.sizes,
    };
    const fields = {
      name: spec.name,
      sizes: sizeDocs(spec.sizes),
      placement: LABEL_OF[spec.position],
      auto: autoDoc(spec),
      status: slot.active ? AdUnitStatus.Active : AdUnitStatus.Paused,
    };
    if (slot.id) {
      keep.add(slot.id);
      await AdUnitModel.updateOne({ _id: slot.id, siteId: site._id }, { $set: fields });
    } else {
      await AdUnitModel.create({
        siteId: site._id,
        publisherId: site.publisherId,
        publicId: newPublicId(),
        format: AdFormat.Banner,
        noFill: { behavior: NoFillBehavior.Collapse },
        ...fields,
      });
    }
  }
  const removed = existing.filter((unit) => !keep.has(unit._id.toString())).map((u) => u._id);
  if (removed.length > 0)
    await AdUnitModel.updateMany(
      { _id: trusted({ $in: removed }) },
      { $set: { status: AdUnitStatus.Archived } },
    );
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: {
        'autoAds.disabled': !body.enabled,
        'autoAds.setupAt': site.autoAds?.setupAt ?? new Date(),
      },
    },
  );
  const after = await infoOf(await loadSite(siteId));
  await audit(ctx, {
    action: 'site.auto_ads',
    targetType: 'site',
    targetId: site._id,
    before,
    after: { enabled: after.enabled, slots: after.slots },
  });
  return after;
}
