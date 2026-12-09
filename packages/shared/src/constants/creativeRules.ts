/**
 * Hard limits and defaults for ad creatives. Admin-editable values live in settings (ADM-05);
 * these defaults seed them and the hard maximums can never be exceeded.
 */
const KB = 1024;
const MB = 1024 * KB;

export const BANNER_FILE_TYPES = [
  { mime: 'image/jpeg', extensions: ['jpg', 'jpeg'] },
  { mime: 'image/png', extensions: ['png'] },
  { mime: 'image/gif', extensions: ['gif'] },
  { mime: 'image/webp', extensions: ['webp'] },
] as const;

export const VIDEO_FILE_TYPES = [
  { mime: 'video/mp4', extensions: ['mp4'] },
  { mime: 'video/webm', extensions: ['webm'] },
] as const;

export const BANNER_RULES = {
  defaultMaxBytes: 150 * KB,
  hardMaxBytes: 500 * KB,
} as const;

export const VIDEO_RULES = {
  defaultMaxBytes: 30 * MB,
  hardMaxBytes: 100 * MB,
  minDurationSeconds: 5,
  defaultMaxDurationSeconds: 60,
  defaultSkipAfterSeconds: 5,
} as const;

/** Allowed video aspect ratios as [width, height]. */
export const VIDEO_ASPECT_RATIOS = [
  { key: '16:9', width: 16, height: 9 },
  { key: '9:16', width: 9, height: 16 },
  { key: '1:1', width: 1, height: 1 },
] as const;

/** Allowed difference from an exact ratio (2%), because encoders round dimensions. */
export const ASPECT_RATIO_TOLERANCE = 0.02;

/** Returns the matching allowed aspect ratio key (e.g. '16:9') for a video size, or undefined. */
export function matchesAspectRatio(width: number, height: number): string | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const actual = width / height;
  const match = VIDEO_ASPECT_RATIOS.find((r) => {
    const expected = r.width / r.height;
    return Math.abs(actual - expected) / expected <= ASPECT_RATIO_TOLERANCE;
  });
  return match?.key;
}
