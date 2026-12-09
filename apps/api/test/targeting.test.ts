/**
 * Targeting checks used by the ad server (TGT-01, TGT-02, TGT-04, REV-03; plan 06 A10, A16, A18).
 */
import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, it } from 'vitest';

import { env } from '@/config/env';
import { closeRedis, getRedis } from '@/lib/redis';
import {
  brandSafetyCheck,
  domainBlocked,
  type SafetyCampaign,
  type SafetySite,
} from '@/modules/targeting/brandSafety';
import { matchesDevice, parseDevice } from '@/modules/targeting/device';
import { capAllows, personKey, recordCapImpression } from '@/modules/targeting/frequencyCap';
import { matchesLanguages, parseLanguages } from '@/modules/targeting/language';

import { isReachable, warnSkipped } from './helpers/services';

const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);
afterAll(async () => {
  if (redisUp) await closeRedis();
});

const UA = {
  androidPhone:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidReduced:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  smartTv:
    'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/6.0 TV Safari/538.1',
};

describe('device and OS (TGT-01)', () => {
  it('reads real user agents', () => {
    expect(parseDevice(UA.androidPhone)).toEqual({ device: 'mobile', os: 'android' });
    expect(parseDevice(UA.androidReduced)).toEqual({ device: 'mobile', os: 'android' });
    expect(parseDevice(UA.androidTablet)).toEqual({ device: 'tablet', os: 'android' });
    expect(parseDevice(UA.iphone)).toEqual({ device: 'mobile', os: 'ios' });
    expect(parseDevice(UA.ipad)).toEqual({ device: 'tablet', os: 'ios' });
    expect(parseDevice(UA.windows)).toEqual({ device: 'desktop', os: 'windows' });
    expect(parseDevice(UA.mac)).toEqual({ device: 'desktop', os: 'macos' });
    expect(parseDevice(UA.linux)).toEqual({ device: 'desktop', os: 'other' });
    expect(parseDevice(UA.smartTv).device).toBe('other');
    expect(parseDevice('')).toEqual({ device: 'other', os: 'other' });
  });

  it('uses client hints when the user agent says little', () => {
    expect(parseDevice('Mozilla/5.0', { mobile: '?1', platform: '"Android"' })).toEqual({
      device: 'mobile',
      os: 'android',
    });
    expect(parseDevice('Mozilla/5.0', { platform: '"Windows"' })).toEqual({
      device: 'desktop',
      os: 'windows',
    });
  });

  it('empty choices match everyone', () => {
    const phone = { device: 'mobile', os: 'android' } as const;
    expect(matchesDevice({ devices: [], os: [] }, phone)).toBe(true);
    expect(matchesDevice({ devices: ['mobile'], os: ['ios'] }, phone)).toBe(false);
    expect(matchesDevice({ devices: ['mobile', 'tablet'], os: [] }, phone)).toBe(true);
  });
});

describe('language (TGT-02)', () => {
  it('orders by preference and keeps only targetable languages', () => {
    expect(parseLanguages('hi-IN', 'en-IN,en;q=0.9,hi;q=0.8')).toEqual(['hi', 'en']);
    expect(parseLanguages(undefined, 'fr-FR,fr;q=0.9,ta;q=0.5,en;q=0.4')).toEqual(['ta', 'en']);
    expect(parseLanguages(['mr', 'en-US'], undefined)).toEqual(['mr', 'en']);
    expect(parseLanguages(undefined, 'de;q=0,xx')).toEqual([]);
    expect(matchesLanguages([], [])).toBe(true);
    expect(matchesLanguages(['hi'], ['en'])).toBe(false);
    expect(matchesLanguages(['hi', 'mr'], ['mr', 'en'])).toBe(true);
  });
});

describe.skipIf(!redisUp)('frequency cap (TGT-04)', () => {
  it('counts impressions per person and expires after the period', async () => {
    const campaign = `test-${randomUUID()}`;
    const person = personKey('abcdefgh1234', '1.2.3.4', 'ua');
    expect(person).toBe(personKey('abcdefgh1234', '9.9.9.9', 'other'));
    expect(personKey(undefined, '1.2.3.4', 'ua')).not.toBe(personKey(undefined, '1.2.3.5', 'ua'));
    expect(personKey('bad id!', '1.2.3.4', 'ua')).toBe(personKey(undefined, '1.2.3.4', 'ua'));

    const cap = { count: 2, periodHours: 24 };
    expect(await capAllows(campaign, person, cap)).toBe(true);
    expect(await recordCapImpression(campaign, person, cap)).toBe(1);
    expect(await capAllows(campaign, person, cap)).toBe(true);
    expect(await recordCapImpression(campaign, person, cap)).toBe(2);
    expect(await capAllows(campaign, person, cap)).toBe(false);
    expect(await capAllows(campaign, person, null)).toBe(true);
    const ttl = await getRedis().ttl(`fc:${campaign}:${person}`);
    expect(ttl).toBeGreaterThan(24 * 3600 - 10);
    expect(ttl).toBeLessThanOrEqual(24 * 3600);
    await getRedis().del(`fc:${campaign}:${person}`);
  });
});

describe('placement and brand safety (REV-03)', () => {
  const sensitive = new Set(['alcohol', 'gambling', 'dating']);
  const site: SafetySite = {
    id: 'site1',
    primaryCategory: 'sports',
    secondaryCategory: 'news',
    categoryRules: { blocked: ['finance'], allowedSensitive: ['alcohol'] },
    blockedAdvertiserDomains: ['rival.example'],
  };
  const campaign = (placement: Partial<SafetyCampaign['placement']> = {}): SafetyCampaign => ({
    placement: {
      type: 'all',
      categorySlugs: [],
      siteIds: [],
      excludedCategorySlugs: [],
      ...placement,
    },
  });
  const ad = (categorySlug: string, landingDomain = 'shop.example') => ({
    categorySlug,
    landingDomain,
  });

  it.each([
    ['all sites, normal ad', campaign(), ad('fashion'), { allowed: true }],
    [
      'chosen category matches',
      campaign({ type: 'categories', categorySlugs: ['news'] }),
      ad('fashion'),
      { allowed: true },
    ],
    [
      'chosen category does not',
      campaign({ type: 'categories', categorySlugs: ['travel'] }),
      ad('fashion'),
      { allowed: false, reason: 'placement' },
    ],
    [
      'chosen site',
      campaign({ type: 'sites', siteIds: ['site1'] }),
      ad('fashion'),
      { allowed: true },
    ],
    [
      'other site',
      campaign({ type: 'sites', siteIds: ['site2'] }),
      ad('fashion'),
      { allowed: false, reason: 'placement' },
    ],
    [
      'advertiser excludes news',
      campaign({ excludedCategorySlugs: ['news'] }),
      ad('fashion'),
      { allowed: false, reason: 'excluded_site_category' },
    ],
    [
      'publisher blocks finance ads',
      campaign(),
      ad('finance'),
      { allowed: false, reason: 'blocked_ad_category' },
    ],
    [
      'sensitive, not allowed',
      campaign(),
      ad('gambling'),
      { allowed: false, reason: 'sensitive_not_allowed' },
    ],
    ['sensitive, allowed by the site', campaign(), ad('alcohol'), { allowed: true }],
    [
      'blocked advertiser subdomain',
      campaign(),
      ad('fashion', 'shop.rival.example'),
      { allowed: false, reason: 'blocked_advertiser_domain' },
    ],
  ])('%s', (_name, campaignRules, adRules, verdict) => {
    expect(brandSafetyCheck(site, campaignRules, adRules, sensitive)).toEqual(verdict);
  });

  it('matches whole domain labels only', () => {
    expect(domainBlocked('rival.example', ['rival.example'])).toBe(true);
    expect(domainBlocked('notrival.example', ['rival.example'])).toBe(false);
  });
});
