/**
 * Fails when a file is bigger than a limit after gzip (level 9).
 *   node scripts/check-size.mjs packages/ad-tag/dist/tag.js 15360
 * The ad tag must stay under 15 KB gzipped (it loads on every publisher page).
 */
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const [file, maxArg] = process.argv.slice(2);
const max = Number(maxArg);

if (!file || !Number.isInteger(max) || max <= 0) {
  console.error('usage: node scripts/check-size.mjs <file> <max gzip bytes>');
  process.exit(2);
}

let raw;
try {
  raw = await readFile(file);
} catch {
  console.error(`✖ ${file} not found. Build it first (pnpm build).`);
  process.exit(1);
}

const gzip = gzipSync(raw, { level: 9 }).length;
const kb = (bytes) => `${(bytes / 1024).toFixed(2)} KB`;
console.log(
  `${file}: ${raw.length} bytes raw (${kb(raw.length)}), ${gzip} bytes gzip (${kb(gzip)})`,
);

if (gzip > max) {
  console.error(`✖ gzip size ${gzip} bytes is over the limit of ${max} bytes (${kb(max)})`);
  process.exit(1);
}
console.log(`✔ under the limit of ${max} bytes (${kb(max)})`);
