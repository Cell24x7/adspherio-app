/**
 * Field encryption and keyed hashes (DB-01, decision E3).
 *
 * - `encryptField` / `decryptField`: AES-256-GCM. Output `v1:<iv>:<tag>:<ciphertext>` (base64url).
 *   The version prefix lets a later key rotation keep reading old values.
 * - `blindIndex`: HMAC-SHA256, so an encrypted value (for example a PAN) can be found or checked for
 *   duplicates without decrypting it.
 * - `hashIp`: keyed IP hash for events and logs (SEC-02: raw IPs are not stored).
 *
 * Both keys are derived from DATA_ENCRYPTION_KEY with HKDF, so one secret gives separate keys.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

import { env } from '@/config/env';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface FieldKeys {
  readonly encryption: Buffer;
  readonly hmac: Buffer;
}

/** Derives the encryption and HMAC keys from a secret (HKDF-SHA256). */
export function deriveKeys(secret: string): FieldKeys {
  const ikm = Buffer.from(secret, 'utf8');
  const salt = Buffer.from('adspherio/field-keys', 'utf8');
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', ikm, salt, info, 32));
  return { encryption: derive('aes-256-gcm/v1'), hmac: derive('hmac-sha256/v1') };
}

let cachedKeys: FieldKeys | undefined;
function defaultKeys(): FieldKeys {
  cachedKeys ??= deriveKeys(env.DATA_ENCRYPTION_KEY);
  return cachedKeys;
}

/** Encrypts a string. Each call uses a new random IV, so the same input gives a different output. */
export function encryptField(plain: string, keys: FieldKeys = defaultKeys()): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keys.encryption, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, ciphertext]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join(':');
}

/** Decrypts a value from `encryptField`. Throws if it was changed or made with another key. */
export function decryptField(value: string, keys: FieldKeys = defaultKeys()): string {
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Unsupported encrypted value');
  const [, iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (iv?.length !== IV_BYTES || tag?.length !== TAG_BYTES || !ciphertext) {
    throw new Error('Malformed encrypted value');
  }
  const decipher = createDecipheriv('aes-256-gcm', keys.encryption, iv, {
    authTagLength: TAG_BYTES,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** True for values made by `encryptField` (cheap shape check, no decryption). */
export function isEncrypted(value: string): boolean {
  return /^v1:[\w-]+:[\w-]+:[\w-]*$/.test(value);
}

/**
 * Keyed hash for lookups on encrypted data. `purpose` separates uses (a PAN hash never equals an
 * IP hash of the same text). Normalise the value before calling (for example upper-case a PAN).
 */
export function blindIndex(
  purpose: string,
  value: string,
  keys: FieldKeys = defaultKeys(),
): string {
  return createHmac('sha256', keys.hmac).update(`${purpose}\u0000${value}`).digest('base64url');
}

/** Keyed hash of an IP address (lower-cased, so IPv6 spellings match). */
export function hashIp(ip: string, keys: FieldKeys = defaultKeys()): string {
  return blindIndex('ip', ip.trim().toLowerCase(), keys);
}

/** Last `count` characters, for showing a masked value (for example `XXXXXX1234`). */
export function lastChars(value: string, count = 4): string {
  return value.slice(-count);
}
