/**
 * Native ads in the web app (NAT-01, plan 14 N2–N4): the ad editor's draft, its checks before
 * saving and before upload (the same rules and wording as the API), and sample pictures for
 * previews.
 */
import type { NATIVE_TEXT_LIMITS } from '@adspherio/shared';
import {
  NATIVE_FILE_TYPES,
  NATIVE_IMAGE_RULES,
  nativeTextSchema,
  type AdNativeInfo,
  type NativeAdInput,
  type NativeCtaKey,
  type NativeImageKind,
} from '@adspherio/shared';

export interface NativeImageChoice {
  key: string;
  url: string;
  bytes: number;
  width: number;
  height: number;
}

export interface NativeDraft {
  headline: string;
  body: string;
  brandName: string;
  ctaKey: NativeCtaKey;
  image: NativeImageChoice | undefined;
  squareImage: NativeImageChoice | undefined;
  logo: NativeImageChoice | undefined;
}

export type NativeTextField = keyof typeof NATIVE_TEXT_LIMITS;

const choiceOf = (image: AdNativeInfo['image'] | null | undefined) =>
  image
    ? {
        key: image.key,
        url: image.url,
        bytes: image.bytes,
        width: image.width,
        height: image.height,
      }
    : undefined;

export function nativeDraftFrom(native: AdNativeInfo | null | undefined): NativeDraft {
  return {
    headline: native?.headline ?? '',
    body: native?.body ?? '',
    brandName: native?.brandName ?? '',
    ctaKey: native?.ctaKey ?? 'learn_more',
    image: choiceOf(native?.image),
    squareImage: choiceOf(native?.squareImage),
    logo: choiceOf(native?.logo),
  };
}

/** Length as the API counts it: white space collapsed, then characters (emoji count as one). */
export const nativeLength = (text: string) => [...text.replace(/\s+/g, ' ').trim()].length;

/** Field errors before saving, keyed like the API's (`native.headline`, `native.imageKey`). */
export function nativeDraftErrors(draft: NativeDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of ['headline', 'body', 'brandName'] as const) {
    const result = nativeTextSchema(field).safeParse(draft[field]);
    if (!result.success)
      errors[`native.${field}`] = result.error.issues[0]?.message ?? 'Check this';
  }
  if (!draft.image) errors['native.imageKey'] = 'Upload the main image (1200×628)';
  if (!draft.logo) errors['native.logoKey'] = 'Upload the logo';
  return errors;
}

/** The `native` part of the ad request. Call after `nativeDraftErrors` found nothing. */
export function nativeDraftInput(draft: NativeDraft): NativeAdInput {
  return {
    headline: draft.headline,
    body: draft.body,
    brandName: draft.brandName,
    ctaKey: draft.ctaKey,
    imageKey: draft.image?.key ?? '',
    ...(draft.squareImage ? { squareImageKey: draft.squareImage.key } : {}),
    logoKey: draft.logo?.key ?? '',
  };
}

export const kb = (bytes: number) => `${Math.round(bytes / 1024).toString()} KB`;

/** Width and height of an image file, read in the browser before upload. */
export async function readImageSize(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('The image could not be read'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The size rule of each image, in words (same rules and wording as the API). */
export function nativeSizeRule(kind: NativeImageKind): string {
  const rule: { exact?: { width: number; height: number }; square?: { min: number; max: number } } =
    NATIVE_IMAGE_RULES[kind];
  if (rule.exact) return `Exactly ${rule.exact.width.toString()}×${rule.exact.height.toString()}`;
  return `Square, ${rule.square!.min.toString()}–${rule.square!.max.toString()} pixels wide`;
}

export function nativeSizeProblem(kind: NativeImageKind, width: number, height: number) {
  const rule: { exact?: { width: number; height: number }; square?: { min: number; max: number } } =
    NATIVE_IMAGE_RULES[kind];
  const got = `This image is ${width.toString()}×${height.toString()}.`;
  if (rule.exact && (width !== rule.exact.width || height !== rule.exact.height))
    return `${got} It must be exactly ${rule.exact.width.toString()}×${rule.exact.height.toString()}.`;
  if (rule.square) {
    if (width !== height) return `${got} It must be square (1:1).`;
    if (width < rule.square.min || width > rule.square.max)
      return `${got} It must be between ${rule.square.min.toString()} and ${rule.square.max.toString()} pixels wide.`;
  }
  return null;
}

/** Checks a file before upload: type (no GIF), size limit and the pixel size of its kind. */
export async function checkNativeImage(
  kind: NativeImageKind,
  file: File,
  maxBytes: number | undefined,
): Promise<{ error: string } | { width: number; height: number }> {
  if (!(NATIVE_FILE_TYPES as readonly string[]).includes(file.type))
    return { error: 'Use a JPG, PNG or WebP image. GIFs cannot be used in native ads.' };
  if (maxBytes && file.size > maxBytes)
    return { error: `The image is ${kb(file.size)}. The limit is ${kb(maxBytes)}.` };
  let size: { width: number; height: number };
  try {
    size = await readImageSize(file);
  } catch {
    return { error: 'The image could not be read. Try another file.' };
  }
  const problem = nativeSizeProblem(kind, size.width, size.height);
  return problem ? { error: problem } : size;
}

/** A small picture with a word on it, for sample cards (a data URL: nothing is loaded). */
export function sampleImage(
  width: number,
  height: number,
  background: string,
  text: string,
): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toString()}" height="${height.toString()}" viewBox="0 0 ${width.toString()} ${height.toString()}">` +
    `<rect width="100%" height="100%" fill="${background}"/>` +
    `<text x="50%" y="50%" fill="#ffffff" font-family="sans-serif" font-size="${Math.round(height / 6).toString()}" text-anchor="middle" dominant-baseline="middle">${text}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The example in the unit dialog's CSS box; it must pass `sanitiseNativeCss` (tested). */
export const NATIVE_CSS_EXAMPLE =
  '.adsp-title { color: #1d4ed8; }\n.adsp-cta { border-radius: 8px; }';
