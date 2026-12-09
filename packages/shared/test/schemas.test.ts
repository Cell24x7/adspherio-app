import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  advertiserProfileRequestSchema,
  apiErrorSchema,
  apiSuccess,
  buildPageMeta,
  dateRangeSchema,
  domainSchema,
  emailSchema,
  gstinSchema,
  httpsUrlSchema,
  ifscSchema,
  indianMobileSchema,
  isoDateSchema,
  isoDateTimeSchema,
  isValidGstinChecksum,
  objectIdSchema,
  paginated,
  paginationQuerySchema,
  paiseSchema,
  panSchema,
  passwordSchema,
  percentBpsSchema,
  personNameSchema,
  pincodeSchema,
  upiIdSchema,
} from '../src/schemas';

const ok = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

describe('common schemas', () => {
  it('objectId', () => {
    expect(ok(objectIdSchema, '507f1f77bcf86cd799439011')).toBe(true);
    expect(ok(objectIdSchema, '507f1f77bcf86cd79943901')).toBe(false);
    expect(ok(objectIdSchema, 'zzzf1f77bcf86cd799439011')).toBe(false);
  });

  it('email trims and lowercases', () => {
    expect(emailSchema.parse('  Lalit@Example.COM ')).toBe('lalit@example.com');
    expect(ok(emailSchema, 'not-an-email')).toBe(false);
    expect(ok(emailSchema, `${'a'.repeat(250)}@x.com`)).toBe(false);
  });

  it('password', () => {
    expect(passwordSchema.parse(' secret12 ')).toBe(' secret12 ');
    expect(ok(passwordSchema, 'short1')).toBe(false);
    expect(ok(passwordSchema, 'onlyletters')).toBe(false);
    expect(ok(passwordSchema, '12345678')).toBe(false);
    expect(ok(passwordSchema, `a1${'x'.repeat(127)}`)).toBe(false);
  });

  it('personName', () => {
    expect(personNameSchema.parse('  Lalit  ')).toBe('Lalit');
    expect(ok(personNameSchema, 'A')).toBe(false);
  });

  it.each([
    ['9876543210'],
    ['+91 98765 43210'],
    ['+91-98765-43210'],
    ['09876543210'],
    ['919876543210'],
  ])('indianMobile accepts %s', (input) => {
    expect(indianMobileSchema.parse(input)).toBe('+919876543210');
  });

  it.each([['5876543210'], ['987654321'], ['98765432101'], ['+1 9876543210'], ['abc']])(
    'indianMobile rejects %s',
    (input) => {
      expect(ok(indianMobileSchema, input)).toBe(false);
    },
  );

  it('pincode', () => {
    expect(ok(pincodeSchema, '400001')).toBe(true);
    expect(ok(pincodeSchema, '040001')).toBe(false);
    expect(ok(pincodeSchema, '40001')).toBe(false);
  });

  it('gstin checksum', () => {
    expect(isValidGstinChecksum('27AAPFU0939F1ZV')).toBe(true);
    expect(isValidGstinChecksum('27AAPFU0939F1ZW')).toBe(false);
    expect(isValidGstinChecksum('27AAPFU0939F1Z')).toBe(false);
    expect(isValidGstinChecksum('27AAPFU0939F1Z$')).toBe(false);
    expect(isValidGstinChecksum('2#AAPFU0939F1ZV')).toBe(false);
  });

  it('gstin schema', () => {
    expect(gstinSchema.parse(' 27aapfu0939f1zv ')).toBe('27AAPFU0939F1ZV');
    // one character changed → checksum fails
    expect(ok(gstinSchema, '27AAPFU0939F1ZX')).toBe(false);
    // state code 99 is not a state
    expect(ok(gstinSchema, '99AAPFU0939F1ZV')).toBe(false);
    expect(ok(gstinSchema, '27AAPFU0939F1AV')).toBe(false);
  });

  it('pan', () => {
    expect(panSchema.parse(' abcpe1234f ')).toBe('ABCPE1234F');
    expect(ok(panSchema, 'ABCXE1234F')).toBe(false);
    expect(ok(panSchema, 'ABCP1234F')).toBe(false);
  });

  it('ifsc', () => {
    expect(ifscSchema.parse('hdfc0001234')).toBe('HDFC0001234');
    expect(ok(ifscSchema, 'HDFC1001234')).toBe(false);
    expect(ok(ifscSchema, 'HDF00001234')).toBe(false);
  });

  it('upi', () => {
    expect(ok(upiIdSchema, 'lalit.b@okhdfcbank')).toBe(true);
    expect(ok(upiIdSchema, 'lalit@')).toBe(false);
    expect(ok(upiIdSchema, 'lalitokhdfc')).toBe(false);
  });

  it('httpsUrl', () => {
    expect(ok(httpsUrlSchema, 'https://adspherio.com/landing?utm=1')).toBe(true);
    expect(ok(httpsUrlSchema, 'http://adspherio.com')).toBe(false);
    expect(ok(httpsUrlSchema, `https://a.com/${'x'.repeat(2048)}`)).toBe(false);
    expect(ok(httpsUrlSchema, 'javascript:alert(1)')).toBe(false);
  });

  it.each([
    ['https://www.Example.com:8080/path?x=1', 'example.com'],
    ['example.com', 'example.com'],
    ['blog.example.com', 'blog.example.com'],
    ['WWW.News.co.in/', 'news.co.in'],
    ['http://shop.example.com#top', 'shop.example.com'],
    ['example.com.', 'example.com'],
  ])('domain normalises %s', (input, expected) => {
    expect(domainSchema.parse(input)).toBe(expected);
  });

  it.each([
    ['192.168.1.1'],
    ['http://10.0.0.1/x'],
    ['[::1]'],
    ['localhost'],
    ['example'],
    [`${'a'.repeat(64)}.com`],
    ['-bad.com'],
    ['example.123'],
    [''],
  ])('domain rejects %s', (input) => {
    expect(ok(domainSchema, input)).toBe(false);
  });

  it('paise and bps', () => {
    expect(ok(paiseSchema, 100)).toBe(true);
    expect(ok(paiseSchema, 1.5)).toBe(false);
    expect(ok(paiseSchema, -1)).toBe(false);
    expect(ok(percentBpsSchema, 10_000)).toBe(true);
    expect(ok(percentBpsSchema, 10_001)).toBe(false);
  });

  it('dates', () => {
    expect(ok(isoDateSchema, '2026-12-06')).toBe(true);
    expect(ok(isoDateSchema, '06-12-2026')).toBe(false);
    expect(ok(isoDateTimeSchema, '2026-12-06T10:00:00+05:30')).toBe(true);
    expect(ok(isoDateTimeSchema, '2026-12-06T10:00:00Z')).toBe(true);
    expect(ok(isoDateTimeSchema, '2026-12-06 10:00')).toBe(false);
  });

  it('dateRange', () => {
    expect(ok(dateRangeSchema, { from: '2026-01-01', to: '2026-12-31' })).toBe(true);
    expect(ok(dateRangeSchema, { from: '2024-01-01', to: '2024-12-31' })).toBe(true); // 366 days
    expect(ok(dateRangeSchema, { from: '2026-02-01', to: '2026-01-01' })).toBe(false);
    expect(ok(dateRangeSchema, { from: '2024-01-01', to: '2025-01-01' })).toBe(false); // 367 days
  });
});

describe('api envelope', () => {
  it('apiSuccess wraps data', () => {
    const schema = apiSuccess(z.object({ id: z.string() }));
    expect(ok(schema, { success: true, data: { id: 'x' } })).toBe(true);
    expect(ok(schema, { success: false, data: { id: 'x' } })).toBe(false);
  });

  it('apiError shape', () => {
    expect(
      ok(apiErrorSchema, {
        success: false,
        error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r1' },
      }),
    ).toBe(true);
    expect(
      ok(apiErrorSchema, {
        success: false,
        error: { code: 'TEAPOT', message: 'x', requestId: 'r1' },
      }),
    ).toBe(false);
  });
});

describe('pagination', () => {
  it('coerces and defaults', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(
      paginationQuerySchema.parse({ page: '3', limit: '50', sort: '-createdAt', q: ' x ' }),
    ).toEqual({ page: 3, limit: 50, sort: '-createdAt', q: 'x' });
    expect(ok(paginationQuerySchema, { limit: '101' })).toBe(false);
    expect(ok(paginationQuerySchema, { page: '0' })).toBe(false);
    expect(ok(paginationQuerySchema, { sort: 'name;drop' })).toBe(false);
  });

  it('builds meta and list schema', () => {
    expect(buildPageMeta(2, 20, 45)).toEqual({ page: 2, limit: 20, total: 45, totalPages: 3 });
    expect(buildPageMeta(1, 20, 0)).toEqual({ page: 1, limit: 20, total: 0, totalPages: 0 });
    const schema = paginated(z.string());
    expect(ok(schema, { success: true, data: ['a'], meta: buildPageMeta(1, 20, 1) })).toBe(true);
  });
});

describe('advertiser profile: optional fields left blank', () => {
  const base = {
    businessName: 'Meera Sweets',
    contactPerson: 'Meera Iyer',
    phone: '9876543210',
    address: { line1: '12 Residency Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560025' },
    industry: 'food',
  };

  it('treats a blank website and GSTIN as not given', () => {
    const parsed = advertiserProfileRequestSchema.parse({ ...base, website: '', gstin: '  ' });
    expect(parsed.website).toBeUndefined();
    expect(parsed.gstin).toBeUndefined();
    expect(advertiserProfileRequestSchema.safeParse(base).success).toBe(true);
  });

  it('still checks them when filled in', () => {
    const result = advertiserProfileRequestSchema.safeParse({ ...base, website: 'http://x.in' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Must be a valid https URL');
    expect(
      advertiserProfileRequestSchema.safeParse({ ...base, website: 'https://meera.in' }).data
        ?.website,
    ).toBe('https://meera.in');
  });
});
