const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * True when the 15th character of a GSTIN matches the official checksum
 * (base-36 weighted mod-36 over the first 14 characters, weights 1,2,1,2,…).
 */
export function isValidGstinChecksum(gstin: string): boolean {
  if (gstin.length !== 15) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARS.indexOf(gstin.charAt(i));
    if (value < 0) return false;
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  const check = (36 - (sum % 36)) % 36;
  return gstin.charAt(14) === GSTIN_CHARS.charAt(check);
}
