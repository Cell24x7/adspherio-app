/** Standard banner sizes supported in Phase 1. */
export interface AdSize {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly name: string;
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
] as const satisfies readonly AdSize[];

export type AdSizeKey = (typeof AD_SIZES)[number]['key'];

const sizesByKey = new Map<string, AdSize>(AD_SIZES.map((s) => [s.key, s]));

/** Returns the standard size for a key like '300x250', or undefined. */
export function getAdSize(key: string): AdSize | undefined {
  return sizesByKey.get(key);
}
