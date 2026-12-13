/**
 * Publisher apps (APP-01, plan 15 P1–P15). An app is a `sites` document with `kind: 'app'`, so
 * units, brand safety, reports, earnings and payouts work as for websites. Records of another
 * publisher are reported as not found. Every change is audited.
 */
import { randomBytes } from 'node:crypto';

import {
  AppStoreStatus,
  SDK_VERSIONS,
  SiteKind,
  SiteStatus,
  VerificationMethod,
  compareSdkVersions,
  parseStoreUrl,
  sdkVersionWarning,
  type AppInfo,
  type AppKeyInfo,
  type AppLookupPreview,
  type AppSdkVersions,
  type CreateAppRequest,
  type StoreRef,
  type UpdateAppRequest,
  type VerificationResult,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { decryptField, encryptField } from '@/lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors';
import { newPublicId, newVerificationToken } from '@/lib/ids';
import { logger } from '@/lib/logger';
import { LIMITS, consume } from '@/lib/rateLimit';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { sdkVersionCounts } from '@/modules/serving/counters';
import { getSettings } from '@/modules/settings/settings.service';

import { refreshInterestReview } from './interestReview';
import { SiteModel, type Site } from './site.model';
import {
  adsTxtLine,
  assertCategories,
  isApp,
  notifyIds,
  ownSite,
  refreshAdsTxt,
  sellerIdOf,
  toSiteInfo,
} from './site.service';
import { fetchIcon, lookupStore, storeIcon, type StoreListing } from './storeLookup';

type SiteDoc = Site & { createdAt: Date };

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Apps switched off (P15): none can be added, looked up or refreshed. */
async function assertAppsEnabled(): Promise<void> {
  if (!(await getSettings('business')).appsEnabled)
    throw badRequest('Apps are not available yet', [
      { path: 'store', message: 'Apps are coming soon' },
    ]);
}

function storeRefOf(store: string): StoreRef {
  const ref = parseStoreUrl(store);
  if (!ref)
    throw badRequest('Paste a Google Play or App Store link', [
      { path: 'store', message: 'Not a Google Play or App Store link' },
    ]);
  return ref;
}

/** A new app key (R4): 32 random bytes as base64url (43 characters) and a short id. */
export function newAppKey(): { id: string; key: string } {
  return { id: randomBytes(6).toString('base64url'), key: randomBytes(32).toString('base64url') };
}

const activeKeys = (site: Pick<Site, 'app'>) => (site.app?.keys ?? []).filter((k) => !k.revokedAt);

/** The publisher's own app (any status), or 404. */
export async function ownApp(publisherId: string, appId: string): Promise<SiteDoc> {
  const site = await ownSite(publisherId, appId).catch(() => {
    throw notFound('App not found');
  });
  if (!isApp(site) || !site.app) throw notFound('App not found');
  return site;
}

/** The publisher's view of an app: the site fields, store details and the active keys (R4). */
export async function toAppInfo(site: SiteDoc, sellerId?: string): Promise<AppInfo> {
  const info = await toSiteInfo(site, sellerId);
  const keys: AppKeyInfo[] = [];
  for (const key of activeKeys(site)) {
    try {
      keys.push({
        id: key.id,
        key: decryptField(key.keyEnc),
        createdAt: key.createdAt.toISOString(),
      });
    } catch (error) {
      logger.error({ err: error, siteId: site._id.toString() }, 'app key cannot be read');
    }
  }
  return { ...info, app: info.app!, keys };
}

/** The icon of a listing, in our storage; null when it cannot be read or stored. */
async function copyIcon(listing: StoreListing): Promise<{ key: string; url: string } | null> {
  const png = await fetchIcon(listing.iconSourceUrl);
  if (!png) return null;
  try {
    return await storeIcon(png);
  } catch (error) {
    logger.warn({ err: error }, 'app icon not stored');
    return null;
  }
}

/** Store fields of a listing for `site.app` (P2). */
const storeFields = (listing: StoreListing, now: Date) => ({
  storeUrl: listing.storeUrl,
  storeStatus: listing.status,
  lastLookupAt: now,
  ...(listing.bundleId ? { bundleId: listing.bundleId } : {}),
  ...(listing.developerName ? { developerName: listing.developerName } : {}),
  ...(listing.developerUrl ? { developerUrl: listing.developerUrl } : {}),
  ...(listing.genre ? { storeGenre: listing.genre } : {}),
});

// ---------------------------------------------------------------------------------------------
// Publisher actions
// ---------------------------------------------------------------------------------------------

/** "Look it up" (P6): what the store says, before the app is saved. */
export async function lookupApp(publisherId: string, store: string): Promise<AppLookupPreview> {
  await assertAppsEnabled();
  const ref = storeRefOf(store);
  await consume(LIMITS.storeLookupPerUser, publisherId, 'Too many store lookups. Try again later.');
  const [listing, alreadyAdded] = await Promise.all([
    lookupStore(ref),
    SiteModel.exists({
      publisherId: new Types.ObjectId(publisherId),
      kind: SiteKind.App,
      'app.platform': ref.platform,
      'app.storeId': ref.storeId,
    }),
  ]);
  const icon = await fetchIcon(listing.iconSourceUrl);
  return {
    platform: ref.platform,
    storeId: ref.storeId,
    storeUrl: listing.storeUrl,
    storeStatus: listing.status,
    name: listing.name,
    bundleId: listing.bundleId,
    iconDataUrl: icon ? `data:image/png;base64,${icon.toString('base64')}` : null,
    developerName: listing.developerName,
    developerUrl: listing.developerUrl,
    developerDomain: listing.developerDomain,
    storeGenre: listing.genre,
    suggestedCategory: listing.suggestedCategory,
    forChildren: listing.forChildren,
    alreadyAdded: Boolean(alreadyAdded),
  };
}

/**
 * Adds an app (P5–P9). The name, icon, bundle and developer domain come from the store; the
 * domain is never typed by the publisher (P7). Children's apps are refused (P8).
 */
export async function createApp(
  publisherId: string,
  input: CreateAppRequest,
  ctx: RequestContext,
  now = new Date(),
): Promise<AppInfo> {
  await assertAppsEnabled();
  const sellerId = await sellerIdOf(publisherId);
  const ref = storeRefOf(input.store);
  if (input.forChildren)
    throw badRequest('Apps made for children are not accepted yet', [
      { path: 'forChildren', message: 'Apps made for children are not accepted yet' },
    ]);
  await assertCategories([input.primaryCategory, input.secondaryCategory]);
  if (
    await SiteModel.exists({
      publisherId: new Types.ObjectId(publisherId),
      kind: SiteKind.App,
      'app.platform': ref.platform,
      'app.storeId': ref.storeId,
    })
  )
    throw conflict('You have already added this app');
  await consume(LIMITS.storeLookupPerUser, publisherId, 'Too many store lookups. Try again later.');

  const listing = await lookupStore(ref);
  if (listing.status === AppStoreStatus.NotFound)
    throw badRequest('We could not find this app in the store', [
      { path: 'store', message: 'Check the link: the app must be published' },
    ]);
  if (listing.forChildren)
    throw badRequest('Apps made for children are not accepted yet', [
      { path: 'store', message: 'The store lists this app for children' },
    ]);
  const name = listing.name ?? input.name;
  if (!name)
    throw badRequest('We could not read the store page. Enter the app name.', [
      { path: 'name', message: 'Enter the app name' },
    ]);
  const icon = await copyIcon(listing);
  const key = newAppKey();
  const site = await SiteModel.create({
    publisherId,
    publicId: newPublicId(),
    kind: SiteKind.App,
    ...(listing.developerDomain ? { domain: listing.developerDomain } : {}),
    name,
    primaryCategory: input.primaryCategory,
    ...(input.secondaryCategory ? { secondaryCategory: input.secondaryCategory } : {}),
    language: input.language,
    ...(input.monthlyVisitors !== undefined ? { monthlyVisitors: input.monthlyVisitors } : {}),
    ...(input.description ? { description: input.description } : {}),
    status: SiteStatus.PendingVerification,
    statusHistory: [{ status: SiteStatus.PendingVerification, at: now, by: publisherId }],
    // Apps verify through app-ads.txt; the token is kept only because every site has one.
    verification: { token: newVerificationToken() },
    app: {
      platform: ref.platform,
      storeId: ref.storeId,
      ...storeFields(listing, now),
      ...(icon ? { iconUrl: icon.url, iconKey: icon.key } : {}),
      forChildren: false,
      shareLocation: false,
      keys: [{ id: key.id, keyEnc: encryptField(key.key), createdAt: now }],
    },
  });
  await audit(ctx, {
    action: 'app.create',
    targetType: 'site',
    targetId: site._id,
    after: {
      platform: ref.platform,
      storeId: ref.storeId,
      storeStatus: listing.status,
      domain: listing.developerDomain,
      keyId: key.id,
    },
  });
  return toAppInfo(site.toObject(), sellerId);
}

export async function listOwnApps(publisherId: string): Promise<AppInfo[]> {
  const sellerId = await sellerIdOf(publisherId).catch(() => '');
  const sites = await SiteModel.find({
    publisherId: new Types.ObjectId(publisherId),
    kind: SiteKind.App,
  })
    .sort({ createdAt: -1 })
    .lean<SiteDoc[]>();
  return Promise.all(sites.map((site) => toAppInfo(site, sellerId)));
}

export async function getOwnApp(publisherId: string, appId: string): Promise<AppInfo> {
  return toAppInfo(await ownApp(publisherId, appId));
}

/** Category, language, interests, location sharing; the name only when the store is unread. */
export async function updateApp(
  publisherId: string,
  appId: string,
  input: UpdateAppRequest,
  ctx: RequestContext,
): Promise<AppInfo> {
  const site = await ownApp(publisherId, appId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This app is blocked');
  if (input.name !== undefined && site.app!.storeStatus !== AppStoreStatus.Unknown)
    throw badRequest('The name comes from the store', [
      { path: 'name', message: 'Change it in the store, then press Refresh' },
    ]);
  await assertCategories([input.primaryCategory ?? site.primaryCategory, input.secondaryCategory]);
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [key, value] of Object.entries(input)) {
    const path = key === 'shareLocation' ? 'app.shareLocation' : key;
    if (value === null) unset[path] = 1;
    else if (value !== undefined) set[path] = value;
  }
  const secondary = (set.secondaryCategory ??
    (unset.secondaryCategory ? null : site.secondaryCategory)) as string | null | undefined;
  if (secondary && secondary === (set.primaryCategory ?? site.primaryCategory))
    throw badRequest('Choose a different second category', [
      { path: 'secondaryCategory', message: 'Choose a different second category' },
    ]);
  await SiteModel.updateOne(
    { _id: site._id },
    {
      ...(Object.keys(set).length ? { $set: set } : {}),
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
    },
  );
  await audit(ctx, {
    action: 'app.update',
    targetType: 'site',
    targetId: site._id,
    before: {
      name: site.name,
      primaryCategory: site.primaryCategory,
      shareLocation: site.app!.shareLocation,
      ...(input.interests !== undefined ? { interests: site.interests ?? [] } : {}),
    },
    after: { ...set, ...(Object.keys(unset).length ? { unset: Object.keys(unset) } : {}) },
  });
  if (
    input.interests !== undefined ||
    input.primaryCategory !== undefined ||
    input.secondaryCategory !== undefined
  )
    await refreshInterestReview(site._id);
  return getOwnApp(publisherId, appId);
}

/**
 * "Check now" (P7): our line in app-ads.txt on the developer domain from the store. On the first
 * success the app goes to the admin queue, like a verified website.
 */
export async function verifyApp(
  publisherId: string,
  appId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<VerificationResult> {
  const site = await ownApp(publisherId, appId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This app is blocked');
  const sellerId = await sellerIdOf(publisherId);
  const status = site.domain ? await refreshAdsTxt(site, now) : 'error';
  const ok = status === 'found';
  const message = !site.domain
    ? 'The store listing has no developer website yet. Add it in the store and press Refresh, or contact support.'
    : ok
      ? 'app-ads.txt line found'
      : status === 'missing'
        ? `Add this line to https://${site.domain}/app-ads.txt: ${adsTxtLine(sellerId)}`
        : `We could not reach https://${site.domain}/app-ads.txt. Check that the website is up.`;
  const set: Record<string, unknown> = {
    'verification.lastCheckedAt': now,
    'verification.lastCheckOk': ok,
  };
  const push: Record<string, unknown>[] = [];
  let firstTime = false;
  if (ok) {
    set['verification.method'] = VerificationMethod.AppAdsTxt;
    set['verification.verifiedAt'] = site.verification.verifiedAt ?? now;
    if (site.status === SiteStatus.PendingVerification) {
      firstTime = true;
      set.status = SiteStatus.PendingApproval;
      push.push(
        { status: SiteStatus.Verified, at: now, by: publisherId, reason: 'app_ads_txt' },
        { status: SiteStatus.PendingApproval, at: now, by: publisherId },
      );
    }
  }
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: set,
      ...(ok ? { $unset: { 'verification.failingSince': 1 } } : {}),
      ...(push.length ? { $push: { statusHistory: { $each: push } } } : {}),
    },
  );
  await audit(ctx, {
    action: ok ? 'app.verify' : 'app.verify_failed',
    targetType: 'site',
    targetId: site._id,
    after: { method: VerificationMethod.AppAdsTxt, ok, domain: site.domain ?? null },
  });
  if (firstTime) {
    await notifyAdmins('admin.site_review_needed', notifyIds(site));
    await notify(site.publisherId, 'publishing.site_verified', notifyIds(site));
  }
  return {
    ok,
    method: VerificationMethod.AppAdsTxt,
    message,
    site: await toSiteInfo(await ownApp(publisherId, appId), sellerId),
  };
}

/** "Refresh" (P13): reads the store again, Google Play included (publisher-initiated). */
export async function refreshAppStore(
  publisherId: string,
  appId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<AppInfo> {
  const site = await ownApp(publisherId, appId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This app is blocked');
  await consume(LIMITS.storeLookupPerUser, publisherId, 'Too many store lookups. Try again later.');
  const app = site.app!;
  const listing = await lookupStore({ platform: app.platform, storeId: app.storeId });
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(storeFields(listing, now))) set[`app.${key}`] = value;
  if (listing.status === AppStoreStatus.Live) {
    if (listing.name) set.name = listing.name;
    // The store's developer website is the only source of the domain (P7).
    if (listing.developerDomain) set.domain = listing.developerDomain;
    const icon = await copyIcon(listing);
    if (icon) {
      set['app.iconUrl'] = icon.url;
      set['app.iconKey'] = icon.key;
    }
  }
  await SiteModel.updateOne({ _id: site._id }, { $set: set });
  await audit(ctx, {
    action: 'app.refresh_store',
    targetType: 'site',
    targetId: site._id,
    before: { storeStatus: app.storeStatus, domain: site.domain ?? null, name: site.name },
    after: {
      storeStatus: listing.status,
      domain: set.domain ?? site.domain ?? null,
      name: set.name ?? site.name,
    },
  });
  if (listing.forChildren)
    logger.warn({ siteId: site._id.toString() }, 'store now lists the app for children');
  return getOwnApp(publisherId, appId);
}

/** A new app key (R4). The old one stays valid until revoked; at most 2 are active. */
export async function createAppKey(
  publisherId: string,
  appId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<AppInfo> {
  const site = await ownApp(publisherId, appId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This app is blocked');
  if (activeKeys(site).length >= 2)
    throw badRequest('An app has at most 2 keys. Revoke the old one first.');
  const key = newAppKey();
  await SiteModel.updateOne(
    { _id: site._id },
    { $push: { 'app.keys': { id: key.id, keyEnc: encryptField(key.key), createdAt: now } } },
  );
  // The key itself is never in the audit log.
  await audit(ctx, {
    action: 'app.key_create',
    targetType: 'site',
    targetId: site._id,
    after: { keyId: key.id },
  });
  return getOwnApp(publisherId, appId);
}

/** Revokes a key: app versions that carry it get no ads. The last active key cannot go. */
export async function revokeAppKey(
  publisherId: string,
  appId: string,
  keyId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<AppInfo> {
  const site = await ownApp(publisherId, appId);
  const active = activeKeys(site);
  if (!active.some((key) => key.id === keyId)) throw notFound('Key not found');
  if (active.length < 2) throw badRequest('Make a new key first: an app needs one key');
  await SiteModel.updateOne(
    { _id: site._id },
    { $set: { 'app.keys.$[key].revokedAt': now } },
    { arrayFilters: [{ 'key.id': keyId, 'key.revokedAt': trusted({ $exists: false }) }] },
  );
  await audit(ctx, {
    action: 'app.key_revoke',
    targetType: 'site',
    targetId: site._id,
    after: { keyId },
  });
  return getOwnApp(publisherId, appId);
}

/** SDK versions that called in the last 7 days, with warnings (R20). */
export async function appSdkVersions(
  publisherId: string,
  appId: string,
  now = new Date(),
): Promise<AppSdkVersions> {
  const site = await ownApp(publisherId, appId);
  const platform = site.app!.platform;
  const days = await sdkVersionCounts(site._id.toString(), now);
  const byVersion = new Map<string, { requests: number; lastSeen: string }>();
  for (const { date, counts } of days)
    for (const [field, count] of Object.entries(counts)) {
      const [fieldPlatform, version] = field.split('/');
      if (fieldPlatform !== platform || !version) continue;
      const row = byVersion.get(version) ?? { requests: 0, lastSeen: date };
      row.requests += Number(count) || 0;
      if (date > row.lastSeen) row.lastSeen = date;
      byVersion.set(version, row);
    }
  return {
    platform,
    latest: SDK_VERSIONS[platform].latest,
    minSupported: SDK_VERSIONS[platform].minSupported,
    versions: [...byVersion.entries()]
      .sort(([a], [b]) => compareSdkVersions(b, a))
      .map(([version, row]) => ({
        version,
        requests: row.requests,
        lastSeen: row.lastSeen,
        warning: sdkVersionWarning(platform, version),
      })),
  };
}

// ---------------------------------------------------------------------------------------------
// Weekly store re-check (P13): iOS only (the iTunes Lookup API)
// ---------------------------------------------------------------------------------------------

const STORE_RECHECK_STATUSES = [
  SiteStatus.PendingVerification,
  SiteStatus.PendingApproval,
  SiteStatus.Approved,
  SiteStatus.Verified,
];

/**
 * Looks every iOS app up again. An app gone from the store gets `not_found` and the publisher and
 * admins are told once; it is not blocked (P13). Google Play is never read on a schedule.
 */
export async function recheckAppStores(
  now = new Date(),
): Promise<{ checked: number; missing: number }> {
  const sites = await SiteModel.find({
    kind: SiteKind.App,
    'app.platform': 'ios',
    status: trusted({ $in: STORE_RECHECK_STATUSES }),
  }).lean<SiteDoc[]>();
  let missing = 0;
  for (const site of sites) {
    const app = site.app!;
    let listing: StoreListing;
    try {
      listing = await lookupStore({ platform: app.platform, storeId: app.storeId });
    } catch (error) {
      logger.warn({ err: error, siteId: site._id.toString() }, 'store re-check failed to run');
      continue;
    }
    // A failed lookup says nothing: the last known status stays.
    if (listing.status === AppStoreStatus.Unknown) continue;
    await SiteModel.updateOne(
      { _id: site._id },
      {
        $set: {
          'app.storeStatus': listing.status,
          'app.lastLookupAt': now,
          ...(listing.bundleId && !app.bundleId ? { 'app.bundleId': listing.bundleId } : {}),
        },
      },
    );
    if (listing.status === AppStoreStatus.NotFound) {
      missing++;
      if (app.storeStatus !== AppStoreStatus.NotFound) {
        const ids = { domain: notifyIds(site).domain, siteId: site._id.toString() };
        await notify(site.publisherId, 'publishing.app_store_missing', ids);
        await notifyAdmins('admin.app_store_missing', ids);
      }
    }
  }
  return { checked: sites.length, missing };
}
