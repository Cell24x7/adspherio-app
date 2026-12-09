// Prints a random 48-byte base64url secret (for JWT, HMAC and encryption keys).
import { randomBytes } from 'node:crypto';

console.log(randomBytes(48).toString('base64url'));
