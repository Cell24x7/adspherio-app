/**
 * The live Meta and Google adapters (plan 17 S3, Batch 2), wired to the environment: Graph
 * Marketing API and Google Ads REST API over `fetch`, versions pinned in config
 * (`META_API_VERSION`, `GOOGLE_ADS_API_VERSION`), outbound calls only to the hosts in `http.ts`
 * (S13). Without the credentials a channel needs, every call fails with `not_configured`, so
 * `SOCIAL_PROVIDER_MODE=live` can never reach a half-configured adapter.
 */
import { SocialChannel } from '@adspherio/shared';

import { env } from '@/config/env';
import { getObjectBuffer } from '@/lib/storage';

import { createGoogleAdsProvider, type GoogleConfig } from './google';
import type { LiveDeps } from './http';
import { createMetaAdsProvider, type MetaConfig } from './meta';
import { ChannelError, type ChannelProvider } from './types';

export { SOCIAL_API_HOSTS, isAllowedChannelUrl } from './http';

/** Pinned API versions (verified against the channels' version calendars on 2026-12-15). */
export const META_GRAPH_VERSION = env.META_API_VERSION;
export const GOOGLE_ADS_API_VERSION = env.GOOGLE_ADS_API_VERSION;

export type { LiveDeps } from './http';

/** Reads a creative from our own public bucket; any other URL is refused (no SSRF). */
export async function loadOwnMedia(url: string): Promise<Buffer> {
  const prefix = `${env.PUBLIC_ASSETS_URL}/`;
  if (!url.startsWith(prefix)) throw new ChannelError('invalid', 'creative is not in our storage');
  const key = decodeURIComponent(url.slice(prefix.length).split(/[?#]/)[0] ?? '');
  if (!key || key.includes('..')) throw new ChannelError('invalid', 'bad creative key');
  try {
    return await getObjectBuffer('public', key);
  } catch {
    throw new ChannelError('unavailable', 'creative could not be read from storage');
  }
}

const defaultDeps = (): LiveDeps => ({
  fetch: (url, init) => fetch(url, init),
  loadMedia: loadOwnMedia,
});

function notConfigured(channel: SocialChannel, missing: string[]): ChannelProvider {
  const error = () =>
    new ChannelError(
      'not_configured',
      `The live ${channel === SocialChannel.Meta ? 'Meta' : 'Google'} adapter needs ${missing.join(', ')}`,
    );
  const fail = () => Promise.reject(error());
  return {
    channel,
    mode: 'live',
    refreshWindowMs: channel === SocialChannel.Meta ? 10 * 86_400_000 : 15 * 60_000,
    authorizeUrl: () => {
      throw error();
    },
    exchangeCode: fail,
    refreshToken: fail,
    createChildAccount: fail,
    findChildAccount: fail,
    uploadCreative: fail,
    createCampaign: fail,
    findCampaign: fail,
    updateCampaign: fail,
    setStatus: fail,
    stopCampaign: fail,
    readCampaigns: fail,
    readInsights: fail,
    readAccountSpend: fail,
  };
}

/** The Meta config from the environment, or the names of what is missing. */
export function metaConfigFromEnv(): MetaConfig | string[] {
  const missing = (
    [
      ['META_APP_ID', env.META_APP_ID],
      ['META_APP_SECRET', env.META_APP_SECRET],
      ['META_BUSINESS_ID', env.META_BUSINESS_ID],
      ['META_PAGE_ID', env.META_PAGE_ID],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) return missing;
  return {
    apiVersion: env.META_API_VERSION,
    appId: env.META_APP_ID!,
    appSecret: env.META_APP_SECRET!,
    businessId: env.META_BUSINESS_ID!,
    pageId: env.META_PAGE_ID!,
    ...(env.META_INSTAGRAM_USER_ID ? { instagramUserId: env.META_INSTAGRAM_USER_ID } : {}),
    ...(env.META_LOGIN_CONFIG_ID ? { loginConfigId: env.META_LOGIN_CONFIG_ID } : {}),
    ...(env.META_PIXEL_ID ? { pixelId: env.META_PIXEL_ID } : {}),
    ...(env.META_FUNDING_ID ? { fundingId: env.META_FUNDING_ID } : {}),
  };
}

/** The Google config from the environment, or the names of what is missing. */
export function googleConfigFromEnv(): GoogleConfig | string[] {
  const missing = (
    [
      ['GOOGLE_ADS_CLIENT_ID', env.GOOGLE_ADS_CLIENT_ID],
      ['GOOGLE_ADS_CLIENT_SECRET', env.GOOGLE_ADS_CLIENT_SECRET],
      ['GOOGLE_ADS_LOGIN_CUSTOMER_ID', env.GOOGLE_ADS_LOGIN_CUSTOMER_ID],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) return missing;
  return {
    apiVersion: env.GOOGLE_ADS_API_VERSION,
    clientId: env.GOOGLE_ADS_CLIENT_ID!,
    clientSecret: env.GOOGLE_ADS_CLIENT_SECRET!,
    loginCustomerId: env.GOOGLE_ADS_LOGIN_CUSTOMER_ID!,
    ...(env.GOOGLE_ADS_DEVELOPER_TOKEN ? { developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN } : {}),
  };
}

/** Meta (Instagram and Facebook) Marketing API adapter. */
export function createMetaProvider(deps: LiveDeps = defaultDeps()): ChannelProvider {
  const config = metaConfigFromEnv();
  return Array.isArray(config)
    ? notConfigured(SocialChannel.Meta, config)
    : createMetaAdsProvider(config, deps);
}

/** Google Ads API adapter. */
export function createGoogleProvider(deps: LiveDeps = defaultDeps()): ChannelProvider {
  const config = googleConfigFromEnv();
  return Array.isArray(config)
    ? notConfigured(SocialChannel.Google, config)
    : createGoogleAdsProvider(config, deps);
}
