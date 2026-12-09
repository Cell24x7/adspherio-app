import { describe, expect, it } from 'vitest';

import {
  blindIndex,
  decryptField,
  deriveKeys,
  encryptField,
  hashIp,
  isEncrypted,
  lastChars,
} from '@/lib/crypto';
import { hashPassword, needsRehash, verifyPassword } from '@/lib/password';

describe('field encryption', () => {
  it('round-trips and uses a new IV every time', () => {
    const a = encryptField('ABCDE1234F');
    const b = encryptField('ABCDE1234F');
    expect(a).not.toBe(b);
    expect(isEncrypted(a)).toBe(true);
    expect(a).not.toContain('ABCDE1234F');
    expect(decryptField(a)).toBe('ABCDE1234F');
    expect(decryptField(encryptField(''))).toBe('');
    expect(decryptField(encryptField('ठीक है ✓'))).toBe('ठीक है ✓');
  });

  it('refuses changed text, a wrong key and unknown formats', () => {
    const value = encryptField('123456789012');
    const [version, iv, tag, data] = value.split(':') as [string, string, string, string];
    const flipped = data.slice(0, -2) + (data.endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptField([version, iv, tag, flipped].join(':'))).toThrow();
    expect(() => decryptField(value, deriveKeys('another-secret-another-secret-12345'))).toThrow();
    expect(() => decryptField('v2:a:b:c')).toThrow('Unsupported');
    expect(() => decryptField('v1:AAAA:BBBB:CCCC')).toThrow('Malformed');
  });

  it('makes stable keyed hashes that depend on the purpose and the key', () => {
    expect(blindIndex('pan', 'ABCDE1234F')).toBe(blindIndex('pan', 'ABCDE1234F'));
    expect(blindIndex('pan', 'ABCDE1234F')).not.toBe(blindIndex('upi', 'ABCDE1234F'));
    expect(blindIndex('pan', 'X', deriveKeys('k'.repeat(40)))).not.toBe(blindIndex('pan', 'X'));
    expect(hashIp(' 2001:DB8::1 ')).toBe(hashIp('2001:db8::1'));
    expect(lastChars('123456789012')).toBe('9012');
  });
});

describe('password hashing', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('Correct horse 1');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(hash, 'Correct horse 1')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse 1')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
    expect(needsRehash(hash)).toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=3,p=1$abc$def')).toBe(true);
    expect(needsRehash('$2b$10$bcrypt')).toBe(true);
  });
});
