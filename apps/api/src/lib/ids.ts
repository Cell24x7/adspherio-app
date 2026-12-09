import { randomBytes } from 'node:crypto';

const LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Random string from an alphabet (no modulo bias for alphabets that divide 256 closely enough for ids). */
function randomFrom(alphabet: string, length: number): string {
  return Array.from(randomBytes(length), (byte) => alphabet[byte % alphabet.length]).join('');
}

/** ads.txt seller id of a publisher: 12 lower-case letters and digits (PUB-02). */
export function newSellerId(): string {
  return randomFrom(LOWER_ALNUM, 12);
}

/** Public id for sites and ad units, used in the tag code: 12 base64url characters. */
export function newPublicId(): string {
  return randomBytes(9).toString('base64url');
}

/** Site verification token: 22 base64url characters. */
export function newVerificationToken(): string {
  return randomBytes(16).toString('base64url');
}
