/**
 * A live ad set-up for serving tests: an active publisher with an approved site and unit, and an
 * active advertiser with money, an active campaign and an approved banner ad.
 */
import { AccountStatus, Role } from '@adspherio/shared';
import { randomUUID } from 'node:crypto';

import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { createUser } from './testApp';

export const SITE_DOMAIN = 'news.example';
export const PAGE_URL = `https://www.${SITE_DOMAIN}/cricket/today`;
export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const publicId = () => randomUUID().replace(/-/g, '').slice(0, 12);

export async function createPublisherSite(
  input: { noFill?: 'collapse' | 'blank' | 'fallback_html'; format?: 'banner' | 'video' } = {},
) {
  const publisher = await createUser({ role: Role.Publisher, status: AccountStatus.Active });
  await PublisherProfileModel.create({
    userId: publisher._id,
    publisherType: 'business',
    displayName: 'News Example',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    sellerId: publicId(),
  });
  const site = await SiteModel.create({
    publisherId: publisher._id,
    domain: SITE_DOMAIN,
    name: 'News Example',
    primaryCategory: 'news',
    language: 'en',
    status: 'approved',
    approvedAt: new Date(),
    publicId: publicId(),
    verification: { token: randomUUID() },
  });
  const format = input.format ?? 'banner';
  const unit = await AdUnitModel.create({
    siteId: site._id,
    publisherId: publisher._id,
    publicId: publicId(),
    name: 'Sidebar',
    format,
    placement: 'sidebar',
    sizes: format === 'banner' ? [{ width: 300, height: 250 }] : [],
    noFill: { behavior: input.noFill ?? 'collapse' },
    status: 'active',
  });
  return { publisher, site, unit };
}

export interface CampaignInput {
  pricingModel?: 'cpm' | 'cpc' | 'cpv';
  bidPaise?: number;
  dailyBudgetPaise?: number;
  totalBudgetPaise?: number;
  walletPaise?: number;
  targeting?: Record<string, unknown>;
  placement?: Record<string, unknown>;
  categorySlug?: string;
  landingUrl?: string;
  pacing?: 'even' | 'asap';
}

export async function createLiveCampaign(input: CampaignInput = {}) {
  const advertiser = await createUser({ role: Role.Advertiser, status: AccountStatus.Active });
  await WalletModel.create({
    advertiserId: advertiser._id,
    paidPaise: input.walletPaise ?? 10_000_00,
  });
  const campaign = await CampaignModel.create({
    advertiserId: advertiser._id,
    name: 'Diwali sale',
    format: 'banner',
    pricingModel: input.pricingModel ?? 'cpm',
    bidPaise: input.bidPaise ?? 2_000,
    dailyBudgetPaise: input.dailyBudgetPaise ?? 1_000_00,
    totalBudgetPaise: input.totalBudgetPaise ?? 10_000_00,
    pacing: input.pacing ?? 'asap',
    status: 'active',
    schedule: { startAt: new Date(Date.now() - 86_400_000) },
    ...(input.targeting ? { targeting: input.targeting } : {}),
    ...(input.placement ? { placement: input.placement } : {}),
  });
  const landingUrl = input.landingUrl ?? 'https://shop.example/diwali?utm_source=adspherio';
  const ad = await AdModel.create({
    campaignId: campaign._id,
    advertiserId: advertiser._id,
    name: 'Banner 300x250',
    format: 'banner',
    status: 'approved',
    landingUrl,
    landingDomain: new URL(landingUrl).hostname,
    categorySlug: input.categorySlug ?? 'shopping',
    altText: 'Diwali sale',
    banners: [
      {
        sizeKey: '300x250',
        size: { width: 300, height: 250 },
        file: {
          bucket: 'public',
          key: `ads/${randomUUID()}.png`,
          url: 'https://cdn.example/banner.png',
          mime: 'image/png',
          bytes: 1_000,
        },
      },
    ],
  });
  return { advertiser, campaign, ad };
}
