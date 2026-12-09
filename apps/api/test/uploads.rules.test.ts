import { MIME_EXTENSIONS, UPLOAD_PURPOSES } from '@adspherio/shared';
import { describe, expect, it } from 'vitest';

import {
  TMP_KEY_PATTERN,
  buildFinalKey,
  buildTmpKey,
  checkFile,
  extensionFor,
  normaliseMime,
  parseTmpKey,
  sniffMime,
} from '@/modules/uploads/uploads.rules';

const ID = '3f6c1a52-8d7e-4b1a-9c3d-2e5f6a7b8c9d';

describe('checkFile', () => {
  it('allows an allowed type within the size limit', () => {
    expect(checkFile('dev_test', 'image/png', 1_000)).toEqual([]);
    expect(checkFile('kyc_document', 'application/pdf', 5 * 1024 * 1024)).toEqual([]);
  });

  it('denies a type the purpose does not allow', () => {
    expect(checkFile('dev_test', 'application/pdf', 1_000)).toEqual([
      expect.objectContaining({ path: 'contentType' }),
    ]);
    expect(checkFile('creative_image', 'text/plain', 10)[0]?.path).toBe('contentType');
    expect(checkFile('dev_test', undefined, 10)[0]?.message).toContain('(none)');
  });

  it('denies a file that is too big or empty', () => {
    const max = UPLOAD_PURPOSES.dev_test.maxBytes;
    expect(checkFile('dev_test', 'image/png', max + 1)).toEqual([
      expect.objectContaining({ path: 'size', message: expect.stringContaining('2 MB') }),
    ]);
    expect(checkFile('dev_test', 'image/png', 0)[0]?.path).toBe('size');
  });

  it('ignores Content-Type parameters and case', () => {
    expect(normaliseMime('Image/PNG; charset=binary')).toBe('image/png');
    expect(checkFile('dev_test', 'IMAGE/PNG', 10)).toEqual([]);
  });
});

describe('extension map', () => {
  it('maps every allowed MIME type of every purpose to an extension', () => {
    for (const rule of Object.values(UPLOAD_PURPOSES)) {
      for (const mime of rule.allowedMimeTypes) expect(extensionFor(mime)).toBeTruthy();
    }
  });

  it('never returns an extension for unknown or inherited keys', () => {
    expect(extensionFor('text/html')).toBeUndefined();
    expect(extensionFor('constructor')).toBeUndefined();
    expect(MIME_EXTENSIONS['image/jpeg']).toBe('jpg');
  });
});

describe('keys', () => {
  it('builds tmp/<purpose>/<uuid>.<ext> without the user file name', () => {
    const key = buildTmpKey('dev_test', 'image/jpeg');
    expect(key).toMatch(TMP_KEY_PATTERN);
    expect(key).toMatch(/^tmp\/dev_test\/[0-9a-f-]{36}\.jpg$/);
    expect(buildTmpKey('kyc_document', 'application/pdf', ID)).toBe(`tmp/kyc_document/${ID}.pdf`);
    expect(() => buildTmpKey('dev_test', 'text/plain')).toThrow();
  });

  it('parses only keys we created', () => {
    expect(parseTmpKey(`tmp/dev_test/${ID}.png`)).toEqual({
      purpose: 'dev_test',
      id: ID,
      ext: 'png',
    });
    for (const bad of [
      `tmp/unknown/${ID}.png`,
      `tmp/dev_test/${ID}.exe`,
      `tmp/dev_test/../${ID}.png`,
      `dev_test/${ID}.png`,
      `tmp/dev_test/not-a-uuid.png`,
      `tmp/dev_test/${ID}.png/extra`,
      `tmp/dev_test/${ID.toUpperCase()}.png`,
    ]) {
      expect(parseTmpKey(bad)).toBeNull();
    }
  });

  it('builds the final key with the IST year and month', () => {
    const parsed = { purpose: 'creative_image' as const, id: ID, ext: 'png' };
    // 31 Dec 2026 20:00 UTC is already 1 Jan 2027 in IST.
    expect(buildFinalKey(parsed, new Date('2026-12-31T20:00:00Z'))).toBe(
      `creatives/images/2027/01/${ID}.png`,
    );
    expect(
      buildFinalKey({ ...parsed, purpose: 'kyc_document' }, new Date('2026-06-15T00:00:00Z')),
    ).toBe(`kyc/2026/06/${ID}.png`);
  });
});

describe('sniffMime', () => {
  const bytes = (...values: (number | string)[]) =>
    new Uint8Array(
      values.flatMap((v) => (typeof v === 'string' ? [...v].map((c) => c.charCodeAt(0)) : [v])),
    );

  it('recognises every accepted type by its magic bytes', () => {
    expect(sniffMime(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffMime(bytes('GIF89a'))).toBe('image/gif');
    expect(sniffMime(bytes('GIF87a'))).toBe('image/gif');
    expect(sniffMime(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8 '))).toBe('image/webp');
    expect(sniffMime(bytes('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffMime(bytes(0, 0, 0, 0x20, 'ftypisom'))).toBe('video/mp4');
    expect(sniffMime(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe('video/webm');
  });

  it('returns undefined for anything else', () => {
    expect(sniffMime(bytes('hello world'))).toBeUndefined();
    expect(sniffMime(bytes('RIFF', 0, 0, 0, 0, 'WAVE'))).toBeUndefined();
    expect(sniffMime(new Uint8Array())).toBeUndefined();
  });
});
