import { describe, expect, it } from 'vitest';

import {
  AD_SIZES,
  CATEGORY_SEED,
  DEFAULT_SETTINGS,
  INDIAN_STATES,
  MIME_EXTENSIONS,
  UPLOAD_PURPOSES,
  getAdSize,
  isValidGstStateCode,
  matchesAspectRatio,
  stateByCode,
  stateByGstCode,
} from '../src/constants';

describe('constants', () => {
  it('ad sizes are unique and found by key', () => {
    expect(new Set(AD_SIZES.map((s) => s.key)).size).toBe(AD_SIZES.length);
    expect(AD_SIZES).toHaveLength(14);
    expect(AD_SIZES.filter((size) => (size as { appOnly?: boolean }).appOnly)).toHaveLength(4);
    for (const size of AD_SIZES) expect(size.key).toBe(`${size.width}x${size.height}`);
    expect(getAdSize('300x250')?.name).toBe('Medium Rectangle');
    expect(getAdSize('1x1')).toBeUndefined();
  });

  it('category slugs are unique and the sensitive list is right', () => {
    expect(new Set(CATEGORY_SEED.map((c) => c.slug)).size).toBe(CATEGORY_SEED.length);
    expect(CATEGORY_SEED.filter((c) => c.sensitive).map((c) => c.slug)).toEqual([
      'alcohol',
      'gambling',
      'dating',
      'political',
      'crypto',
      'health-medicine',
    ]);
  });

  it('indian states: 36 entries, unique two-digit GST codes within 01–38', () => {
    expect(INDIAN_STATES).toHaveLength(36);
    expect(INDIAN_STATES.filter((s) => s.type === 'state')).toHaveLength(28);
    const codes = INDIAN_STATES.map((s) => s.gstCode);
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(INDIAN_STATES.map((s) => s.code)).size).toBe(INDIAN_STATES.length);
    for (const code of codes) {
      expect(code).toMatch(/^\d{2}$/);
      expect(Number(code)).toBeGreaterThanOrEqual(1);
      expect(Number(code)).toBeLessThanOrEqual(38);
    }
    expect(codes).not.toContain('25');
    expect(codes).not.toContain('28');
    expect(stateByGstCode('38')?.name).toBe('Ladakh');
    expect(stateByGstCode('26')?.name).toBe('Dadra and Nagar Haveli and Daman and Diu');
    expect(stateByGstCode('37')?.name).toBe('Andhra Pradesh');
    expect(stateByGstCode('36')?.name).toBe('Telangana');
    expect(stateByCode('mh')?.gstCode).toBe('27');
    expect(isValidGstStateCode('99')).toBe(false);
  });

  it('default settings are non-negative safe integers', () => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      expect(Number.isSafeInteger(value), key).toBe(true);
      expect(value, key).toBeGreaterThanOrEqual(0);
    }
  });

  it('upload purposes are valid and every MIME type has an extension', () => {
    for (const rule of Object.values(UPLOAD_PURPOSES)) {
      expect(['public', 'private']).toContain(rule.bucket);
      expect(rule.allowedMimeTypes.length).toBeGreaterThan(0);
      expect(rule.maxBytes).toBeGreaterThan(0);
      for (const mime of rule.allowedMimeTypes) expect(MIME_EXTENSIONS[mime]).toBeDefined();
    }
    expect(UPLOAD_PURPOSES.kyc_document.bucket).toBe('private');
  });

  it('matches aspect ratios with tolerance', () => {
    expect(matchesAspectRatio(1920, 1080)).toBe('16:9');
    expect(matchesAspectRatio(1080, 1920)).toBe('9:16');
    expect(matchesAspectRatio(1080, 1080)).toBe('1:1');
    expect(matchesAspectRatio(854, 480)).toBe('16:9'); // rounded encoder size
    expect(matchesAspectRatio(1440, 1080)).toBeUndefined(); // 4:3
    expect(matchesAspectRatio(0, 1080)).toBeUndefined();
  });
});
