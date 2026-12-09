import { describe, expect, it } from 'vitest';

import * as enums from '../src/enums';
import { ERROR_HTTP_STATUS, ErrorCode, isPricingModelAllowed } from '../src/enums';

const storedEnums = Object.entries(enums).filter(
  ([name, value]) =>
    typeof value === 'object' &&
    value !== null &&
    !name.endsWith('Schema') &&
    name !== 'ERROR_HTTP_STATUS' &&
    name !== 'PRICING_MODELS_BY_FORMAT' &&
    name !== 'ErrorCode',
);

describe('enums', () => {
  it('has stored enums to check', () => {
    expect(storedEnums.length).toBeGreaterThanOrEqual(20);
  });

  it.each(storedEnums)('%s values are unique lowercase snake_case', (_name, value) => {
    const values = Object.values(value as Record<string, string>);
    expect(new Set(values).size).toBe(values.length);
    for (const v of values) expect(v).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('error codes are unique UPPER_CASE and all have an HTTP status', () => {
    const codes = Object.values(ErrorCode);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z][A-Z_]*$/);
      expect(ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...codes].sort());
  });

  it('allows the right pricing models per format', () => {
    expect(isPricingModelAllowed('banner', 'cpm')).toBe(true);
    expect(isPricingModelAllowed('banner', 'cpc')).toBe(true);
    expect(isPricingModelAllowed('banner', 'cpv')).toBe(false);
    expect(isPricingModelAllowed('video', 'cpm')).toBe(true);
    expect(isPricingModelAllowed('video', 'cpv')).toBe(true);
    expect(isPricingModelAllowed('video', 'cpc')).toBe(false);
  });

  it('exposes zod schemas for enums', () => {
    expect(enums.RoleSchema.parse('admin')).toBe('admin');
    expect(() => enums.RoleSchema.parse('root')).toThrow();
  });
});
