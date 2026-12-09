/**
 * Turns uploaded file keys into stored creative files, with every check the server can do
 * (CRE-01, CRE-02; plan 06 A5, A6):
 * - the key was uploaded by this advertiser (or is already on this ad)
 * - right folder and type (real bytes, not the file name)
 * - file size within the admin settings
 * - banners: the exact width and height of the chosen standard size
 */
import { getAdSize, type BannerInput, type FieldError } from '@adspherio/shared';
import { imageSize } from 'image-size';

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

const IMAGE_PREFIX = 'creatives/images/';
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
