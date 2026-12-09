/**
 * Data-centre IP ranges (FRD-02, plan 07 G13). Traffic from cloud servers is not people, so the
 * ad server gives it no ad (when `blockDatacenterIps` is on) and events from it are invalid.
 * `fraud:update-ranges` and a weekly job load the public lists into `blocklists`
 * (type `ip_range`, reason `datacenter:<provider>`); ranges a provider dropped are turned off.
 *
 * Azure publishes its list behind a download page whose file name changes every week, so it is
 * left out; its traffic is still caught by the bot and rate checks.
 */
import { trusted } from 'mongoose';

import { logger } from '@/lib/logger';

import { BlocklistModel } from './blocklist.model';
import { cidrRange } from '../serving/ipRanges';

export interface RangeSource {
  provider: string;
  url: string;
  parse: (body: string) => string[];
}

const json = (body: string) => JSON.parse(body) as Record<string, unknown>;
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
const strings = (values: unknown[]): string[] =>
  values.filter((value): value is string => typeof value === 'string');

export const RANGE_SOURCES: readonly RangeSource[] = [
  {
    provider: 'aws',
    url: 'https://ip-ranges.amazonaws.com/ip-ranges.json',
    parse: (body) => {
      const data = json(body);
      return strings([
        ...list(data.prefixes).map((row) => row.ip_prefix),
        ...list(data.ipv6_prefixes).map((row) => row.ipv6_prefix),
      ]);
    },
  },
  {
    provider: 'google_cloud',
    url: 'https://www.gstatic.com/ipranges/cloud.json',
    parse: (body) =>
      strings(list(json(body).prefixes).flatMap((row) => [row.ipv4Prefix, row.ipv6Prefix])),
  },
  {
    provider: 'oracle',
    url: 'https://docs.oracle.com/en-us/iaas/tools/public_ip_ranges.json',
    parse: (body) =>
      strings(
        list(json(body).regions).flatMap((region) => list(region.cidrs).map((row) => row.cidr)),
      ),
  },
  {
    provider: 'digitalocean',
    url: 'https://digitalocean.com/geo/google.csv',
    parse: (body) =>
      body
        .split(/\r?\n/)
        .map((line) => line.split(',')[0]?.trim() ?? '')
        .filter(Boolean),
  },
];

/** Valid CIDRs only, without repeats. */
export function cleanRanges(values: readonly string[]): string[] {
  return [
    ...new Set(values.map((value) => value.trim()).filter((value) => cidrRange(value) !== null)),
  ];
}

export interface UpdateResult {
  provider: string;
  ranges: number;
  turnedOff: number;
  error?: string;
}

/** Stores one provider's ranges and turns off the ones it no longer lists. */
export async function saveProviderRanges(
  provider: string,
  ranges: readonly string[],
): Promise<UpdateResult> {
  const reason = `datacenter:${provider}`;
  const values = cleanRanges(ranges);
  if (values.length === 0) return { provider, ranges: 0, turnedOff: 0, error: 'empty list' };
  const CHUNK = 1_000;
  for (let index = 0; index < values.length; index += CHUNK) {
    await BlocklistModel.bulkWrite(
      values.slice(index, index + CHUNK).map((value) => ({
        updateOne: {
          filter: { type: 'ip_range', value },
          update: { $set: { reason, active: true } },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }
  const off = await BlocklistModel.updateMany(
    { type: 'ip_range', reason, active: true, value: trusted({ $nin: values }) },
    { $set: { active: false } },
  );
  return { provider, ranges: values.length, turnedOff: off.modifiedCount };
}

/** Downloads every list. One failing provider does not stop the others. */
export async function updateDatacenterRanges(
  fetchImpl: typeof fetch = fetch,
  sources: readonly RangeSource[] = RANGE_SOURCES,
): Promise<UpdateResult[]> {
  const results: UpdateResult[] = [];
  for (const source of sources) {
    try {
      const res = await fetchImpl(source.url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status.toString()}`);
      results.push(await saveProviderRanges(source.provider, source.parse(await res.text())));
    } catch (error) {
      logger.warn({ err: error, provider: source.provider }, 'data-centre ranges not updated');
      results.push({
        provider: source.provider,
        ranges: 0,
        turnedOff: 0,
        error: error instanceof Error ? error.message : 'failed',
      });
    }
  }
  logger.info({ results }, 'data-centre ranges updated');
  return results;
}
