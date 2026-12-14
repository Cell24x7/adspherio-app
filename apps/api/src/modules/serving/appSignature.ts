/**
 * Request signing of the SDKs ("attestation-lite", plan 15 R4). The SDK sends `X-Adspherio-Ts`
 * (ms) and `X-Adspherio-Sig` = base64url(HMAC-SHA256(app key, `ts \n method \n path \n
 * sha256(body)`)), the key used as its UTF-8 bytes. A request is accepted when any active key of
 * the app matches and the time is within 10 minutes of the server's.
 *
 * The key ships inside the app, so someone who unpacks the app can sign requests: this stops
 * copying an app id from traffic into a bot, not a determined attacker. The fraud checks (plan 15
 * F1–F6) do the rest.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { APP_RULES, sdkSigningString } from '@adspherio/shared';

/** Lowercase hex SHA-256 of the exact body bytes. */
export const bodySha256 = (body: Buffer | string) =>
  createHash('sha256').update(body).digest('hex');

/** The signature the SDK sends for this request. */
export function signSdkRequest(
  key: string,
  timestampMs: number | string,
  method: string,
  path: string,
  body: Buffer | string,
): string {
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(sdkSigningString(timestampMs, method, path, bodySha256(body)))
    .digest('base64url');
}

export type SignatureCheck = 'ok' | 'bad_signature' | 'clock_skew';

/**
 * Checks a signed SDK call against the app's active keys. The signature is checked first, so only
 * a caller that holds a key learns that its clock is off (`clock_skew`); others get
 * `bad_signature`. The server time itself is no secret: every SDK response carries `serverTime`
 * so the SDK can correct its clock.
 */
export function checkSdkSignature(
  keys: readonly string[],
  headers: { timestamp: string | undefined; signature: string | undefined },
  method: string,
  path: string,
  body: Buffer,
  now = Date.now(),
): SignatureCheck {
  const { timestamp, signature } = headers;
  if (!timestamp || !/^\d{10,16}$/.test(timestamp)) return 'bad_signature';
  if (!signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return 'bad_signature';
  const given = Buffer.from(signature);
  const matched = keys.some((key) => {
    const expected = Buffer.from(signSdkRequest(key, timestamp, method, path, body));
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
  if (!matched) return 'bad_signature';
  if (Math.abs(now - Number(timestamp)) > APP_RULES.maxClockSkewMs) return 'clock_skew';
  return 'ok';
}
