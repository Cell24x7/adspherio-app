/** Public URLs of the ad server (plan 07 G1): the `ads.` domain, or the API's own in development. */
import { env } from '@/config/env';

export const adServerUrl = () => (env.AD_SERVER_URL ?? env.API_PUBLIC_URL).replace(/\/+$/, '');

/** Signed click redirect (SRV-06): the landing page is looked up from the token, never sent. */
export const clickUrlFor = (token: string) =>
  `${adServerUrl()}/ad/v1/click?t=${encodeURIComponent(token)}`;

/**
 * The VAST tag URL of an in-stream unit (VST-02), without the page URL and cache buster the
 * player adds (`&url=…&cb=…`).
 */
export const vastTagUrl = (unitPublicId: string) =>
  `${adServerUrl()}/ad/v1/vast?unit=${encodeURIComponent(unitPublicId)}`;
