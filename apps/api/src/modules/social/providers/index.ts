/**
 * Picks the provider per channel (plan 17 S3): `SOCIAL_PROVIDER_MODE=fake` (the default) uses
 * the MongoDB-backed fake for both channels; `live` uses the Meta and Google adapters.
 */
import type { SocialChannel } from '@adspherio/shared';

import { env } from '@/config/env';

import { createFakeProvider } from './fake';
import { createGoogleProvider, createMetaProvider } from './live';
import type { ChannelProvider } from './types';

const cache = new Map<SocialChannel, ChannelProvider>();

export function providerFor(channel: SocialChannel): ChannelProvider {
  let provider = cache.get(channel);
  if (!provider) {
    if (env.SOCIAL_PROVIDER_MODE === 'fake') provider = createFakeProvider(channel);
    else provider = channel === 'meta' ? createMetaProvider() : createGoogleProvider();
    cache.set(channel, provider);
  }
  return provider;
}

export { ChannelError, channelInsightRowSchema } from './types';
export type * from './types';
