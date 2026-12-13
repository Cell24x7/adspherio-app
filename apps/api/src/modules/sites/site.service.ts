/**
 * Publisher websites (PUB-01, PUB-02, PUB-05; plan 05 P1–P6, P10).
 * Records of another publisher are reported as not found.
 */
import { resolveTxt as dnsResolveTxt } from 'node:dns/promises';

import {
  SiteStatus,
  VerificationMethod,
  type CreateSiteRequest,
  type SiteCategoryRulesRequest,
  type SiteInfo,
  type UpdateSiteRequest,
  type VerificationResult,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors';
import { newPublicId, newVerificationToken } from '@/lib/ids';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { SafeFetchError, safeFetch, type SafeResponse } from '@/lib/safeFetch';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { CategoryModel } from '@/modules/categories/category.model';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';

import { AdUnitModel } from './adUnit.model';
import { refreshInterestReview } from './interestReview';
import { SiteModel, type Site } from './site.model';

const META_NAME = 'adspherio-site-verification';
const METHOD_LABELS = {
  meta_tag: 'meta tag',
  html_file: 'HTML file',
  dns_txt: 'DNS TXT record',
} as const;

// ---------------------------------------------------------------------------------------------
// Checks against the publisher's site (injectable for tests)
// ---------------------------------------------------------------------------------------------

export interface SiteCheckDeps {
  fetchPage: (url: string) => Promise<SafeResponse>;
  resolveTxt: (hostname: string) => Promise<string[][]>;
}

/** APP_ENV=local only: the path of the real URL, fetched from a local test server instead. */
async function fetchFromDevOrigin(url: string, origin: string): Promise<SafeResponse> {
  const target = new URL(url);
  const res = await fetch(new URL(target.pathname, origin), {
    headers: { 'X-Adspherio-Site': target.hostname },
    redirect: 'manual',
  });
  if (!res.ok) throw new SafeFetchError(`HTTP ${res.status}`, 'network');
  return { status: res.status, url, headers: {}, body: await res.text() };
}

const defaultDeps: SiteCheckDeps = {
  fetchPage: (url) =>
    env.SITE_CHECK_DEV_ORIGIN ? fetchFromDevOrigin(url, env.SITE_CHECK_DEV_ORIGIN) : safeFetch(url),
  resolveTxt: (hostname) => dnsResolveTxt(hostname),
};
let deps: SiteCheckDeps = defaultDeps;

/** Tests: replace the network calls. */
export function setSiteCheckDepsForTests(next: Partial<SiteCheckDeps> | null): void {
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

/** The address variants tried for a domain: https first, bare domain and www. */
const origins = (domain: string) => [
  `https://${domain}`,
  `https://www.${domain}`,
  `http://${domain}`,
  `http://www.${domain}`,
];

export function instructions(domain: string, token: string) {
  return {
    metaTag: `<meta name="${META_NAME}" content="${token}" />`,
    htmlFileUrl: `https://${domain}/adspherio-${token}.html`,
    htmlFileContent: `${META_NAME}: ${token}`,
    dnsTxtName: domain,
    dnsTxtValue: `${META_NAME}=${token}`,
  };
}

/** True when the page's <head> has our meta tag with the token (any attribute order or quotes). */
export function hasMetaTag(html: string, token: string): boolean {
  const head = /<head[\s>][\s\S]*?<\/head>/i.exec(html)?.[0] ?? html.slice(0, 200_000);
  for (const match of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    const content = /\bcontent\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (name?.toLowerCase() === META_NAME && content === token) return true;
  }
  return false;
}

async function firstOk(
  urls: string[],
  check: (page: SafeResponse) => boolean,
): Promise<{ ok: boolean; lastError: string | null }> {
  let lastError: string | null = null;
  for (const url of urls) {
    try {
      const page = await deps.fetchPage(url);
      if (page.status >= 200 && page.status < 300 && check(page))
        return { ok: true, lastError: null };
      lastError =
        page.status >= 400 ? `${url} answered ${page.status}` : `${url} does not contain the code`;
    } catch (error) {
      lastError =
        error instanceof SafeFetchError
          ? `${url}: ${error.message}`
          : `${url}: could not be reached`;
    }
  }
  return { ok: false, lastError };
}

/** Runs one verification method. Returns ok and a message for the publisher. */
export async function checkOwnership(
  domain: string,
  token: string,
  method: VerificationMethod,
): Promise<{ ok: boolean; message: string }> {
  if (method === VerificationMethod.DnsTxt) {
    try {
      const records = await deps.resolveTxt(domain);
      const wanted = instructions(domain, token).dnsTxtValue;
      const ok = records.some((parts) => parts.join('').trim() === wanted);
      return ok
        ? { ok: true, message: 'DNS TXT record found' }
        : {
            ok: false,
            message:
              'The TXT record was not found. DNS changes can take up to a few hours to show.',
          };
    } catch {
      return {
        ok: false,
        message:
          'No TXT records were found for this domain yet. DNS changes can take up to a few hours to show.',
      };
    }
  }
  if (method === VerificationMethod.MetaTag) {
    const result = await firstOk(
      origins(domain).map((origin) => `${origin}/`),
      (page) => hasMetaTag(page.body, token),
    );
    return result.ok
      ? { ok: true, message: 'Meta tag found' }
      : {
          ok: false,
          message: `The meta tag was not found on your home page. ${result.lastError ?? ''}`.trim(),
        };
  }
  const result = await firstOk(
    origins(domain).map((origin) => `${origin}/adspherio-${token}.html`),
    (page) => page.body.includes(token),
  );
  return result.ok
    ? { ok: true, message: 'Verification file found' }
    : {
        ok: false,
        message: `The verification file was not found. ${result.lastError ?? ''}`.trim(),
      };
}

/** Looks for our line in the site's ads.txt (warning only, plan 05 P6). */
export async function checkAdsTxt(
  domain: string,
  sellerId: string,
): Promise<'found' | 'missing' | 'error'> {
  let reached = false;
  for (const origin of origins(domain)) {
    try {
      const page = await deps.fetchPage(`${origin}/ads.txt`);
      if (page.status === 404) {
        reached = true;
        continue;
      }
      if (page.status < 200 || page.status >= 300) continue;
      reached = true;
      const found = page.body.split(/\r?\n/).some((raw) => {
        const line = raw.split('#')[0]!.trim().toLowerCase();
        const [system, account, relation] = line.split(',').map((part) => part.trim());
        return (
          system === env.ADS_TXT_DOMAIN &&
          account === sellerId &&
          (relation === 'direct' || relation === 'reseller')
        );
      });
      if (found) return 'found';
    } catch {
      // try the next address
    }
  }
  return reached ? 'missing' : 'error';
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export async function sellerIdOf(publisherId: Types.ObjectId | string): Promise<string> {
  const profile = await PublisherProfileModel.findOne({ userId: publisherId })
    .select('sellerId')
    .lean();
  if (!profile?.sellerId) throw badRequest('Complete your publisher profile first');
  return profile.sellerId;
}

export const adsTxtLine = (sellerId: string) => `${env.ADS_TXT_DOMAIN}, ${sellerId}, DIRECT`;
const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;

export async function toSiteInfo(
  site: Site & { createdAt?: Date },
  sellerId?: string,
): Promise<SiteInfo> {
  const [seller, adUnitCount] = await Promise.all([
    sellerId ?? sellerIdOf(site.publisherId).catch(() => ''),
    AdUnitModel.countDocuments({ siteId: site._id, status: trusted({ $ne: 'archived' }) }),
  ]);
  return {
    id: site._id.toString(),
    publicId: site.publicId,
    domain: site.domain,
    name: site.name,
    primaryCategory: site.primaryCategory,
    secondaryCategory: site.secondaryCategory ?? null,
    language: site.language,
    monthlyVisitors: site.monthlyVisitors ?? null,
    description: site.description ?? null,
    status: site.status,
    rejection:
      site.status === SiteStatus.Rejected && site.rejection
        ? { reason: site.rejection.reason, note: site.rejection.note ?? null }
        : null,
    verification: {
      token: site.verification.token,
      method: site.verification.method ?? null,
      verifiedAt: iso(site.verification.verifiedAt),
      lastCheckedAt: iso(site.verification.lastCheckedAt),
      lastCheckOk: site.verification.lastCheckOk ?? null,
      failingSince: iso(site.verification.failingSince),
      instructions: instructions(site.domain, site.verification.token),
    },
    adsTxt: {
      status: site.adsTxt?.status ?? 'unknown',
      lastCheckedAt: iso(site.adsTxt?.lastCheckedAt),
      line: adsTxtLine(seller),
    },
    categoryRules: {
      blocked: site.categoryRules?.blocked ?? [],
      allowedSensitive: site.categoryRules?.allowedSensitive ?? [],
    },
    blockedAdvertiserDomains: site.blockedAdvertiserDomains ?? [],
    interests: site.interests ?? [],
    lastImpressionAt: iso(site.lastImpressionAt),
    approvedAt: iso(site.approvedAt),
    createdAt: iso(site.createdAt) ?? new Date(0).toISOString(),
    adUnitCount,
  };
}

/** A site of this publisher, or 404. */
export async function ownSite(
  publisherId: string,
  siteId: string,
): Promise<Site & { createdAt: Date }> {
  if (!Types.ObjectId.isValid(siteId)) throw notFound('Site not found');
  const site = await SiteModel.findOne({
    _id: siteId,
    publisherId: new Types.ObjectId(publisherId),
  }).lean<Site & { createdAt: Date }>();
  if (!site) throw notFound('Site not found');
  return site;
}

export async function listOwnSites(publisherId: string): Promise<SiteInfo[]> {
  const sellerId = await sellerIdOf(publisherId).catch(() => '');
  const sites = await SiteModel.find({ publisherId: new Types.ObjectId(publisherId) })
    .sort({ createdAt: -1 })
    .lean<(Site & { createdAt: Date })[]>();
  return Promise.all(sites.map((site) => toSiteInfo(site, sellerId)));
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

async function assertCategories(slugs: (string | null | undefined)[]): Promise<void> {
  const wanted = [...new Set(slugs.filter((slug): slug is string => Boolean(slug)))];
  if (!wanted.length) return;
  const found = await CategoryModel.countDocuments({
    slug: trusted({ $in: wanted }),
    active: true,
  });
  if (found !== wanted.length)
    throw badRequest('Choose categories from the list', [
      { path: 'primaryCategory', message: 'Unknown category' },
    ]);
}

export async function createSite(
  publisherId: string,
  input: CreateSiteRequest & { domain: string },
  ctx: RequestContext,
): Promise<SiteInfo> {
  await sellerIdOf(publisherId);
  await assertCategories([input.primaryCategory, input.secondaryCategory]);
  if (
    await SiteModel.exists({ publisherId: new Types.ObjectId(publisherId), domain: input.domain })
  ) {
    throw conflict('You have already added this website');
  }
  const now = new Date();
  const site = await SiteModel.create({
    publisherId,
    publicId: newPublicId(),
    domain: input.domain,
    name: input.name,
    primaryCategory: input.primaryCategory,
    ...(input.secondaryCategory ? { secondaryCategory: input.secondaryCategory } : {}),
    language: input.language,
    ...(input.monthlyVisitors !== undefined ? { monthlyVisitors: input.monthlyVisitors } : {}),
    ...(input.description ? { description: input.description } : {}),
    status: SiteStatus.PendingVerification,
    statusHistory: [{ status: SiteStatus.PendingVerification, at: now, by: publisherId }],
    verification: { token: newVerificationToken() },
  });
  await audit(ctx, {
    action: 'site.create',
    targetType: 'site',
    targetId: site._id,
    after: { domain: site.domain },
  });
  return toSiteInfo(site.toObject());
}

export async function updateSite(
  publisherId: string,
  siteId: string,
  input: UpdateSiteRequest,
  ctx: RequestContext,
): Promise<SiteInfo> {
  const site = await ownSite(publisherId, siteId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This website is blocked');
  await assertCategories([input.primaryCategory ?? site.primaryCategory, input.secondaryCategory]);
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === null) unset[key] = 1;
    else if (value !== undefined) set[key] = value;
  }
  if (
    (set.secondaryCategory ?? site.secondaryCategory) ===
      (set.primaryCategory ?? site.primaryCategory) &&
    (set.secondaryCategory ?? site.secondaryCategory)
  ) {
    throw badRequest('Choose a different second category', [
      { path: 'secondaryCategory', message: 'Choose a different second category' },
    ]);
  }
  await SiteModel.updateOne(
    { _id: site._id },
    {
      ...(Object.keys(set).length ? { $set: set } : {}),
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
    },
  );
  await audit(ctx, {
    action: 'site.update',
    targetType: 'site',
    targetId: site._id,
    before: {
      name: site.name,
      primaryCategory: site.primaryCategory,
      // Hand-set interests (plan 14 I7).
      ...(input.interests !== undefined ? { interests: site.interests ?? [] } : {}),
    },
    after: set,
  });
  // Hand-set interests far from the site's topics are marked for admin review (review L7).
  if (
    input.interests !== undefined ||
    input.primaryCategory !== undefined ||
    input.secondaryCategory !== undefined
  )
    await refreshInterestReview(site._id);
  return toSiteInfo(await ownSite(publisherId, siteId));
}

/** "Verify now" (PUB-02). On the first success the site goes to the admin queue. */
export async function verifySite(
  publisherId: string,
  siteId: string,
  method: VerificationMethod,
  ctx: RequestContext,
  now = new Date(),
): Promise<VerificationResult> {
  const site = await ownSite(publisherId, siteId);
  if (site.status === SiteStatus.Blocked) throw forbidden('This website is blocked');
  const result = await checkOwnership(site.domain, site.verification.token, method);
  const set: Record<string, unknown> = {
    'verification.lastCheckedAt': now,
    'verification.lastCheckOk': result.ok,
  };
  const push: Record<string, unknown>[] = [];
  let firstTime = false;
  if (result.ok) {
    set['verification.method'] = method;
    set['verification.verifiedAt'] = site.verification.verifiedAt ?? now;
    if (site.status === SiteStatus.PendingVerification) {
      firstTime = true;
      set.status = SiteStatus.PendingApproval;
      push.push(
        { status: SiteStatus.Verified, at: now, by: publisherId, reason: method },
        { status: SiteStatus.PendingApproval, at: now, by: publisherId },
      );
    }
  }
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: set,
      ...(result.ok ? { $unset: { 'verification.failingSince': 1 } } : {}),
      ...(push.length ? { $push: { statusHistory: { $each: push } } } : {}),
    },
  );
  await audit(ctx, {
    action: result.ok ? 'site.verify' : 'site.verify_failed',
    targetType: 'site',
    targetId: site._id,
    after: { method, ok: result.ok },
  });
  if (result.ok) {
    await refreshAdsTxt(site._id, site.domain, site.publisherId, now).catch((error: unknown) =>
      logger.warn({ err: error }, 'ads.txt check failed'),
    );
    if (firstTime) {
      await notifyAdmins('admin.site_review_needed', {
        domain: site.domain,
        siteId: site._id.toString(),
      });
      await notify(site.publisherId, 'publishing.site_verified', {
        domain: site.domain,
        siteId: site._id.toString(),
      });
    }
  }
  return {
    ok: result.ok,
    method,
    message: result.message,
    site: await toSiteInfo(await ownSite(publisherId, siteId)),
  };
}

async function refreshAdsTxt(
  siteId: Types.ObjectId,
  domain: string,
  publisherId: Types.ObjectId,
  now = new Date(),
): Promise<void> {
  const status = await checkAdsTxt(domain, await sellerIdOf(publisherId));
  await SiteModel.updateOne({ _id: siteId }, { $set: { adsTxt: { status, lastCheckedAt: now } } });
}

/** "Check ads.txt now". */
export async function checkSiteAdsTxt(publisherId: string, siteId: string): Promise<SiteInfo> {
  const site = await ownSite(publisherId, siteId);
  await refreshAdsTxt(site._id, site.domain, site.publisherId);
  return toSiteInfo(await ownSite(publisherId, siteId));
}

/** After a rejection: the publisher asks for a new review (the site must still be verified). */
export async function requestReview(
  publisherId: string,
  siteId: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<SiteInfo> {
  const site = await ownSite(publisherId, siteId);
  if (site.status !== SiteStatus.Rejected)
    throw badRequest('Only a rejected website can be sent for review again');
  if (!site.verification.verifiedAt) throw badRequest('Verify the website first');
  await SiteModel.updateOne(
    { _id: site._id },
    {
      $set: { status: SiteStatus.PendingApproval },
      $unset: { rejection: 1 },
      $push: {
        statusHistory: {
          status: SiteStatus.PendingApproval,
          at: now,
          by: publisherId,
          reason: 'resubmitted',
        },
      },
    },
  );
  await audit(ctx, {
    action: 'site.request_review',
    targetType: 'site',
    targetId: site._id,
    before: { status: site.status },
    after: { status: SiteStatus.PendingApproval },
  });
  await notifyAdmins('admin.site_review_needed', {
    domain: site.domain,
    siteId: site._id.toString(),
  });
  return toSiteInfo(await ownSite(publisherId, siteId));
}

/** PUB-05: allowed and blocked categories, blocked advertiser domains. */
export async function updateCategoryRules(
  publisherId: string,
  siteId: string,
  input: SiteCategoryRulesRequest & { blockedAdvertiserDomains: string[] },
  ctx: RequestContext,
): Promise<SiteInfo> {
  const site = await ownSite(publisherId, siteId);
  const categories = await CategoryModel.find({
    slug: trusted({ $in: [...input.blocked, ...input.allowedSensitive] }),
  })
    .select('slug sensitive')
    .lean();
  const bySlug = new Map(categories.map((category) => [category.slug, category.sensitive]));
  for (const slug of input.blocked) {
    if (!bySlug.has(slug))
      throw badRequest(`Unknown category ${slug}`, [
        { path: 'blocked', message: `Unknown category ${slug}` },
      ]);
  }
  for (const slug of input.allowedSensitive) {
    if (bySlug.get(slug) !== true)
      throw badRequest(`${slug} is not a sensitive category`, [
        { path: 'allowedSensitive', message: `${slug} is not a sensitive category` },
      ]);
  }
  const rules = {
    categoryRules: {
      // Sensitive categories are controlled only through allowedSensitive.
      blocked: [...new Set(input.blocked.filter((slug) => bySlug.get(slug) === false))].sort(),
      allowedSensitive: [...new Set(input.allowedSensitive)].sort(),
    },
    blockedAdvertiserDomains: [...new Set(input.blockedAdvertiserDomains)].sort(),
  };
  await SiteModel.updateOne({ _id: site._id }, { $set: rules });
  await audit(ctx, {
    action: 'site.category_rules',
    targetType: 'site',
    targetId: site._id,
    before: {
      categoryRules: site.categoryRules,
      blockedAdvertiserDomains: site.blockedAdvertiserDomains,
    },
    after: rules,
  });
  return toSiteInfo(await ownSite(publisherId, siteId));
}

// ---------------------------------------------------------------------------------------------
// Weekly re-check (plan 05 P5)
// ---------------------------------------------------------------------------------------------

const RECHECK_STATUSES = [
  SiteStatus.PendingApproval,
  SiteStatus.Approved,
  SiteStatus.Verified,
  SiteStatus.Rejected,
];

/** Re-checks every verified site with the method that worked. Returns counts. */
export async function reverifyAllSites(
  now = new Date(),
): Promise<{ checked: number; failing: number; restored: number }> {
  const sites = await SiteModel.find({
    status: trusted({ $in: RECHECK_STATUSES }),
    'verification.method': trusted({ $exists: true }),
  }).lean<Site[]>();
  let failing = 0;
  let restored = 0;
  for (const site of sites) {
    const method = site.verification.method as VerificationMethod;
    let ok: boolean;
    try {
      ok = (await checkOwnership(site.domain, site.verification.token, method)).ok;
    } catch (error) {
      logger.warn({ err: error, siteId: site._id.toString() }, 'site re-check failed to run');
      continue;
    }
    if (ok) {
      if (site.verification.failingSince) restored++;
      await SiteModel.updateOne(
        { _id: site._id },
        {
          $set: { 'verification.lastCheckedAt': now, 'verification.lastCheckOk': true },
          $unset: { 'verification.failingSince': 1 },
        },
      );
    } else {
      failing++;
      const firstFailure = !site.verification.failingSince;
      await SiteModel.updateOne(
        { _id: site._id },
        {
          $set: {
            'verification.lastCheckedAt': now,
            'verification.lastCheckOk': false,
            ...(firstFailure ? { 'verification.failingSince': now } : {}),
          },
        },
      );
      if (firstFailure)
        await notify(site.publisherId, 'publishing.verification_lost', {
          domain: site.domain,
          siteId: site._id.toString(),
          method: METHOD_LABELS[method],
        });
    }
    await refreshAdsTxt(site._id, site.domain, site.publisherId, now).catch(() => undefined);
  }
  return { checked: sites.length, failing, restored };
}
