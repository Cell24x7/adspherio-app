/**
 * The SDK contract drift test (SDK-01, plan 15 C2): the committed `sdks/contract/v1` files must be
 * what the Zod schemas give today, and every vector must pass the schemas. Fix a failure with
 * `pnpm --filter @adspherio/shared sdk:contract` and commit the files.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  roundCoordinate,
  sdkAdRequestSchema,
  sdkAdResponseSchema,
  sdkUserAgent,
  viewableAtMs,
} from '../src/schemas/sdk';
import { CONTRACT_DIR, buildSdkContractFiles } from './sdkContract';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const vector = <T>(name: string) => JSON.parse(read(`${CONTRACT_DIR}/vectors/${name}`)) as T;

describe('SDK contract v1', () => {
  it('the committed files are what the schemas give (run sdk:contract to update)', async () => {
    for (const [path, content] of await buildSdkContractFiles()) {
      expect(existsSync(resolve(root, path)), `${path} is missing`).toBe(true);
      expect(read(path), `${path} drifted`).toBe(content);
    }
  });

  it('openapi.yaml refers to schema files that exist', () => {
    const yaml = read(`${CONTRACT_DIR}/openapi.yaml`);
    const refs = [...yaml.matchAll(/\$ref: '?\.\/([a-z-]+\.schema\.json)/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(4);
    for (const ref of refs) expect(existsSync(resolve(root, CONTRACT_DIR, ref)), ref).toBe(true);
  });

  it('valid requests pass, invalid ones fail', () => {
    const { valid, invalid } = vector<{
      valid: { name: string; body: unknown }[];
      invalid: { name: string; body: unknown }[];
    }>('requests.json');
    for (const item of valid)
      expect(sdkAdRequestSchema.safeParse(item.body).success, item.name).toBe(true);
    for (const item of invalid)
      expect(sdkAdRequestSchema.safeParse(item.body).success, item.name).toBe(false);
  });

  it('every response vector passes the response schema', () => {
    const responses = vector<Record<string, unknown>>('responses.json');
    expect(Object.keys(responses).sort()).toEqual(
      [
        'banner',
        'clockSkew',
        'interstitialImage',
        'interstitialVideo',
        'native2',
        'noFill',
        'video',
      ].sort(),
    );
    for (const [name, body] of Object.entries(responses))
      expect(sdkAdResponseSchema.safeParse(body).success, name).toBe(true);
  });

  it('rounding, user agents and viewability match the shared functions', () => {
    const rounding = vector<{ cases: { in: { lat: number; lng: number }; out: object }[] }>(
      'location-rounding.json',
    );
    for (const item of rounding.cases)
      expect({ lat: roundCoordinate(item.in.lat), lng: roundCoordinate(item.in.lng) }).toEqual(
        item.out,
      );
    for (const item of vector<(Parameters<typeof sdkUserAgent>[0] & { userAgent: string })[]>(
      'user-agent.json',
    ))
      expect(sdkUserAgent(item)).toBe(item.userAgent);
    const view = vector<{
      cases: {
        samples: Parameters<typeof viewableAtMs>[0];
        requiredMs: number;
        minPercent: number;
        viewableAtMs: number | null;
      }[];
    }>('viewability.json');
    expect(view.cases.some((item) => item.viewableAtMs === null)).toBe(true);
    for (const item of view.cases)
      expect(viewableAtMs(item.samples, item.requiredMs, item.minPercent)).toBe(item.viewableAtMs);
  });
});
