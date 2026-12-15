/**
 * The live Meta and Google adapters (plan 17 S3) are built in Batch 2: Graph Marketing API and
 * Google Ads REST API over `fetch`, API versions pinned here, calls only to the hosts below
 * (S13). Until then every call fails with `not_configured`, so `SOCIAL_PROVIDER_MODE=live` can
 * never reach a half-built adapter.
 */
import { SocialChannel } from '@adspherio/shared';

import { ChannelError, type ChannelProvider } from './types';

/** Pinned API versions (Batch 2 checks them against the channels' deprecation calendars). */
export const META_GRAPH_VERSION = 'v24.0';
export const GOOGLE_ADS_API_VERSION = 'v22';

/** The only hosts the live adapters may call (S13). */
export const SOCIAL_API_HOSTS: Readonly<Record<SocialChannel, readonly string[]>> = {
  [SocialChannel.Meta]: ['graph.facebook.com', 'www.facebook.com'],
  [SocialChannel.Google]: [
    'googleads.googleapis.com',
    'oauth2.googleapis.com',
    'accounts.google.com',
  ],
};

/** True when `url` is https on one of the channel's hosts. */
export function isAllowedChannelUrl(channel: SocialChannel, url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && SOCIAL_API_HOSTS[channel].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function notConfigured(channel: SocialChannel): ChannelProvider {
  const error = () =>
    new ChannelError(
      'not_configured',
      `The live ${channel === SocialChannel.Meta ? 'Meta' : 'Google'} adapter is not built yet`,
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
    uploadCreative: fail,
    createCampaign: fail,
    updateCampaign: fail,
    setStatus: fail,
    stopCampaign: fail,
    readCampaigns: fail,
    readInsights: fail,
    readAccountSpend: fail,
  };
}

/** Meta (Instagram and Facebook) Marketing API adapter. Batch 2. */
export const createMetaProvider = (): ChannelProvider => notConfigured(SocialChannel.Meta);

/** Google Ads API adapter. Batch 2. */
export const createGoogleProvider = (): ChannelProvider => notConfigured(SocialChannel.Google);
