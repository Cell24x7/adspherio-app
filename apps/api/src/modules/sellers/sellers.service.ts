/**
 * sellers.json (plan 08, website plan C4): buyers read https://adspherio.com/sellers.json to
 * check the seller ids in publishers' ads.txt lines. The website's Pages Function serves this
 * document from GET /api/v1/public/sellers.json. IAB sellers.json 1.0.
 */
import { AccountStatus, PublisherType, Role, SiteStatus, stateByCode } from '@adspherio/shared';
import { trusted, type Types } from 'mongoose';

import { env } from '@/config/env';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { getSettings } from '@/modules/settings/settings.service';
import { SiteModel } from '@/modules/sites/site.model';
import { UserModel } from '@/modules/users/user.model';

export interface SellerEntry {
  seller_id: string;
  seller_type: 'PUBLISHER';
  name?: string;
  domain: string;
  is_confidential?: 1;
}

export interface SellersDocument {
  version: '1.0';
  contact_email: string;
  contact_address?: string;
  sellers: SellerEntry[];
}

export const SELLERS_CACHE_SECONDS = 600;

let cache: { at: number; document: SellersDocument } | undefined;

/** Forgets the cached document (tests, and after big changes). */
export function clearSellersCache(): void {
  cache = undefined;
}

async function contactAddress(): Promise<string | undefined> {
  const company = await getSettings('company');
  const address = company.address;
  if (!address) return undefined;
  const state = stateByCode(address.stateCode)?.name ?? address.stateCode;
  return [
    company.legalName,
    address.line1,
    address.line2,
    address.city,
    `${state} ${address.pincode}`,
  ]
    .filter((part): part is string => Boolean(part))
    .join(', ');
}

/** Builds the document from the database (no cache). */
export async function buildSellersDocument(): Promise<SellersDocument> {
  // The first approved site or app of each publisher, by approval time, is their main domain.
  // For apps it is the developer domain from the store (plan 15 P14), where app-ads.txt is.
  const sites = await SiteModel.find({ status: SiteStatus.Approved })
    .sort({ approvedAt: 1, _id: 1 })
    .select('publisherId domain')
    .lean<{ publisherId: Types.ObjectId; domain?: string | null }[]>();
  const domainOf = new Map<string, string>();
  for (const site of sites) {
    const key = site.publisherId.toString();
    if (site.domain && !domainOf.has(key)) domainOf.set(key, site.domain);
  }

  const ids = [...domainOf.keys()];
  const activeUsers = ids.length
    ? await UserModel.find({
        _id: trusted({ $in: ids }),
        role: Role.Publisher,
        status: AccountStatus.Active,
      })
        .select('_id')
        .lean()
    : [];
  const profiles = activeUsers.length
    ? await PublisherProfileModel.find({
        userId: trusted({ $in: activeUsers.map((user) => user._id) }),
        sellerId: trusted({ $exists: true }),
      })
        .select('userId sellerId publisherType displayName')
        .lean()
    : [];

  const sellers: SellerEntry[] = profiles
    .flatMap((profile): SellerEntry[] => {
      const domain = domainOf.get(profile.userId.toString());
      if (!profile.sellerId || !domain) return [];
      // Individuals are people: their name is kept out of the public file.
      return profile.publisherType === PublisherType.Business
        ? [
            {
              seller_id: profile.sellerId,
              seller_type: 'PUBLISHER',
              name: profile.displayName,
              domain,
            },
          ]
        : [{ seller_id: profile.sellerId, seller_type: 'PUBLISHER', domain, is_confidential: 1 }];
    })
    .sort((a, b) => (a.seller_id < b.seller_id ? -1 : a.seller_id > b.seller_id ? 1 : 0));

  const address = await contactAddress();
  return {
    version: '1.0',
    contact_email: env.SUPPORT_EMAIL,
    ...(address ? { contact_address: address } : {}),
    sellers,
  };
}

/** The document, kept in memory for 10 minutes. */
export async function getSellersDocument(now = Date.now()): Promise<SellersDocument> {
  if (cache && now - cache.at < SELLERS_CACHE_SECONDS * 1_000) return cache.document;
  const document = await buildSellersDocument();
  cache = { at: now, document };
  return document;
}
