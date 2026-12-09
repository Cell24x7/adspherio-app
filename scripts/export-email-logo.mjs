/**
 * Exports the full-colour logo to a 2x PNG for emails (Gmail and Outlook do not show SVG).
 * Output: assets/brand/adspherio-logo-email@2x.png, 400 px wide, transparent background.
 * Shown at 200 px wide in emails. Re-run after changing the SVG:  pnpm brand:export-email-logo
 */
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const source = fileURLToPath(new URL('../assets/brand/adspherio-logo.svg', import.meta.url));
const target = fileURLToPath(
  new URL('../assets/brand/adspherio-logo-email@2x.png', import.meta.url),
);

const info = await sharp(source, { density: 300 })
  .resize({ width: 400 })
  .png({ compressionLevel: 9 })
  .toFile(target);

console.log(`wrote ${target} (${info.width}x${info.height}, ${info.size} bytes)`);
