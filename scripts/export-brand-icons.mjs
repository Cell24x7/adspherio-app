/**
 * Logo files and icons (UI-06). Re-run after changing assets/brand/adspherio-logo.svg:
 *   pnpm brand:export-icons
 *
 * Writes:
 * - assets/brand/adspherio-logo-white.svg: wordmark in white, for the navy sidebar and dark headers
 * - assets/brand/adspherio-icon.svg: the sphere only (favicon, app icon)
 * - apps/web/public: favicon.svg, favicon-16.png, favicon-32.png, apple-touch-icon.png (180),
 *   icon-192.png, icon-512.png, icon-maskable-512.png (with a safe-zone margin), logo-white.svg
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const NAVY = '#0B1F3A';
const BLUE = '#2563EB';

const full = await readFile(path('../assets/brand/adspherio-logo.svg'), 'utf8');

// White version: every wordmark path (navy and blue) becomes white; the sphere keeps its colours.
const [iconPart, wordPart] = full.split('</g><g>');
const white =
  `${iconPart}</g><g>${wordPart.replaceAll(`fill="${NAVY}"`, 'fill="#FFFFFF"').replaceAll(`fill="${BLUE}"`, 'fill="#FFFFFF"')}`.replace(
    '<title>Adspherio</title>',
    '<title>Adspherio (white)</title>',
  );

// Icon only: the first group, in a square view box.
const iconGroup = iconPart.slice(iconPart.indexOf('<g'), iconPart.length) + '</g>';
const icon =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120"><title>Adspherio</title>${iconGroup.replace(/<g[^>]*>/, '<g>')}`.replace(
    /<\/g>$/,
    '</g></svg>',
  );

await writeFile(path('../assets/brand/adspherio-logo-white.svg'), white);
await writeFile(path('../assets/brand/adspherio-icon.svg'), icon);
await writeFile(path('../apps/web/public/logo-white.svg'), white);
await writeFile(path('../apps/web/public/favicon.svg'), icon);

const iconBuffer = Buffer.from(icon);
const png = (size) =>
  sharp(iconBuffer, { density: 600 }).resize(size, size).png({ compressionLevel: 9 });
const outputs = [
  ['favicon-16.png', 16],
  ['favicon-32.png', 32],
  ['apple-touch-icon.png', 180],
  ['icon-192.png', 192],
  ['icon-512.png', 512],
];
for (const [name, size] of outputs) {
  await png(size).toFile(path(`../apps/web/public/${name}`));
}
// Maskable: the icon at 80% on a white square, so Android's round crop never cuts the sphere.
const inner = await png(410).toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background: '#FFFFFF' } })
  .composite([{ input: inner, gravity: 'center' }])
  .png({ compressionLevel: 9 })
  .toFile(path('../apps/web/public/icon-maskable-512.png'));

console.log('wrote white logo, icon SVG, favicons and app icons');
