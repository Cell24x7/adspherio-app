/** Public URLs of the ad server (plan 07 G1): the `ads.` domain, or the API's own in development. */
import { env } from '@/config/env';

export const adServerUrl = () => (env.AD_SERVER_URL ?? env.API_PUBLIC_URL).replace(/\/+$/, '');

/**
 * The ad tag in the code publishers copy: the ad server serves it itself (TAG-01), so it needs
 * no setting of its own. An old AD_TAG_URL left in a server's settings is ignored.
 */
export const adTagUrl = () => `${adServerUrl()}/tag.js`;

/** The advertisers' conversion script (CNV-04), next to the ad tag. */
export const convScriptUrl = () => adTagUrl().replace(/tag\.js(\?.*)?$/, 'conv.js');

/** Signed click redirect (SRV-06): the landing page is looked up from the token, never sent. */
export const clickUrlFor = (token: string) =>
  `${adServerUrl()}/ad/v1/click?t=${encodeURIComponent(token)}`;

/**
 * The VAST tag URL of an in-stream unit (VST-02), without the page URL and cache buster the
 * player adds (`&url=…&cb=…`).
 */
export const vastTagUrl = (unitPublicId: string) =>
  `${adServerUrl()}/ad/v1/vast?unit=${encodeURIComponent(unitPublicId)}`;
