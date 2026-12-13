/**
 * Turns uploaded file keys into stored creative files, with every check the server can do
 * (CRE-01, CRE-02, NAT-01; plan 06 A5, A6; plan 14 N4):
 * - the key was uploaded by this advertiser (or is already on this ad)
 * - right folder and type (real bytes, not the file name)
 * - file size within the admin settings
 * - banners: the exact width and height of the chosen standard size
 * - native images: the size rules of each kind, no animation, and a small copy for serving
 */
import { randomUUID } from 'node:crypto';

import {
  MIME_EXTENSIONS,
  NATIVE_FILE_TYPES,
  NATIVE_IMAGE_RULES,
  getAdSize,
  toIST,
  type BannerInput,
  type FieldError,
  type NativeImageKind,
} from '@adspherio/shared';
import { imageSize } from 'image-size';
import sharp from 'sharp';

import { badRequest } from '@/lib/errors';
import { reencodeImage } from '@/lib/images';
import { getObjectBuffer, headObject, publicUrl, putObject } from '@/lib/storage';
import { getSettings } from '@/modules/settings/settings.service';
import { wasUploadedBy } from '@/modules/uploads/uploads.owners';
import { normaliseMime, sniffMime } from '@/modules/uploads/uploads.rules';

import type { Ad } from './ad.model';

export interface StoredFile {
  bucket: 'public';
  key: string;
  url: string;
  mime: string;
  bytes: number;
}

export interface StoredBanner {
  sizeKey: string;
  size: { width: number; height: number };
  file: StoredFile;
}

export interface StoredNativeImage {
  file: StoredFile;
  size: { width: number; height: number };
  small: StoredFile;
}

const IMAGE_PREFIX = 'creatives/images/';
/** Small copies of native images (plan 14 N4); never accepted as an upload key. */
const NATIVE_COPY_PREFIX = 'creatives/images/native/';
const VIDEO_PREFIX = 'creatives/videos/';
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm'];

const kb = (bytes: number) => `${Math.round(bytes / 1024).toString()} KB`;
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** Every banner file already on an ad (live, companion and pending change), by key. */
export function existingFiles(ad: Ad | null): Map<string, StoredBanner | StoredFile> {
  const map = new Map<string, StoredBanner | StoredFile>();
  if (!ad) return map;
  const add = (banner: { file: { key: string } } | null | undefined) => {
    if (banner) map.set(banner.file.key, banner as unknown as StoredBanner);
  };
  ad.banners.forEach(add);
  add(ad.video?.companionBanner);
  ad.pendingChange?.banners.forEach(add);
  add(ad.pendingChange?.video?.companionBanner);
  if (ad.video) map.set(ad.video.file.key, ad.video.file as unknown as StoredFile);
  if (ad.pendingChange?.video)
    map.set(ad.pendingChange.video.file.key, ad.pendingChange.video.file as unknown as StoredFile);
  return map;
}

async function assertOwnUpload(
  key: string,
  advertiserId: string,
  prefix: string,
  path: string,
): Promise<void> {
  if (!key.startsWith(prefix) || key.includes('..') || !(await wasUploadedBy(key, advertiserId)))
    throw badRequest('Upload the file again', [
      { path, message: 'This file was not uploaded from your account, or the upload expired' },
    ]);
}

/** Checks one banner image and returns what to store. */
export async function resolveBanner(
  input: BannerInput,
  advertiserId: string,
  path: string,
  existing: Map<string, StoredBanner | StoredFile>,
): Promise<StoredBanner> {
  const size = getAdSize(input.size);
  if (!size) throw badRequest('Unknown ad size', [{ path, message: 'Choose a standard size' }]);
  const known = existing.get(input.fileKey);
  if (known && 'sizeKey' in known && known.sizeKey === input.size) return known;

  await assertOwnUpload(input.fileKey, advertiserId, IMAGE_PREFIX, path);
  const settings = await getSettings('business');
  const buffer = await getObjectBuffer('public', input.fileKey).catch(() => null);
  if (!buffer)
    throw badRequest('Upload the file again', [{ path, message: 'The uploaded file is missing' }]);
  const errors: FieldError[] = [];
  const mime = sniffMime(buffer.subarray(0, 16));
  if (!mime || !IMAGE_TYPES.includes(mime))
    errors.push({ path, message: 'Use a JPG, PNG, GIF or WebP image' });
  if (buffer.length > settings.bannerMaxBytes)
    errors.push({
      path,
      message: `The image is ${kb(buffer.length)}. The limit is ${kb(settings.bannerMaxBytes)}`,
    });
  if (errors.length === 0) {
    let dims: { width?: number; height?: number } = {};
    try {
      dims = imageSize(buffer);
    } catch {
      errors.push({ path, message: 'The image could not be read' });
    }
    if (errors.length === 0 && (dims.width !== size.width || dims.height !== size.height))
      errors.push({
        path,
        message: `This image is ${String(dims.width)}×${String(dims.height)}. It must be exactly ${size.width.toString()}×${size.height.toString()}`,
      });
  }
  if (errors.length > 0) throw badRequest('This image cannot be used', errors);
  // SEC-07: the stored file is replaced by a clean copy before it can be served.
  const clean = await reencodeImage(buffer, mime!).catch(() => null);
  if (!clean)
    throw badRequest('This image cannot be used', [
      { path, message: 'The image could not be read' },
    ]);
  await putObject('public', input.fileKey, clean, mime!);
  return {
    sizeKey: size.key,
    size: { width: size.width, height: size.height },
    file: {
      bucket: 'public',
      key: input.fileKey,
      url: publicUrl(input.fileKey),
      mime: mime!,
      bytes: clean.length,
    },
  };
}

/**
 * Checks a video upload before the media job looks inside it. Returns the stored file and whether
 * it is new (a new file must be processed).
 */
export async function resolveVideo(
  key: string,
  advertiserId: string,
  existing: Map<string, StoredBanner | StoredFile>,
): Promise<{ file: StoredFile; isNew: boolean }> {
  const known = existing.get(key);
  if (known && !('sizeKey' in known)) return { file: known, isNew: false };

  await assertOwnUpload(key, advertiserId, VIDEO_PREFIX, 'videoKey');
  const info = await headObject('public', key);
  if (!info)
    throw badRequest('Upload the video again', [
      { path: 'videoKey', message: 'The uploaded file is missing' },
    ]);
  const settings = await getSettings('business');
  const mime = normaliseMime(info.contentType);
  const errors: FieldError[] = [];
  if (!VIDEO_TYPES.includes(mime))
    errors.push({ path: 'videoKey', message: 'Use an MP4 (H.264) or WebM video' });
  if (info.size > settings.videoMaxBytes)
    errors.push({
      path: 'videoKey',
      message: `The video is ${mb(info.size)}. The limit is ${mb(settings.videoMaxBytes)}`,
    });
  if (errors.length > 0) throw badRequest('This video cannot be used', errors);
  return {
    file: { bucket: 'public', key, url: publicUrl(key), mime, bytes: info.size },
    isNew: true,
  };
}

/** Every native image already on an ad (live and pending change), by `kind:key`. */
export function existingNativeImages(ad: Ad | null): Map<string, StoredNativeImage> {
  const map = new Map<string, StoredNativeImage>();
  for (const native of [ad?.native, ad?.pendingChange?.native]) {
    if (!native) continue;
    for (const kind of ['image', 'squareImage', 'logo'] as const) {
      const image = native[kind];
      if (image) map.set(`${kind}:${image.file.key}`, image as unknown as StoredNativeImage);
    }
  }
  return map;
}

const COPY_SUFFIX: Record<NativeImageKind, string> = {
  image: 'main',
  squareImage: 'square',
  logo: 'logo',
};

/** The small copy for serving, in the same format as the original. */
async function smallCopy(clean: Buffer, mime: string, kind: NativeImageKind): Promise<Buffer> {
  const { width, height } = NATIVE_IMAGE_RULES[kind].copy;
  const image = sharp(clean, { limitInputPixels: 50_000_000 }).resize(width, height, {
    fit: 'cover',
  });
  if (mime === 'image/png') return image.png({ compressionLevel: 9 }).toBuffer();
  if (mime === 'image/webp') return image.webp({ quality: 82 }).toBuffer();
  return image.jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

function sizeProblem(kind: NativeImageKind, width: number, height: number): string | null {
  const rule: { exact?: { width: number; height: number }; square?: { min: number; max: number } } =
    NATIVE_IMAGE_RULES[kind];
  const got = `This image is ${width.toString()}×${height.toString()}.`;
  if (rule.exact && (width !== rule.exact.width || height !== rule.exact.height))
    return `${got} It must be exactly ${rule.exact.width.toString()}×${rule.exact.height.toString()}`;
  if (rule.square) {
    if (width !== height) return `${got} It must be square (1:1)`;
    if (width < rule.square.min || width > rule.square.max)
      return `${got} It must be between ${rule.square.min.toString()} and ${rule.square.max.toString()} pixels wide`;
  }
  return null;
}

/**
 * Checks one native image and returns what to store (plan 14 N4): own upload, JPG/PNG/WebP (never
 * animated), within `nativeImageMaxBytes`, the size rule of its kind. The file is re-encoded
 * (SEC-07) and a small copy is made under `creatives/images/native/<yyyy>/<mm>/`. An image the ad
 * already has (same kind and key) is returned as it is, without processing it again.
 */
export async function resolveNativeImage(
  kind: NativeImageKind,
  key: string,
  advertiserId: string,
  path: string,
  existing: Map<string, StoredNativeImage>,
  now = new Date(),
): Promise<StoredNativeImage> {
  const known = existing.get(`${kind}:${key}`);
  if (known) return known;
  if (key.startsWith(NATIVE_COPY_PREFIX))
    throw badRequest('Upload the file again', [{ path, message: 'Upload the image again' }]);
  await assertOwnUpload(key, advertiserId, IMAGE_PREFIX, path);
  const settings = await getSettings('business');
  const buffer = await getObjectBuffer('public', key).catch(() => null);
  if (!buffer)
    throw badRequest('Upload the file again', [{ path, message: 'The uploaded file is missing' }]);

  const errors: FieldError[] = [];
  const mime = sniffMime(buffer.subarray(0, 16));
  if (!mime || !(NATIVE_FILE_TYPES as readonly string[]).includes(mime))
    errors.push({ path, message: 'Use a JPG, PNG or WebP image' });
  if (buffer.length > settings.nativeImageMaxBytes)
    errors.push({
      path,
      message: `The image is ${kb(buffer.length)}. The limit is ${kb(settings.nativeImageMaxBytes)}`,
    });
  if (errors.length === 0) {
    const meta = await sharp(buffer, { animated: true, limitInputPixels: 50_000_000 })
      .metadata()
      .catch(() => null);
    if (!meta?.width || !meta.height) errors.push({ path, message: 'The image could not be read' });
    else if ((meta.pages ?? 1) > 1)
      errors.push({ path, message: 'Animated images cannot be used in native ads' });
    else {
      const problem = sizeProblem(kind, meta.width, meta.height);
      if (problem) errors.push({ path, message: problem });
    }
  }
  if (errors.length > 0) throw badRequest('This image cannot be used', errors);

  // SEC-07: the stored file is replaced by a clean copy before it can be served.
  const clean = await reencodeImage(buffer, mime!).catch(() => null);
  const small = clean ? await smallCopy(clean, mime!, kind).catch(() => null) : null;
  if (!clean || !small)
    throw badRequest('This image cannot be used', [
      { path, message: 'The image could not be read' },
    ]);
  const { year, month } = toIST(now);
  const ext = MIME_EXTENSIONS[mime!] ?? 'img';
  const smallKey = `${NATIVE_COPY_PREFIX}${year.toString()}/${month.toString().padStart(2, '0')}/${randomUUID()}-${COPY_SUFFIX[kind]}.${ext}`;
  await putObject('public', key, clean, mime!);
  await putObject('public', smallKey, small, mime!);
  const dims = imageSize(clean);
  return {
    file: { bucket: 'public', key, url: publicUrl(key), mime: mime!, bytes: clean.length },
    size: { width: dims.width ?? 0, height: dims.height ?? 0 },
    small: {
      bucket: 'public',
      key: smallKey,
      url: publicUrl(smallKey),
      mime: mime!,
      bytes: small.length,
    },
  };
}
