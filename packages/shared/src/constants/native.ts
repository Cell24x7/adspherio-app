/**
 * Native ads (NAT-01, NAT-02; plan 14 N2–N4, N7). Text lengths, image rules, the call-to-action
 * list and the unit limits, used by the ad editor, the unit dialog and the API alike.
 */
const KB = 1024;

/** Call-to-action buttons (N3). No "Call now": landing URLs are always https. */
export const NATIVE_CTAS = [
  { key: 'learn_more', label: 'Learn more' },
  { key: 'shop_now', label: 'Shop now' },
  { key: 'order_now', label: 'Order now' },
  { key: 'book_now', label: 'Book now' },
  { key: 'sign_up', label: 'Sign up' },
  { key: 'apply_now', label: 'Apply now' },
  { key: 'get_offer', label: 'Get offer' },
  { key: 'download', label: 'Download' },
  { key: 'contact_us', label: 'Contact us' },
  { key: 'subscribe', label: 'Subscribe' },
  { key: 'watch_more', label: 'Watch more' },
] as const;
export type NativeCtaKey = (typeof NATIVE_CTAS)[number]['key'];
export const NATIVE_CTA_KEYS = NATIVE_CTAS.map((cta) => cta.key) as [
  NativeCtaKey,
  ...NativeCtaKey[],
];

/** The button label of a call-to-action key ("Learn more" for an unknown one). */
export function nativeCtaLabel(key: string): string {
  return NATIVE_CTAS.find((cta) => cta.key === key)?.label ?? 'Learn more';
}

/** Text lengths in characters (N2). */
export const NATIVE_TEXT_LIMITS = {
  headline: { min: 2, max: 50 },
  body: { min: 2, max: 120 },
  brandName: { min: 2, max: 25 },
} as const;

/** Native image types: no GIF, and animated WebP is refused when the file is checked (N4). */
export const NATIVE_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type NativeImageKind = 'image' | 'squareImage' | 'logo';

export interface NativeImageRule {
  /** Exact size, or a square between min and max pixels. */
  readonly exact?: { readonly width: number; readonly height: number };
  readonly square?: { readonly min: number; readonly max: number };
  readonly required: boolean;
  /** The small copy made for serving (N4). */
  readonly copy: { readonly width: number; readonly height: number };
  readonly label: string;
}

/** Image rules (N2, N4). */
export const NATIVE_IMAGE_RULES = {
  image: {
    exact: { width: 1200, height: 628 },
    required: true,
    copy: { width: 600, height: 314 },
    label: 'Main image',
  },
  squareImage: {
    square: { min: 600, max: 1200 },
    required: false,
    copy: { width: 300, height: 300 },
    label: 'Square image',
  },
  logo: {
    square: { min: 128, max: 512 },
    required: true,
    copy: { width: 96, height: 96 },
    label: 'Logo',
  },
} as const satisfies Record<NativeImageKind, NativeImageRule>;

/** File size limits; the admin setting `nativeImageMaxBytes` sits between 1 KB and the hard max. */
export const NATIVE_RULES = {
  defaultMaxBytes: 300 * KB,
  hardMaxBytes: 500 * KB,
} as const;

/** Native unit limits (N7). */
export const NATIVE_UNIT_RULES = {
  minCount: 1,
  maxCount: 4,
  defaultCount: 1,
  /** Content recommendation units show a row of ads, so they start with 4. */
  defaultRecommendationCount: 4,
  titleMax: 40,
  cssMax: 2_000,
} as const;
