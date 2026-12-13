import { describe, expect, it } from 'vitest';

import {
  WEB_AD_SIZES,
  adUnitRequestSchema,
  categoryForStoreGenre,
  compareSdkVersions,
  createAppRequestSchema,
  isChildrenGenre,
  parseStoreUrl,
  sdkSigningString,
  sdkVersionWarning,
  testUnitKind,
  unitTypeOf,
} from '../src';

describe('store links (plan 15 P6)', () => {
  it('reads Play and App Store links, package names and numeric ids', () => {
    expect(
      parseStoreUrl('https://play.google.com/store/apps/details?id=com.example.cricket&hl=en'),
    ).toEqual({ platform: 'android', storeId: 'com.example.cricket' });
    expect(parseStoreUrl('play.google.com/store/apps/details?id=in.example.app')).toEqual({
      platform: 'android',
      storeId: 'in.example.app',
    });
    expect(parseStoreUrl('https://apps.apple.com/in/app/cricket-live/id1234567890')).toEqual({
      platform: 'ios',
      storeId: '1234567890',
    });
    expect(parseStoreUrl('https://apps.apple.com/app/id987654321?platform=iphone')).toEqual({
      platform: 'ios',
      storeId: '987654321',
    });
    expect(parseStoreUrl(' com.example.app ')).toEqual({
      platform: 'android',
      storeId: 'com.example.app',
    });
    expect(parseStoreUrl('1234567890')).toEqual({ platform: 'ios', storeId: '1234567890' });
    expect(parseStoreUrl('id1234567890')).toEqual({ platform: 'ios', storeId: '1234567890' });
  });

  it('refuses anything else', () => {
    for (const value of [
      '',
      'example.com',
      'https://example.com/app?id=com.example.app',
      'https://play.google.com/store/apps/details?id=bad id',
      'https://apps.apple.com/in/app/cricket-live',
      '12345',
      'javascript:alert(1)',
    ])
      expect(parseStoreUrl(value), value).toBeNull();
  });
});

describe('genres and children (plan 15 P8, P12)', () => {
  it('suggests categories and spots children genres', () => {
    expect(categoryForStoreGenre('GAME_PUZZLE')).toBe('games');
    expect(categoryForStoreGenre('NEWS_AND_MAGAZINES')).toBe('news');
    expect(categoryForStoreGenre('Health & Fitness')).toBe('health-medicine');
    expect(categoryForStoreGenre('Something new')).toBeNull();
    expect(isChildrenGenre('FAMILY_PRETEND')).toBe(true);
    expect(isChildrenGenre('Kids')).toBe(true);
    expect(isChildrenGenre('Education')).toBe(false);
  });

  it('refuses apps made for children and the kids category', () => {
    const base = { store: 'com.example.app', primaryCategory: 'games', language: 'en' };
    expect(createAppRequestSchema.safeParse({ ...base, forChildren: false }).success).toBe(true);
    expect(createAppRequestSchema.safeParse({ ...base, forChildren: true }).success).toBe(false);
    expect(
      createAppRequestSchema.safeParse({
        ...base,
        primaryCategory: 'kids-family',
        forChildren: false,
      }).success,
    ).toBe(false);
  });
});

describe('app units and the SDK (plan 15 U3, U7, R4, R11, R20)', () => {
  it('keeps the app-only sizes out of website sizes', () => {
    expect(WEB_AD_SIZES.some((size) => size.key === '320x480')).toBe(false);
    expect(WEB_AD_SIZES).toHaveLength(10);
  });

  it('accepts interstitial banner units without sizes and refuses native interstitials', () => {
    const base = { name: 'Level end', placement: 'other' };
    expect(
      adUnitRequestSchema.safeParse({ ...base, format: 'banner', interstitial: {} }).success,
    ).toBe(true);
    expect(adUnitRequestSchema.safeParse({ ...base, format: 'banner' }).success).toBe(false);
    expect(
      adUnitRequestSchema.safeParse({
        ...base,
        format: 'native',
        native: { layout: 'in_feed' },
        interstitial: {},
      }).success,
    ).toBe(false);
    expect(
      adUnitRequestSchema.safeParse({
        ...base,
        format: 'video',
        interstitial: { minIntervalSeconds: 10 },
      }).success,
    ).toBe(false);
  });

  it('names interstitial units and knows the test ids', () => {
    expect(unitTypeOf('banner', null, { minIntervalSeconds: 60 })).toBe('interstitial');
    expect(unitTypeOf('video', null, { minIntervalSeconds: 60 })).toBe('interstitial');
    expect(unitTypeOf('banner')).toBe('banner');
    expect(testUnitKind('adsp-test-native')).toBe('native');
    expect(testUnitKind('adsp-test-other')).toBeUndefined();
  });

  it('compares SDK versions and builds the signing string', () => {
    expect(compareSdkVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareSdkVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(sdkVersionWarning('android', '0.9.0')).toBe('unsupported');
    expect(sdkVersionWarning('ios', '1.0.0')).toBe('none');
    expect(sdkSigningString(1, 'post', '/ad/v1/app/request', 'ABC')).toBe(
      '1\nPOST\n/ad/v1/app/request\nabc',
    );
  });
});
