/**
 * Pure upload rules (no I/O), so they are easy to unit test.
 *
 * Checks: declared and stored Content-Type and size, plus the file's first bytes ("magic bytes")
 * so a renamed file (e.g. a .txt saved as .png) is caught. Full content checks, re-encoding images
 * and ffprobe for video come in SEC-01, CRE-01 and CRE-02.
 */
import { randomUUID } from 'node:crypto';

import {
  MIME_EXTENSIONS,
  UPLOAD_PURPOSES,
  UploadPurpose,
  toIST,
  type FieldError,
} from '@adspherio/shared';

const PURPOSES = Object.values(UploadPurpose);
const EXTENSIONS = [...new Set(Object.values(MIME_EXTENSIONS))];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

/** `tmp/<purpose>/<uuid>.<ext>` with a known purpose and an allow-listed extension. */
export const TMP_KEY_PATTERN = new RegExp(
  `^tmp/(${PURPOSES.join('|')})/(${UUID})\\.(${EXTENSIONS.join('|')})$`,
);

/** Normalises a Content-Type header: lower case, parameters removed (`image/png; x=y` → `image/png`). */
export function normaliseMime(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Extension for an allow-listed MIME type, or `undefined`. Never taken from the user's file name. */
export function extensionFor(mime: string): string | undefined {
  return Object.hasOwn(MIME_EXTENSIONS, mime) ? MIME_EXTENSIONS[mime] : undefined;
}

/** Checks a type and size against a purpose. Returns field errors (empty when allowed). */
export function checkFile(
  purpose: UploadPurpose,
  contentType: string | undefined,
  size: number,
): FieldError[] {
  const rule = UPLOAD_PURPOSES[purpose];
  const mime = normaliseMime(contentType);
  const errors: FieldError[] = [];
  if (!(rule.allowedMimeTypes as readonly string[]).includes(mime) || !extensionFor(mime)) {
    errors.push({
      path: 'contentType',
      message: `File type ${mime || '(none)'} is not allowed. Allowed: ${rule.allowedMimeTypes.join(', ')}`,
    });
  }
  if (!Number.isInteger(size) || size <= 0) {
    errors.push({ path: 'size', message: 'File is empty' });
  } else if (size > rule.maxBytes) {
    errors.push({
      path: 'size',
      message: `File is too big. Maximum is ${(rule.maxBytes / 1024 / 1024).toString()} MB`,
    });
  }
  return errors;
}

/** Temporary key for a new upload: `tmp/<purpose>/<uuid>.<ext>`. */
export function buildTmpKey(
  purpose: UploadPurpose,
  mime: string,
  id: string = randomUUID(),
): string {
  const ext = extensionFor(mime);
  if (!ext) throw new Error(`no extension for ${mime}`);
  return `tmp/${purpose}/${id}.${ext}`;
}

export interface ParsedTmpKey {
  purpose: UploadPurpose;
  id: string;
  ext: string;
}

/** Parses a temporary key, or returns `null` when it is not one we created. */
export function parseTmpKey(key: string): ParsedTmpKey | null {
  const match = TMP_KEY_PATTERN.exec(key);
  if (!match) return null;
  const [, purpose, id, ext] = match as unknown as [string, UploadPurpose, string, string];
  return { purpose, id, ext };
}

/** Final key: `<purpose prefix>/<yyyy>/<mm>/<uuid>.<ext>`, with the year and month in IST. */
export function buildFinalKey({ purpose, id, ext }: ParsedTmpKey, now: Date = new Date()): string {
  const { year, month } = toIST(now);
  const mm = month.toString().padStart(2, '0');
  return `${UPLOAD_PURPOSES[purpose].prefix}/${year.toString()}/${mm}/${id}.${ext}`;
}

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** Number of leading bytes `sniffMime` needs. */
export const SNIFF_BYTES = 16;

/** MIME type from a file's first bytes, for the types we accept. `undefined` when unknown. */
export function sniffMime(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf';
  if (startsWith(bytes, ascii('ftyp'), 4)) return 'video/mp4';
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  return undefined;
}
