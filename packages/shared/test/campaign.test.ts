import { describe, expect, it } from 'vitest';

import {
  DAY_PART_PRESETS,
  addUtmTags,
  adRequestSchema,
  campaignBasicsSchema,
  campaignBudgetSchema,
  campaignPlacementSchema,
  campaignTargetingSchema,
  dayPartsFromGrid,
  describeDayParts,
  emptyGrid,
  floorBidPaise,
  gridFromDayParts,
  gridFromPreset,
  gridIsEmpty,
  isInDayParts,
  landingDomainOf,
  suggestedBidPaise,
} from '../src';

/** An instant given as IST wall-clock time. */
const ist = (text: string) => new Date(`${text}+05:30`);

describe('days and hours (TGT-03)', () => {
  const weekdayOffice = [{ days: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 18 * 60 }];

  it('checks IST time, not UTC', () => {
    // 2026-12-07 is a Monday.
    expect(isInDayParts(weekdayOffice, ist('2026-12-07T09:00:00'))).toBe(true);
    expect(isInDayParts(weekdayOffice, ist('2026-12-07T17:59:59'))).toBe(true);
    expect(isInDayParts(weekdayOffice, ist('2026-12-07T18:00:00'))).toBe(false);
    expect(isInDayParts(weekdayOffice, ist('2026-12-06T10:00:00'))).toBe(false); // Sunday
    // 00:30 IST Monday is still Sunday 19:00 UTC.
    const lateNight = [{ days: [1], startMinute: 0, endMinute: 60 }];
    expect(isInDayParts(lateNight, ist('2026-12-07T00:30:00'))).toBe(true);
    expect(isInDayParts([], ist('2026-12-07T03:00:00'))).toBe(true);
  });

  it('round-trips the 7 × 24 grid and merges days with the same hours', () => {
    expect(dayPartsFromGrid(emptyGrid(true))).toEqual([]);
    expect(gridIsEmpty(emptyGrid(false))).toBe(true);
    const evening = gridFromPreset(DAY_PART_PRESETS.find((preset) => preset.key === 'evening')!);
    const parts = dayPartsFromGrid(evening);
    expect(parts).toEqual([{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 1_080, endMinute: 1_320 }]);
    expect(gridFromDayParts(parts)).toEqual(evening);
    expect(describeDayParts(parts)).toBe('Every day 6 PM–10 PM');
    expect(describeDayParts(weekdayOffice)).toBe('Mon–Fri 9 AM–6 PM');
    expect(describeDayParts([])).toBe('Always');

    const split = emptyGrid(false);
    split[6]![10] = true;
    split[6]![11] = true;
    split[6]![20] = true;
    expect(dayPartsFromGrid(split)).toEqual([
      { days: [6], startMinute: 600, endMinute: 720 },
      { days: [6], startMinute: 1_200, endMinute: 1_260 },
    ]);
  });
});

describe('UTM tags (CRE-01)', () => {
  it('adds missing tags and keeps the advertiser’s own', () => {
    expect(addUtmTags('https://shop.example/sale', { medium: 'banner', campaign: 'c1' })).toBe(
      'https://shop.example/sale?utm_source=adspherio&utm_medium=banner&utm_campaign=c1',
    );
    expect(
      addUtmTags('https://shop.example/?utm_source=diwali&x=1', {
        medium: 'video',
        campaign: 'c1',
      }),
    ).toBe('https://shop.example/?utm_source=diwali&x=1&utm_medium=video&utm_campaign=c1');
    expect(landingDomainOf('https://WWW.Shop.Example/path')).toBe('shop.example');
  });
});

describe('campaign schemas (CMP-02)', () => {
  it('allows only the pricing models of each format', () => {
    const base = { name: 'Sale', bidPaise: 2_000 };
    expect(
      campaignBasicsSchema.safeParse({ ...base, format: 'banner', pricingModel: 'cpc' }).success,
    ).toBe(true);
    expect(
      campaignBasicsSchema.safeParse({ ...base, format: 'banner', pricingModel: 'cpv' }).success,
    ).toBe(false);
    expect(
      campaignBasicsSchema.safeParse({ ...base, format: 'video', pricingModel: 'cpc' }).success,
    ).toBe(false);
    // Native ads (plan 14 N1): CPM or CPC.
    for (const pricingModel of ['cpm', 'cpc'])
      expect(
        campaignBasicsSchema.safeParse({ ...base, format: 'native', pricingModel }).success,
      ).toBe(true);
    expect(
      campaignBasicsSchema.safeParse({ ...base, format: 'native', pricingModel: 'cpv' }).success,
    ).toBe(false);
  });

  it('checks budgets, dates and placement', () => {
    const budget = {
      totalBudgetPaise: 1_00_000,
      dailyBudgetPaise: 20_000,
      pacing: 'even',
      startAt: '2026-12-10T00:00:00+05:30',
      endAt: null,
    };
    expect(campaignBudgetSchema.safeParse(budget).success).toBe(true);
    expect(campaignBudgetSchema.safeParse({ ...budget, dailyBudgetPaise: 2_00_000 }).success).toBe(
      false,
    );
    expect(
      campaignBudgetSchema.safeParse({ ...budget, endAt: '2026-12-09T00:00:00+05:30' }).success,
    ).toBe(false);
    expect(
      campaignPlacementSchema.safeParse({ type: 'categories', categorySlugs: [] }).success,
    ).toBe(false);
    expect(
      campaignPlacementSchema.safeParse({
        type: 'categories',
        categorySlugs: ['sports'],
        excludedCategorySlugs: ['sports'],
      }).success,
    ).toBe(false);
    expect(campaignPlacementSchema.parse({ type: 'all' })).toEqual({
      type: 'all',
      categorySlugs: [],
      siteIds: [],
      excludedCategorySlugs: [],
    });
  });

  it('checks location rules and refuses the same place twice', () => {
    const ok = campaignTargetingSchema.safeParse({
      geoInclude: [
        { level: 'country', code: 'IN', label: 'India' },
        {
          level: 'radius',
          center: { lat: 19.07, lng: 72.88 },
          radiusKm: 25,
          label: 'Mumbai + 25 km',
        },
      ],
      geoExclude: [{ level: 'state', code: 'IN-JK', label: 'Jammu and Kashmir' }],
      frequencyCap: { count: 5, periodHours: 168 },
    });
    expect(ok.success).toBe(true);
    expect(
      campaignTargetingSchema.safeParse({
        geoInclude: [{ level: 'city', code: 'gn-1', label: 'A' }],
        geoExclude: [{ level: 'city', code: 'gn-1', label: 'A' }],
      }).success,
    ).toBe(false);
    expect(
      campaignTargetingSchema.safeParse({
        geoInclude: [
          { level: 'radius', center: { lat: 19, lng: 72 }, radiusKm: 51, label: 'Too far' },
        ],
      }).success,
    ).toBe(false);
    expect(
      campaignTargetingSchema.safeParse({ frequencyCap: { count: 3, periodHours: 12 } }).success,
    ).toBe(false);
  });

  it('floors and suggested bids follow the settings', () => {
    const floors = {
      floorBannerCpmPaise: 1_500,
      floorBannerCpcPaise: 200,
      floorVideoCpmPaise: 4_000,
      floorCpvPaise: 50,
      floorNativeCpmPaise: 2_000,
      floorNativeCpcPaise: 250,
    };
    expect(floorBidPaise('banner', 'cpm', floors)).toBe(1_500);
    expect(floorBidPaise('banner', 'cpc', floors)).toBe(200);
    expect(floorBidPaise('video', 'cpm', floors)).toBe(4_000);
    expect(floorBidPaise('video', 'cpv', floors)).toBe(50);
    // Native ads (plan 14 N5) have floors of their own.
    expect(floorBidPaise('native', 'cpm', floors)).toBe(2_000);
    expect(floorBidPaise('native', 'cpc', floors)).toBe(250);
    expect(suggestedBidPaise(1_500)).toBe(2_300);
    expect(suggestedBidPaise(50)).toBe(75);
  });
});

describe('ad request schema (CRE-01, CRE-02, REV-02)', () => {
  const banner = {
    format: 'banner',
    name: 'Sale',
    landingUrl: 'https://shop.example',
    categorySlug: 'fashion',
    altText: 'Sale',
    policyAccepted: true,
    banners: [{ size: '300x250', fileKey: 'creatives/images/2026/12/a.png' }],
  };

  it('needs the policy, https and one image per size', () => {
    expect(adRequestSchema.safeParse(banner).success).toBe(true);
    expect(adRequestSchema.safeParse({ ...banner, policyAccepted: false }).success).toBe(false);
    expect(
      adRequestSchema.safeParse({ ...banner, landingUrl: 'http://shop.example' }).success,
    ).toBe(false);
    expect(
      adRequestSchema.safeParse({ ...banner, banners: [banner.banners[0], banner.banners[0]] })
        .success,
    ).toBe(false);
    expect(
      adRequestSchema.safeParse({ ...banner, banners: [{ size: '301x250', fileKey: 'x.png' }] })
        .success,
    ).toBe(false);
    expect(adRequestSchema.parse(banner)).toMatchObject({ addUtm: true });
  });
});
