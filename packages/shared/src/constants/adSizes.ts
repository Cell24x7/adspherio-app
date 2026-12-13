/** Standard banner sizes. */
export interface AdSize {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly name: string;
  /**
   * Interstitial sizes for apps (plan 15 U3): advertisers may upload them, but only app
   * interstitial units show them. Web units and web interstitials cannot use them.
   */
  readonly appOnly?: boolean;
}

export const AD_SIZES = [
  { key: '300x250', width: 300, height: 250, name: 'Medium Rectangle' },
  { key: '336x280', width: 336, height: 280, name: 'Large Rectangle' },
  { key: '728x90', width: 728, height: 90, name: 'Leaderboard' },
  { key: '970x90', width: 970, height: 90, name: 'Large Leaderboard' },
  { key: '970x250', width: 970, height: 250, name: 'Billboard' },
  { key: '468x60', width: 468, height: 60, name: 'Banner' },
  { key: '320x50', width: 320, height: 50, name: 'Mobile Banner' },
  { key: '320x100', width: 320, height: 100, name: 'Large Mobile Banner' },
  { key: '160x600', width: 160, height: 600, name: 'Wide Skyscraper' },
  { key: '300x600', width: 300, height: 600, name: 'Half Page' },
  {
    key: '320x480',
    width: 320,
    height: 480,
    name: 'Interstitial (phone, portrait)',
    appOnly: true,
  },
  {
    key: '480x320',
    width: 480,
    height: 320,
    name: 'Interstitial (phone, landscape)',
    appOnly: true,
  },
  {
    key: '768x1024',
    width: 768,
    height: 1024,
    name: 'Interstitial (tablet, portrait)',
    appOnly: true,
  },
  {
    key: '1024x768',
    width: 1024,
    height: 768,
    name: 'Interstitial (tablet, landscape)',
    appOnly: true,
  },
] as const satisfies readonly AdSize[];

export type AdSizeKey = (typeof AD_SIZES)[number]['key'];

const sizesByKey = new Map<string, AdSize>(AD_SIZES.map((s) => [s.key, s]));

/** Returns the standard size for a key like '300x250', or undefined. */
export function getAdSize(key: string): AdSize | undefined {
  return sizesByKey.get(key);
}

/** Sizes a website unit can use: every size but the app interstitial ones. */
export const WEB_AD_SIZES: readonly AdSize[] = AD_SIZES.filter(
  (size: AdSize) => size.appOnly !== true,
);

/** Banner sizes of app units (plan 15 U2). 728×90 is for tablets. */
export const APP_BANNER_SIZES = ['320x50', '320x100', '300x250', '728x90'] as const;

/** The four image interstitial sizes (plan 15 U3); the server picks one per request (U4). */
export const APP_INTERSTITIAL_SIZES = ['320x480', '480x320', '768x1024', '1024x768'] as const;
