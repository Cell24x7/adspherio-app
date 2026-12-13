/**
 * Signed ad tokens (SRV-05, plan 07 G7). base64url(JSON) + "." + HMAC-SHA256, keyed with
 * AD_TOKEN_SECRET. Events and clicks are accepted only with a valid, unexpired token.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { env } from '@/config/env';

export interface AdTokenPayload {
  /** Impression id. */
  i: string;
  /** Campaign, ad, ad unit, site, publisher, advertiser ids (empty for house and test ads). */
  c: string;
  a: string;
  u: string;
  s: string;
  p: string;
  v: string;
  /** Pricing model and bid in paise. */
  m: 'cpm' | 'cpc' | 'cpv';
  b: number;
  /** Issued at (ms). */
  t: number;
  /** First 12 characters of the visitor's IP hash. */
  h: string;
  /** Format (a native card's token has `native`, and `z` = `native:<layout>`). */
  f: 'banner' | 'video' | 'native';
  /** Kind: paid, house or test (house and test are never billed). */
  k: 'paid' | 'house' | 'test';
  /** Person key for the frequency cap (TGT-04). */
  q: string;
  /** 1 when the visitor's IP is one the publisher logged in from (FRD-04, never billed). */
  o?: 1;
  /** Shown size, for example `300x250`. */
  z?: string;
  /** A/B test (ABT-02, plan 13 D7): experiment id and epoch the ad was chosen in. */
  x?: string;
  e?: number;
  /**
   * Interest of the page (INT-02, plan 14 I10): the first campaign interest the page has, else
   * the page's primary interest, else `none`. Checked against INTERESTS when events are stored.
   */
  n?: string;
  /**
   * Lifetime in seconds when it differs from the fraud setting `tokenTtlSeconds` (VAST answers:
   * 3,600, plan 14 Answers, because players request mid-rolls early). Signed like the rest, and
   * capped at one hour when events are checked.
   */
  l?: number;
  /** `app` for ads served to the SDK (plan 15 R8, R15): their events must come from the SDK. */
  ch?: 'app';
  /**
   * The pincode when the location came from the device (plan 15 R8, R9): events store it with
   * `geoSource: 'device'`. Never the point itself.
   */
  g?: string;
}

/**
 * True for an app interstitial (plan 15 R8, R13): `z` = `interstitial:<WxH>` (image) or
 * `interstitial:video`.
 */
export const isInterstitialToken = (payload: Pick<AdTokenPayload, 'z'>) =>
  typeof payload.z === 'string' && payload.z.startsWith('interstitial:');

/** True for a token of an app ad (plan 15 R15). */
export const isAppToken = (payload: Pick<AdTokenPayload, 'ch'>) => payload.ch === 'app';

/** True for a token answered through VAST (in-stream video, plan 14 V1): `z` = `instream:<position>`. */
export const isInstreamToken = (payload: Pick<AdTokenPayload, 'f' | 'z'>) =>
  payload.f === 'video' && typeof payload.z === 'string' && payload.z.startsWith('instream:');

export const newImpressionId = () => randomBytes(12).toString('base64url');

const sign = (body: string, secret: string) =>
  createHmac('sha256', secret).update(body).digest('base64url');

export function signAdToken(payload: AdTokenPayload, secret = env.AD_TOKEN_SECRET): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export type TokenCheck =
  | { ok: true; payload: AdTokenPayload }
  | { ok: false; reason: 'invalid_token' | 'expired_token'; payload?: AdTokenPayload };

/** Checks the signature and the age (`maxAgeMs`). */
export function verifyAdToken(
  token: string,
  maxAgeMs: number,
  now = Date.now(),
  secret = env.AD_TOKEN_SECRET,
): TokenCheck {
  if (typeof token !== 'string' || token.length > 2_000)
    return { ok: false, reason: 'invalid_token' };
  const [body, mac] = token.split('.');
  if (!body || !mac) return { ok: false, reason: 'invalid_token' };
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return { ok: false, reason: 'invalid_token' };
  let payload: AdTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AdTokenPayload;
  } catch {
    return { ok: false, reason: 'invalid_token' };
  }
  if (typeof payload.t !== 'number' || now - payload.t > maxAgeMs || payload.t - now > 60_000)
    return { ok: false, reason: 'expired_token', payload };
  return { ok: true, payload };
}
